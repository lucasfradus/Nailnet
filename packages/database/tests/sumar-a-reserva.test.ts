import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { cancelarReserva, empezarSesion, reprogramarReserva, sumarAReserva, tomarTurno } from "../src/reservas.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Doc 49: sumar un servicio (a la vez o a continuación) a un turno reservado que todavía no empezó.

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-11-03"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };

test("sumar servicio a una reserva (doc 49)", async () => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const b = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id;
    const centro = a.centro.id;

    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, activo: true, consentimientos: [] as string[], skillIds: [], recursos: [] as { tipoRecursoId: string; cantidad: number }[] };
    const servicio = async (nombre: string, duracionMinutos: number) => {
      const id = (await guardarServicio(db, M, O, { ...base, nombre, duracionMinutos, sena: { tipo: "FIJA" as const, valor: "5000" } }))!.id;
      await guardarServicioSede(db, M, O, centro, id, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
      return id;
    };
    const manos = await servicio("Manos", 60);
    const pies = await servicio("Pies", 60);
    const kapping = await servicio("Kapping", 90);
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-20:00" }));
    const pro = async (nombre: string, servicioIds: string[]) => {
      const id = (await crearProfesional(db, M, O, centro, { nombre })).id;
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds });
      await guardarHorarioProfesional(db, M, O, id, centro, semanaDesdeTextos({ 2: "08:00-20:00" }));
      return id;
    };
    const ana = await pro("Ana", [manos, pies, kapping]);
    const eli = await pro("Eli", [pies, kapping]);
    const bea = await pro("Bea", [manos]);
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", telefono: "1144445555" }))!.id;
    const temprano = new Date(en("08:00").getTime() - 86_400_000);

    const reservar = (items: { servicioId: string; profesionalId: string }[], hhmm: string) =>
      tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items, inicio: en(hhmm) }, temprano);
    const itemsDe = (reservaId: string) => db.reservaItem.findMany({ where: { reservaId }, orderBy: { posicion: "asc" } });
    const forma = async (reservaId: string) => (await itemsDe(reservaId)).map(i => [i.posicion, i.servicioId, i.profesionalId, i.inicio.toISOString()]);

    // Manos con Ana a las 10 y pies con Ana a continuación (11).
    const turno = await reservar([{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: ana }], "10:00");
    const [manosItem] = await itemsDe(turno.reservaId);
    const jobsAntes = await db.job.count({ where: { organizacionId: O } });

    // ─── A la vez ─────────────────────────────────────────────────────────────
    // Ana ya hace las manos a esa hora: no se repite.
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: turno.reservaId, servicioId: pies, profesionalId: ana, aLaVezDe: manosItem!.id }, temprano), /no está libre/);
    // Kapping (90 min) terminaría 11:30, pisando los pies de las 11.
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: turno.reservaId, servicioId: kapping, profesionalId: eli, aLaVezDe: manosItem!.id }, temprano), /terminaría a las 11:30.*11:00/);
    // Bea no hace pies.
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: turno.reservaId, servicioId: pies, profesionalId: bea, aLaVezDe: manosItem!.id }, temprano), /no hace ese servicio/);

    const conPies = await sumarAReserva(db, R, O, { reservaId: turno.reservaId, servicioId: pies, profesionalId: eli, aLaVezDe: manosItem!.id }, temprano);
    assert.equal(conPies.items.length, 3);
    assert.deepEqual(await forma(turno.reservaId), [
      [0, manos, ana, en("10:00").toISOString()],
      [1, pies, eli, en("10:00").toISOString()], // enseguida de su par
      [2, pies, ana, en("11:00").toISOString()], // corrida una posición
    ]);
    const sumado = (await itemsDe(turno.reservaId))[1]!;
    assert.equal(sumado.precio.toFixed(2), "20000.00", "precio de lista");
    assert.equal(sumado.sena, null, "sin seña: la del turno no cambia");
    assert.equal((await itemsDe(turno.reservaId))[0]!.sena?.toFixed(2), "5000.00", "lo reservado conserva su seña");
    const ev = await db.reservaEvento.findFirstOrThrow({ where: { reservaId: turno.reservaId, tipo: "SERVICIO_SUMADO" } });
    assert.deepEqual(ev.detalle, { servicios: [{ servicioId: pies, profesionalId: eli }], reservado: true, inicio: en("10:00").toISOString(), aLaVezDe: manosItem!.id });
    assert.equal(ev.actorId, R);
    assert.equal(await db.job.count({ where: { organizacionId: O } }), jobsAntes, "no le avisa a la clienta");

    // ─── A continuación, con cualquiera ───────────────────────────────────────
    await sumarAReserva(db, R, O, { reservaId: turno.reservaId, servicioId: manos }, temprano);
    const items = await itemsDe(turno.reservaId);
    assert.equal(items.length, 4);
    assert.deepEqual([items[3]!.posicion, items[3]!.servicioId, items[3]!.inicio.toISOString()], [3, manos, en("12:00").toISOString()]);
    assert.ok([ana, bea].includes(items[3]!.profesionalId));

    // ─── Reprogramar mueve todo junto, con el par a la vez ────────────────────
    const movido = await reprogramarReserva(db, R, O, turno.reservaId, { fecha: FECHA, inicio: en("14:00") }, temprano);
    const desplazados = (await itemsDe(movido.reservaId)).map(i => [i.servicioId, (i.inicio.getTime() - en("14:00").getTime()) / 60_000]);
    assert.deepEqual(desplazados, [[manos, 0], [pies, 0], [pies, 60], [manos, 120]]);
    assert.equal((await itemsDe(movido.reservaId))[1]!.sena, null, "la seña congelada sigue igual");

    // ─── Lo que no se puede ───────────────────────────────────────────────────
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: turno.reservaId, servicioId: pies }, temprano), /Solo se suma un servicio a un turno confirmado; este está cancelado/, "el reprogramado quedó cancelado");
    await assert.rejects(sumarAReserva(db, b.recepcion.id, b.org.id, { reservaId: movido.reservaId, servicioId: pies }, temprano), AccesoDenegado);
    await assert.rejects(sumarAReserva(db, a.profesional.id, O, { reservaId: movido.reservaId, servicioId: pies }, temprano), AccesoDenegado);
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: movido.reservaId, servicioId: "" }, temprano), /Elegí el servicio/);
    // Ya pasó la hora del par: se suma desde Recepción.
    const primeroMovido = (await itemsDe(movido.reservaId))[0]!;
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: movido.reservaId, servicioId: kapping, profesionalId: eli, aLaVezDe: primeroMovido.id }, en("14:10")), /empezaría a las 14:00, que ya pasó/);

    const tarde = await reservar([{ servicioId: manos, profesionalId: bea }], "18:00");
    await empezarSesion(db, R, O, tarde.reservaId, en("18:00"));
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: tarde.reservaId, servicioId: pies }, en("18:00")), /La atención ya empezó/);

    const otro = await reservar([{ servicioId: manos, profesionalId: bea }], "08:00");
    await cancelarReserva(db, R, O, otro.reservaId, "No viene", temprano);
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: otro.reservaId, servicioId: pies }, temprano), /este está cancelado/);
    // A continuación empezaría a las 20, cuando cierra la sede.
    const cierre = await reservar([{ servicioId: manos, profesionalId: bea }], "19:00");
    await assert.rejects(sumarAReserva(db, R, O, { reservaId: cierre.reservaId, servicioId: manos }, temprano), /cierre de la sede/);
  } finally {
    await db.$disconnect();
  }
});

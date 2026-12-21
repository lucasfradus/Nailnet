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
import { cancelarReserva, empezarSesion, quitarServicio, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Doc 54: quitar un servicio de un turno reservado que tiene varios (los demás quedan en su horario).

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-11-03"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };

test("quitar servicio (doc 54)", async () => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const b = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id;
    const centro = a.centro.id;

    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, activo: true, consentimientos: [] as string[], skillIds: [], recursos: [] as { tipoRecursoId: string; cantidad: number }[] };
    const servicio = async (nombre: string, sena: string) => {
      const id = (await guardarServicio(db, M, O, { ...base, nombre, duracionMinutos: 60, sena: { tipo: "FIJA" as const, valor: sena } }))!.id;
      await guardarServicioSede(db, M, O, centro, id, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
      return id;
    };
    const manos = await servicio("Manos", "5000");
    const pies = await servicio("Pies", "3000");
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-20:00" }));
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [manos, pies] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "08:00-20:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", telefono: "1144445555" }))!.id;
    const temprano = new Date(en("08:00").getTime() - 86_400_000);

    const reservar = (items: { servicioId: string; profesionalId: string }[], hhmm: string) =>
      tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items, inicio: en(hhmm) }, temprano);
    const itemsDe = (reservaId: string) => db.reservaItem.findMany({ where: { reservaId }, orderBy: { posicion: "asc" } });

    // ─── Manos 10:00 y pies 11:00 con Ana; se quitan las manos ──────────────
    const turno = await reservar([{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: ana }], "10:00");
    const [manosItem, piesItem] = await itemsDe(turno.reservaId);
    const jobsAntes = await db.job.count({ where: { organizacionId: O } });

    await assert.rejects(quitarServicio(db, R, O, { itemId: manosItem!.id, motivo: "  " }), /Indicá por qué/);
    await assert.rejects(quitarServicio(db, b.recepcion.id, b.org.id, { itemId: manosItem!.id, motivo: "x" }), AccesoDenegado);
    await assert.rejects(quitarServicio(db, a.profesional.id, O, { itemId: manosItem!.id, motivo: "x" }), AccesoDenegado);

    await quitarServicio(db, R, O, { itemId: manosItem!.id, motivo: "Al final solo pies" });
    const quedan = await itemsDe(turno.reservaId);
    assert.deepEqual(quedan.map(i => i.id), [piesItem!.id], "queda solo pies");
    assert.equal(quedan[0]!.inicio.toISOString(), en("11:00").toISOString(), "lo que queda no se mueve");
    assert.equal(quedan[0]!.sena?.toFixed(2), "8000.00", "la seña de las manos pasa a los pies");
    assert.equal((await db.reserva.findUniqueOrThrow({ where: { id: turno.reservaId } })).estado, "CONFIRMADA");
    const ev = await db.reservaEvento.findFirstOrThrow({ where: { reservaId: turno.reservaId, tipo: "SERVICIO_QUITADO" } });
    assert.equal(ev.actorId, R);
    assert.deepEqual(ev.detalle, {
      itemId: manosItem!.id, servicioId: manos, profesionalId: ana, inicio: en("10:00").toISOString(), fin: en("11:00").toISOString(),
      precio: "20000.00", motivo: "Al final solo pies", sena: "5000.00", senaPasaA: piesItem!.id,
    });
    assert.equal(await db.job.count({ where: { organizacionId: O } }), jobsAntes, "no le avisa a la clienta");

    // El horario liberado se puede volver a tomar.
    await reservar([{ servicioId: manos, profesionalId: ana }], "10:00");

    // Ya se quitó (otra pantalla): lo dice, no parece un problema de permisos. Y el único servicio se saca cancelando.
    await assert.rejects(quitarServicio(db, R, O, { itemId: manosItem!.id, motivo: "otra vez" }), /ya se quitó/);
    await assert.rejects(quitarServicio(db, b.recepcion.id, b.org.id, { itemId: manosItem!.id, motivo: "x" }), AccesoDenegado);
    await assert.rejects(quitarServicio(db, R, O, { itemId: piesItem!.id, motivo: "x" }), /único servicio.*cancelá el turno/);

    // ─── Quitar el del medio y reprogramar: precio y seña congelados siguen ──
    const tres = await reservar([{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: ana }, { servicioId: manos, profesionalId: ana }], "14:00");
    const [, medio, ultimo] = await itemsDe(tres.reservaId);
    await db.reservaItem.update({ where: { id: ultimo!.id }, data: { precio: "18000" } }); // precio pactado distinto del de lista
    await quitarServicio(db, R, O, { itemId: medio!.id, motivo: "Sin pies" });
    assert.deepEqual((await itemsDe(tres.reservaId)).map(i => i.posicion), [0, 1], "sin huecos");
    const movida = await reprogramarReserva(db, R, O, tres.reservaId, { fecha: FECHA, inicio: en("15:00") }, temprano);
    const nuevos = await itemsDe(movida.reservaId);
    assert.deepEqual(nuevos.map(i => [i.precio.toFixed(2), i.sena?.toFixed(2)]), [["20000.00", "8000.00"], ["18000.00", "5000.00"]], "lo congelado viaja");

    // ─── Empezado o cancelado: no ────────────────────────────────────────────
    const empezado = await reservar([{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: ana }], "12:00");
    await empezarSesion(db, R, O, empezado.reservaId, en("12:00"));
    await assert.rejects(quitarServicio(db, R, O, { itemId: (await itemsDe(empezado.reservaId))[1]!.id, motivo: "x" }), /La atención ya empezó/);
    const cancelado = await reservar([{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: ana }], "18:00");
    await cancelarReserva(db, R, O, cancelado.reservaId, "No viene", temprano);
    await assert.rejects(quitarServicio(db, R, O, { itemId: (await itemsDe(cancelado.reservaId))[1]!.id, motivo: "x" }), /este está cancelado/);
  } finally {
    await db.$disconnect();
  }
});

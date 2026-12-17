import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { crearBloqueo, crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { agendaSede, cambiarProfesional, cancelarReserva, opcionesCambioProfesional, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { agendaDia } from "../src/agenda-dia.ts";
import { listarAvisosWeb } from "../src/avisos-web.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Doc 43: «cualquier profesional» queda guardado y recepción cambia la profesional sin mover el turno.

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-11-03"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };

test("cambiar profesional (doc 43)", async () => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const b = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id;
    const centro = a.centro.id;

    // Manos: Ana, Bea, Caro y Dani. Caro trabaja solo a la mañana; Dani tiene un turno a las 14; Eli no hace manos.
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA" as const, valor: null }, activo: true, consentimientos: [] as string[], skillIds: [], recursos: [] as { tipoRecursoId: string; cantidad: number }[] };
    const manos = (await guardarServicio(db, M, O, { ...base, nombre: "Manos", duracionMinutos: 60 }))!.id;
    const pies = (await guardarServicio(db, M, O, { ...base, nombre: "Pies", duracionMinutos: 60 }))!.id;
    for (const s of [manos, pies]) await guardarServicioSede(db, M, O, centro, s, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    const pro = async (nombre: string, servicioIds: string[], horario = "08:00-22:00") => {
      const id = (await crearProfesional(db, M, O, centro, { nombre })).id;
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds });
      await guardarHorarioProfesional(db, M, O, id, centro, semanaDesdeTextos({ 2: horario }));
      return id;
    };
    const ana = await pro("Ana", [manos, pies]);
    const bea = await pro("Bea", [manos, pies]);
    const caro = await pro("Caro", [manos], "08:00-12:00");
    const dani = await pro("Dani", [manos]);
    const eli = await pro("Eli", [pies]);
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", telefono: "1144445555" }))!.id;
    const temprano = new Date(en("08:00").getTime() - 86_400_000);

    const online = (items: { servicioId: string; profesionalId: string | null; conAnterior?: boolean }[], hhmm: string) =>
      tomarTurno(db, null, O, { sedeId: centro, fecha: FECHA, canal: "ONLINE", clienteId: lucia, items, inicio: en(hhmm) }, temprano);
    const recepcion = (items: { servicioId: string; profesionalId: string; conAnterior?: boolean }[], hhmm: string) =>
      tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items, inicio: en(hhmm) }, temprano);
    const itemsDe = (reservaId: string) => db.reservaItem.findMany({ where: { reservaId }, orderBy: { posicion: "asc" } });

    await recepcion([{ servicioId: manos, profesionalId: dani }], "14:00");
    await crearBloqueo(db, M, O, bea, { inicio: en("09:00"), fin: en("09:30"), motivo: "Médico" });

    // ─── La marca ─────────────────────────────────────────────────────────────
    // A las 14 el motor elige la de menor carga entre Ana y Bea (Caro no trabaja a la tarde, Dani está ocupada).
    const cualquiera = await online([{ servicioId: manos, profesionalId: null }], "14:00");
    const [item] = await itemsDe(cualquiera.reservaId);
    assert.equal(item!.eligioCualquiera, true);
    assert.ok([ana, bea].includes(item!.profesionalId));
    const elegida = await online([{ servicioId: manos, profesionalId: ana }], "16:00");
    assert.equal((await itemsDe(elegida.reservaId))[0]!.eligioCualquiera, false);
    const deRecepcion = await recepcion([{ servicioId: manos, profesionalId: bea }], "18:00");
    assert.equal((await itemsDe(deRecepcion.reservaId))[0]!.eligioCualquiera, false);

    // Se ve en la agenda, en la línea de tiempo y en reservas web.
    const agenda = await agendaSede(db, R, O, { sedeId: centro, desde: FECHA, dias: 1 }, temprano);
    assert.equal(agenda.items.find(i => i.reservaId === cualquiera.reservaId)!.eligioCualquiera, true);
    assert.equal(agenda.items.find(i => i.reservaId === elegida.reservaId)!.eligioCualquiera, false);
    const dia = await agendaDia(db, R, O, { sedeId: centro, fecha: FECHA }, temprano);
    assert.equal(dia.turnos.find(t => t.reservaId === cualquiera.reservaId)!.eligioCualquiera, true);
    // La ventana de avisos mira cuándo se creó el evento (ahora), no el turno.
    const avisos = await listarAvisosWeb(db, R, O, centro, {});
    const aviso = avisos.find(x => x.reservaId === cualquiera.reservaId)!;
    assert.equal(aviso.eligioCualquiera, true);
    assert.deepEqual(aviso.items.map(i => [i.itemId, i.eligioCualquiera]), [[item!.id, true]]);
    assert.equal(avisos.find(x => x.reservaId === elegida.reservaId)!.eligioCualquiera, false);

    // ─── Opciones ─────────────────────────────────────────────────────────────
    const otra = item!.profesionalId === ana ? bea : ana;
    const opciones = await opcionesCambioProfesional(db, R, O, item!.id, temprano);
    assert.equal(opciones.eligioCualquiera, true);
    assert.equal(opciones.actual.id, item!.profesionalId);
    const libres = new Map(opciones.opciones.map(o => [o.id, o.libre]));
    assert.equal(libres.has(item!.profesionalId), false, "la actual no se ofrece");
    assert.equal(libres.has(eli), false, "quien no hace el servicio no aparece");
    assert.equal(libres.get(otra), true);
    assert.equal(libres.get(caro), false, "fuera de su horario");
    assert.equal(libres.get(dani), false, "tiene otro turno a esa hora");
    assert.equal(opciones.opciones[0]!.libre, true, "primero las libres");

    // ─── Cambiar ──────────────────────────────────────────────────────────────
    const jobsAntes = await db.job.count({ where: { organizacionId: O } });
    await assert.rejects(cambiarProfesional(db, R, O, { itemId: item!.id, profesionalId: dani }, temprano), (e: unknown) => e instanceof DatosInvalidos && /Dani no está libre/.test(e.message));
    await assert.rejects(cambiarProfesional(db, R, O, { itemId: item!.id, profesionalId: eli }, temprano), /Eli no hace Manos/);
    await assert.rejects(cambiarProfesional(db, R, O, { itemId: item!.id, profesionalId: item!.profesionalId }, temprano), /ya lo hace/);
    await assert.rejects(cambiarProfesional(db, b.recepcion.id, b.org.id, { itemId: item!.id, profesionalId: otra }, temprano), AccesoDenegado);
    await assert.rejects(cambiarProfesional(db, a.profesional.id, O, { itemId: item!.id, profesionalId: otra }, temprano), AccesoDenegado);

    await cambiarProfesional(db, R, O, { itemId: item!.id, profesionalId: otra }, temprano);
    const [cambiado] = await itemsDe(cualquiera.reservaId);
    assert.equal(cambiado!.profesionalId, otra);
    assert.equal(cambiado!.inicio.getTime(), item!.inicio.getTime(), "mismo horario");
    assert.equal(cambiado!.eligioCualquiera, true, "sigue diciendo qué eligió la clienta");
    assert.equal((await db.reserva.findUniqueOrThrow({ where: { id: cualquiera.reservaId } })).estado, "CONFIRMADA", "misma reserva, sin reprogramar");
    const ev = await db.reservaEvento.findFirstOrThrow({ where: { reservaId: cualquiera.reservaId, tipo: "PROFESIONAL_CAMBIADA" } });
    assert.deepEqual(ev.detalle, { itemId: item!.id, servicioId: manos, deProfesionalId: item!.profesionalId, aProfesionalId: otra, eligioCualquiera: true });
    assert.equal(ev.actorId, R);
    assert.equal(await db.job.count({ where: { organizacionId: O } }), jobsAntes, "no le avisa a la clienta");

    // ─── Servicios a la vez: la misma profesional no hace dos a la vez del mismo turno ──
    const doble = await recepcion([{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: bea, conAnterior: true }], "10:00");
    const [manosDoble, piesDoble] = await itemsDe(doble.reservaId);
    const deDoble = new Map((await opcionesCambioProfesional(db, R, O, piesDoble!.id, temprano)).opciones.map(o => [o.id, o.libre]));
    assert.equal(deDoble.get(ana), false, "Ana ya hace las manos de este turno");
    await assert.rejects(cambiarProfesional(db, R, O, { itemId: piesDoble!.id, profesionalId: ana }, temprano), /Ana no está libre/);
    // Las manos sí pasan a Caro, que está libre a las 10.
    await cambiarProfesional(db, R, O, { itemId: manosDoble!.id, profesionalId: caro }, temprano);

    // ─── Reprogramar conserva la marca ────────────────────────────────────────
    const movida = await reprogramarReserva(db, R, O, cualquiera.reservaId, { fecha: FECHA, inicio: en("19:00") }, temprano);
    assert.equal((await itemsDe(movida.reservaId))[0]!.eligioCualquiera, true);

    // ─── Turnos que ya no se cambian ──────────────────────────────────────────
    await cancelarReserva(db, R, O, elegida.reservaId, "No viene", temprano);
    const cancelado = (await itemsDe(elegida.reservaId))[0]!;
    await assert.rejects(opcionesCambioProfesional(db, R, O, cancelado.id, temprano), /Solo se cambia la profesional de un turno reservado/);
    await assert.rejects(cambiarProfesional(db, R, O, { itemId: cancelado.id, profesionalId: bea }, temprano), /Solo se cambia/);
  } finally {
    await db.$disconnect();
  }
});

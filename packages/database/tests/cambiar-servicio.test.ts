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
import { cambiarServicio, cancelarReserva, empezarSesion, tomarTurno } from "../src/reservas.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Doc 49: cambiar el servicio de un turno reservado, en el mismo horario (la clienta se equivocó al reservar).

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-11-03"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };

test("cambiar servicio (doc 49)", async () => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const b = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id;
    const centro = a.centro.id;

    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, activo: true, consentimientos: [] as string[], skillIds: [], recursos: [] as { tipoRecursoId: string; cantidad: number }[] };
    const servicio = async (nombre: string, duracionMinutos: number, precio: string) => {
      const id = (await guardarServicio(db, M, O, { ...base, nombre, duracionMinutos, sena: { tipo: "FIJA" as const, valor: "5000" } }))!.id;
      await guardarServicioSede(db, M, O, centro, id, { habilitado: true, precio, duracionMinutos: null, sena: null, reservableOnline: true });
      return id;
    };
    const manos = await servicio("Manos", 60, "20000");
    const pies = await servicio("Pies", 60, "20000");
    const kapping = await servicio("Kapping", 90, "30000");
    const express = await servicio("Express", 30, "15000");
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-20:00" }));
    const pro = async (nombre: string, servicioIds: string[]) => {
      const id = (await crearProfesional(db, M, O, centro, { nombre })).id;
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds });
      await guardarHorarioProfesional(db, M, O, id, centro, semanaDesdeTextos({ 2: "08:00-20:00" }));
      return id;
    };
    const ana = await pro("Ana", [manos, pies, kapping, express]);
    const eli = await pro("Eli", [pies, kapping]);
    const bea = await pro("Bea", [manos, express]);
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", telefono: "1144445555" }))!.id;
    const temprano = new Date(en("08:00").getTime() - 86_400_000);

    const reservar = (items: { servicioId: string; profesionalId: string; conAnterior?: boolean }[], hhmm: string) =>
      tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items, inicio: en(hhmm) }, temprano);
    const itemsDe = (reservaId: string) => db.reservaItem.findMany({ where: { reservaId }, orderBy: { posicion: "asc" }, include: { recursos: true } });

    // ─── En fila: manos con Bea a las 10 y pies con Ana a las 11 ─────────────
    const turno = await reservar([{ servicioId: manos, profesionalId: bea }, { servicioId: pies, profesionalId: ana }], "10:00");
    const [manosItem, piesItem] = await itemsDe(turno.reservaId);
    const jobsAntes = await db.job.count({ where: { organizacionId: O } });

    // Kapping dura 90: terminaría 11:30, pisando los pies de las 11 (Bea no lo hace; Eli está libre a las 10).
    await assert.rejects(cambiarServicio(db, R, O, { itemId: manosItem!.id, servicioId: kapping }, temprano), /Terminaría a las 11:30.*11:00/);
    await assert.rejects(cambiarServicio(db, R, O, { itemId: manosItem!.id, servicioId: manos }, temprano), /ya es de ese servicio/);
    await assert.rejects(cambiarServicio(db, R, O, { itemId: manosItem!.id, servicioId: pies, profesionalId: bea }, temprano), /no hace ese servicio/);

    // Express (30 min): sin elegir, se queda Bea, que también lo hace.
    await cambiarServicio(db, R, O, { itemId: manosItem!.id, servicioId: express }, temprano);
    const [cambiado, piesDespues] = await itemsDe(turno.reservaId);
    assert.equal(cambiado!.id, manosItem!.id, "el mismo ítem");
    assert.deepEqual([cambiado!.servicioId, cambiado!.profesionalId, cambiado!.inicio.toISOString(), cambiado!.fin.toISOString(), cambiado!.duracionMinutos], [express, bea, en("10:00").toISOString(), en("10:30").toISOString(), 30]);
    assert.equal(cambiado!.precio.toFixed(2), "15000.00", "precio de lista del nuevo");
    assert.equal(cambiado!.sena?.toFixed(2), "5000.00", "la seña no cambia");
    assert.deepEqual([piesDespues!.id, piesDespues!.inicio.toISOString()], [piesItem!.id, en("11:00").toISOString()], "lo que sigue no se mueve");
    const ev = await db.reservaEvento.findFirstOrThrow({ where: { reservaId: turno.reservaId, tipo: "SERVICIO_CAMBIADO" } });
    assert.deepEqual(ev.detalle, { itemId: manosItem!.id, deServicioId: manos, aServicioId: express, deProfesionalId: bea, aProfesionalId: bea, precioAnterior: "20000.00", precio: "15000.00" });
    assert.equal(await db.job.count({ where: { organizacionId: O } }), jobsAntes, "no le avisa a la clienta");
    assert.equal((await db.reserva.findUniqueOrThrow({ where: { id: turno.reservaId } })).estado, "CONFIRMADA", "misma reserva");

    // ─── A la vez: manos con Ana y pies con Eli, a las 14 ────────────────────
    const doble = await reservar([{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: eli, conAnterior: true }], "14:00");
    const [, piesDoble] = await itemsDe(doble.reservaId);
    // Ana ya hace las manos de este turno a esa hora.
    await assert.rejects(cambiarServicio(db, R, O, { itemId: piesDoble!.id, servicioId: manos, profesionalId: ana }, temprano), /no está libre/);
    // Sin elegir: Eli no hace manos y Ana está ocupada con el mismo turno: queda Bea.
    await cambiarServicio(db, R, O, { itemId: piesDoble!.id, servicioId: manos }, temprano);
    const [, ahoraManos] = await itemsDe(doble.reservaId);
    assert.deepEqual([ahoraManos!.servicioId, ahoraManos!.profesionalId, ahoraManos!.inicio.toISOString()], [manos, bea, en("14:00").toISOString()]);

    // ─── Demorada: su hora pasó pero no empezó, se cambia igual ──────────────
    const demorada = await reservar([{ servicioId: manos, profesionalId: bea }], "16:00");
    const [itemDemorado] = await itemsDe(demorada.reservaId);
    await cambiarServicio(db, R, O, { itemId: itemDemorado!.id, servicioId: express }, en("16:15"));
    assert.equal((await itemsDe(demorada.reservaId))[0]!.servicioId, express);

    // ─── Lo que no se puede ───────────────────────────────────────────────────
    await assert.rejects(cambiarServicio(db, b.recepcion.id, b.org.id, { itemId: itemDemorado!.id, servicioId: manos }, temprano), AccesoDenegado);
    await assert.rejects(cambiarServicio(db, a.profesional.id, O, { itemId: itemDemorado!.id, servicioId: manos }, temprano), AccesoDenegado);
    await assert.rejects(cambiarServicio(db, R, O, { itemId: itemDemorado!.id, servicioId: "" }, temprano), /Elegí el servicio nuevo/);
    await empezarSesion(db, R, O, demorada.reservaId, en("16:20"));
    await assert.rejects(cambiarServicio(db, R, O, { itemId: itemDemorado!.id, servicioId: manos }, en("16:20")), /La atención ya empezó/);
    const otro = await reservar([{ servicioId: manos, profesionalId: bea }], "18:00");
    await cancelarReserva(db, R, O, otro.reservaId, "No viene", temprano);
    await assert.rejects(cambiarServicio(db, R, O, { itemId: (await itemsDe(otro.reservaId))[0]!.id, servicioId: express }, temprano), /este está cancelado/);
    // Kapping a las 19 terminaría 20:30, después del cierre.
    const tarde = await reservar([{ servicioId: pies, profesionalId: eli }], "19:00");
    await assert.rejects(cambiarServicio(db, R, O, { itemId: (await itemsDe(tarde.reservaId))[0]!.id, servicioId: kapping }, temprano), /cierre/);
  } finally {
    await db.$disconnect();
  }
});

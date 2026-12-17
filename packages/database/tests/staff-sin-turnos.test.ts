import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { agendaDia } from "../src/agenda-dia.ts";
import { consultarDisponibilidad } from "../src/disponibilidad.ts";
import { actualizarProfesional, crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, listarProfesionales, semanaDesdeTextos } from "../src/profesionales.ts";
import { profesionalesPublicos } from "../src/publico.ts";
import { tomarTurno } from "../src/reservas.ts";
import { registrarEntrada, tableroSede } from "../src/tablero.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
// Fechas que no usan los demás tests: martes 8 y martes 15 de junio de 2100.
const FECHA = "2100-06-08", OTRA = "2100-06-15";
const en = (fecha: string, hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(fecha, h! * 60 + m!, TZ); };
const ahora = new Date("2100-06-01T12:00:00Z");

test("staff que no atiende turnos (doc 42)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, O = a.org.id, R = a.recepcion.id, centro = a.centro.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: nails, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true, precio: "10000" });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    const cata = (await crearProfesional(db, M, O, centro, { nombre: "Cata" })).id;
    for (const id of [ana, cata]) {
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds: [semi] });
      await guardarHorarioProfesional(db, M, O, id, centro, semanaDesdeTextos({ 2: "09:00-17:00" }));
    }
    const turnoCata = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteProvisional: "Lucía", items: [{ servicioId: semi, profesionalId: cata }], inicio: en(FECHA, "10:00") }, ahora);
    const datos = { nombre: "Cata", apellido: null, activo: true };

    await t.test("no se marca con turnos por delante; pasados, sí", async () => {
      await assert.rejects(actualizarProfesional(db, F, O, cata, { ...datos, atiendeTurnos: false }, ahora), /Tiene un turno por delante/);
      await actualizarProfesional(db, F, O, cata, { ...datos, atiendeTurnos: false }, en(FECHA, "12:00"));
      // Sin el dato (otro formulario), la marca queda como está.
      await actualizarProfesional(db, F, O, cata, datos, ahora);
      const lista = await listarProfesionales(db, F, O, { sedeId: centro });
      assert.deepEqual(lista.filter(p => [ana, cata].includes(p.id)).map(p => [p.nombre, p.atiendeTurnos]), [["Ana", true], ["Cata", false]]);
    });

    await t.test("el motor, el portal y la agenda no la ofrecen", async () => {
      const turnos = await consultarDisponibilidad(db, R, O, { sedeId: centro, fecha: OTRA, canal: "RECEPCION", items: [{ servicioId: semi }] }, ahora);
      assert.ok(turnos.length);
      assert.ok(turnos.every(x => x.items.every(i => i.profesionalId === ana)));
      assert.deepEqual(await consultarDisponibilidad(db, R, O, { sedeId: centro, fecha: OTRA, canal: "RECEPCION", items: [{ servicioId: semi, profesionalId: cata }] }, ahora), []);
      await assert.rejects(tomarTurno(db, R, O, { sedeId: centro, fecha: OTRA, canal: "RECEPCION", clienteProvisional: "Mora", items: [{ servicioId: semi, profesionalId: cata }], inicio: en(OTRA, "10:00") }, ahora));
      assert.deepEqual((await profesionalesPublicos(db, centro, semi)).map(p => p.id).filter(id => [ana, cata].includes(id)), [ana]);
      const ids = async (fecha: string) => (await agendaDia(db, R, O, { sedeId: centro, fecha }, ahora)).profesionales.map(p => p.id).filter(id => [ana, cata].includes(id));
      assert.deepEqual(await ids(OTRA), [ana]);
      // Con un turno en la grilla (de antes de la marca), su columna sigue para poder verlo.
      assert.deepEqual(await ids(FECHA), [ana, cata]);
    });

    await t.test("el tablero la separa y recepción le marca la entrada", async () => {
      const momento = en(OTRA, "09:05");
      let tablero = await tableroSede(db, R, O, centro, momento);
      assert.ok(!tablero.profesionales.some(p => p.id === cata));
      assert.deepEqual(tablero.sinTurnos.filter(p => p.id === cata).map(p => [p.nombre, p.presencia]), [["Cata", null]]);
      await registrarEntrada(db, R, O, { sedeId: centro, profesionalId: cata }, momento);
      tablero = await tableroSede(db, R, O, centro, momento);
      assert.ok(tablero.sinTurnos.find(p => p.id === cata)?.presencia);
    });

    await t.test("la base rechaza asignarle un turno", async () => {
      const item = await db.reservaItem.findFirstOrThrow({ where: { reservaId: turnoCata.reservaId }, select: { id: true } });
      // Lo que ya tenía no se toca: cambiar otra columna del item pasa.
      await db.reservaItem.update({ where: { id: item.id }, data: { presion: null } });
      await db.reservaItem.update({ where: { id: item.id }, data: { profesionalId: ana } });
      await assert.rejects(db.reservaItem.update({ where: { id: item.id }, data: { profesionalId: cata } }), /no atiende turnos/);
    });

    await t.test("vuelve a atender turnos", async () => {
      await actualizarProfesional(db, F, O, cata, { ...datos, atiendeTurnos: true }, ahora);
      const turnos = await consultarDisponibilidad(db, R, O, { sedeId: centro, fecha: OTRA, canal: "RECEPCION", items: [{ servicioId: semi, profesionalId: cata }] }, ahora);
      assert.ok(turnos.length);
    });
  } finally {
    await db.$disconnect();
  }
});

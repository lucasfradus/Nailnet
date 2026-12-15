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
import { registrarEvento, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { listarAvisosWeb, marcarAvisosWebVistos, resumenAvisosWeb } from "../src/avisos-web.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-11-17";
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };

test("avisos de reservas web (doc 41)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, A = a.admin.id;
    const centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA" as const, valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] };
    const manos = (await guardarServicio(db, M, O, { ...base, nombre: "Manos", duracionMinutos: 60 }))!.id;
    const masaje = (await guardarServicio(db, M, O, { ...base, nombre: "Masaje", duracionMinutos: 30, sena: { tipo: "FIJA", valor: "5000" } }))!.id;
    for (const s of [manos, masaje]) await guardarServicioSede(db, M, O, centro, s, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Paz" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [manos, masaje] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", apellido: "Gómez", telefono: "1144445555" }))!.id;
    const temprano = en("08:00");

    // Web sin seña (queda confirmada), web con seña (pendiente) y una de recepción.
    const web = (await tomarTurno(db, null, O, { sedeId: centro, fecha: FECHA, canal: "ONLINE", clienteId: lucia, items: [{ servicioId: manos }], inicio: en("10:00") }, temprano)).reservaId;
    const conSena = (await tomarTurno(db, null, O, { sedeId: centro, fecha: FECHA, canal: "ONLINE", clienteId: lucia, items: [{ servicioId: masaje }], inicio: en("12:00") }, temprano)).reservaId;
    await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items: [{ servicioId: manos }], inicio: en("14:00") }, temprano);

    await t.test("solo avisa lo que hizo la clienta en el portal y ya ocupa agenda", async () => {
      const avisos = await listarAvisosWeb(db, R, O, centro);
      assert.deepEqual(avisos.map(x => [x.reservaId, x.tipo, x.conSena]), [[web, "NUEVA", false]], "la pendiente de seña y la de recepción no avisan");
      const [x] = avisos;
      assert.equal(x!.cliente, "Lucía Gómez");
      assert.equal(x!.telefono, "1144445555");
      assert.deepEqual(x!.servicios, ["Manos"]);
      assert.deepEqual(x!.profesionales, ["Ana Paz"]);
      assert.equal(x!.inicio!.toISOString(), en("10:00").toISOString());
      assert.equal(x!.visto, null);
    });

    await t.test("seña acreditada y cancelación desde el portal avisan; lo que hace recepción no", async () => {
      // Lo que hacen aplicarPago al acreditarse la seña y cancelarReservaDeCliente al cancelar: transición sin actor.
      await db.$transaction(async tx => {
        await tx.reserva.update({ where: { id: conSena }, data: { estado: "CONFIRMADA", expiraEn: null } });
        await registrarEvento(tx, O, conSena, "CONFIRMADA", "PENDIENTE_PAGO", "CONFIRMADA", null, { origen: "mercadopago" });
      });
      await db.$transaction(async tx => {
        await tx.reserva.update({ where: { id: web }, data: { estado: "CANCELADA" } });
        await registrarEvento(tx, O, web, "CANCELADA", "CONFIRMADA", "CANCELADA", null, { canal: "PORTAL" });
      });
      const avisos = await listarAvisosWeb(db, R, O, centro);
      assert.deepEqual(avisos.map(x => [x.reservaId, x.tipo, x.conSena]), [[web, "CANCELADA", false], [conSena, "NUEVA", true], [web, "NUEVA", false]]);
      // Recepción reprograma la de la seña: el turno nuevo y la reprogramación tienen actor, no avisan.
      await reprogramarReserva(db, R, O, conSena, { fecha: FECHA, inicio: en("16:00") }, temprano);
      assert.equal((await listarAvisosWeb(db, R, O, centro)).length, 3);
    });

    await t.test("vista compartida por sede: la marca una y desaparece para todas", async () => {
      const [primero] = await listarAvisosWeb(db, R, O, centro);
      assert.equal(await marcarAvisosWebVistos(db, R, O, centro, [primero!.id]), 1);
      // Otra persona de la sede (la administración) ya no lo ve pendiente, y ve quién lo marcó.
      const delAdmin = await resumenAvisosWeb(db, A, O, centro);
      assert.equal(delAdmin!.pendientes, 2);
      assert.ok(!delAdmin!.recientes.some(x => x.id === primero!.id));
      const marcado = (await listarAvisosWeb(db, A, O, centro)).find(x => x.id === primero!.id)!;
      assert.equal(marcado.visto!.por, a.recepcion.nombre);
      // Volver a marcarlo no cambia quién lo vio primero.
      assert.equal(await marcarAvisosWebVistos(db, A, O, centro, [primero!.id]), 0);
      assert.equal(await marcarAvisosWebVistos(db, A, O, centro, "todos"), 2);
      assert.equal((await resumenAvisosWeb(db, R, O, centro))!.pendientes, 0);
      assert.equal((await listarAvisosWeb(db, R, O, centro)).filter(x => x.visto).length, 3);
    });

    await t.test("alcance: otra sede o sin permiso de turnos no ve ni marca", async () => {
      assert.deepEqual(await listarAvisosWeb(db, R, O, a.norte.id), [], "los avisos son de su sede");
      await assert.rejects(listarAvisosWeb(db, R, O, a.sur.id), AccesoDenegado);
      await assert.rejects(marcarAvisosWebVistos(db, R, O, a.sur.id, "todos"), AccesoDenegado);
      await assert.rejects(listarAvisosWeb(db, a.profesional.id, O, centro), AccesoDenegado);
      assert.equal(await resumenAvisosWeb(db, a.profesional.id, O, centro), null, "el contador no se muestra, no falla");
      // Un id que no es aviso de esta sede se ignora; uno malformado se rechaza.
      assert.equal(await marcarAvisosWebVistos(db, R, O, centro, ["00000000-0000-4000-8000-000000000000"]), 0);
      await assert.rejects(marcarAvisosWebVistos(db, R, O, centro, ["no-es-uuid"]), AccesoDenegado);
    });

    await t.test("ventana: lo de hace más de una semana ya no es aviso", async () => {
      const dentroDeOcho = new Date(Date.now() + 8 * 86_400_000);
      assert.deepEqual(await listarAvisosWeb(db, R, O, centro, {}, dentroDeOcho), []);
    });
  } finally {
    await db.$disconnect();
  }
});

import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { registrarEvento, tomarTurno } from "../src/reservas.ts";
import { agruparReservasWeb, listarReservasWeb, marcarAvisosWebVistos, resumenAvisosWeb, type AvisoWeb } from "../src/avisos-web.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Reservas web agrupadas (doc 45): una fila por reserva, agrupadas por clienta y día del turno.

const TZ = "America/Argentina/Buenos_Aires";
const DIA = "2099-11-17", OTRO_DIA = "2099-11-18";
const en = (fecha: string, hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(fecha, h! * 60 + m!, TZ); };

function aviso(parcial: Partial<AvisoWeb> & Pick<AvisoWeb, "id" | "reservaId" | "creado">): AvisoWeb {
  const inicio = parcial.inicio ?? en(DIA, "10:00");
  return {
    tipo: "NUEVA", conSena: false, estadoReserva: "CONFIRMADA", clienteId: "cli-1", cliente: "Lucía Gómez", telefono: "11", inicio,
    servicios: ["Manos"], profesionales: ["Ana"], eligioCualquiera: false, visto: null,
    items: [{ itemId: `${parcial.reservaId}-1`, servicio: "Manos", profesional: "Ana", eligioCualquiera: false, inicio, fin: new Date(inicio.getTime() + 3_600_000) }],
    ...parcial,
  };
}

test("agruparReservasWeb: una fila por reserva, agrupadas por clienta y día", () => {
  const t = (min: number) => new Date(Date.UTC(2099, 10, 10, 12, min));
  const grupos = agruparReservasWeb([
    // r1: entró y después la clienta la canceló (dos avisos, una sola fila).
    aviso({ id: "e1", reservaId: "r1", creado: t(0), inicio: en(DIA, "12:00"), visto: { por: "Bea", en: t(1) } }),
    aviso({ id: "e2", reservaId: "r1", creado: t(5), inicio: en(DIA, "12:00"), tipo: "CANCELADA", estadoReserva: "CANCELADA" }),
    // r2: misma clienta, mismo día, más temprano y con seña.
    aviso({ id: "e3", reservaId: "r2", creado: t(2), inicio: en(DIA, "09:00"), conSena: true, visto: { por: "Bea", en: t(3) } }),
    // r3: misma clienta, otro día.
    aviso({ id: "e4", reservaId: "r3", creado: t(4), inicio: en(OTRO_DIA, "10:00") }),
    // r4: otra clienta, mismo día.
    aviso({ id: "e5", reservaId: "r4", creado: t(1), clienteId: "cli-2", cliente: "Marta" }),
    // 23:30 en la sede sigue siendo el mismo día, aunque en UTC ya sea el siguiente.
    aviso({ id: "e6", reservaId: "r5", creado: t(0), inicio: en(DIA, "23:30"), visto: { por: "Bea", en: t(2) } }),
  ], TZ);

  assert.deepEqual(grupos.map(g => [g.cliente, g.dia, g.reservas.map(r => r.reservaId)]), [
    ["Lucía Gómez", DIA, ["r2", "r1", "r5"]],
    ["Lucía Gómez", OTRO_DIA, ["r3"]],
    ["Marta", DIA, ["r4"]],
  ], "grupos del aviso más nuevo al más viejo; reservas por horario");
  const [lucia] = grupos;
  const [r2, r1, r5] = lucia!.reservas;
  assert.equal(r1!.cancelada, true, "manda el último aviso");
  assert.equal(r1!.estadoReserva, "CANCELADA");
  assert.deepEqual(r1!.pendientes, ["e2"], "lo visto de la reserva no vuelve a quedar pendiente");
  assert.equal(r1!.visto, null, "con algo pendiente la fila no figura como vista");
  assert.equal(r2!.conSena, true);
  assert.equal(r2!.visto?.por, "Bea");
  assert.deepEqual(r5!.pendientes, []);
  assert.deepEqual(lucia!.pendientes, ["e2"]);
  assert.equal(lucia!.ultimo.getTime(), t(5).getTime());
});

test("agruparReservasWeb: sin ficha, cada reserva va sola", () => {
  const creado = new Date();
  const grupos = agruparReservasWeb([
    aviso({ id: "e1", reservaId: "r1", creado, clienteId: null }),
    aviso({ id: "e2", reservaId: "r2", creado, clienteId: null }),
  ], TZ);
  assert.equal(grupos.length, 2);
});

test("Reservas web agrupadas contra la base (doc 45)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id;
    const centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA" as const, valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] };
    const manos = (await guardarServicio(db, M, O, { ...base, nombre: "Manos", duracionMinutos: 60 }))!.id;
    const cejas = (await guardarServicio(db, M, O, { ...base, nombre: "Cejas", duracionMinutos: 30 }))!.id;
    for (const s of [manos, cejas]) await guardarServicioSede(db, M, O, centro, s, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00", 3: "08:00-22:00" }));
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Paz" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [manos, cejas] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "08:00-22:00", 3: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", apellido: "Gómez", telefono: "1144445555" }))!.id;
    const marta = (await crearCliente(db, R, O, centro, { nombre: "Marta", apellido: "Ríos", telefono: "1166667777" }))!.id;
    const temprano = en(DIA, "08:00");
    const online = (clienteId: string, fecha: string, hhmm: string, items: string[]) =>
      tomarTurno(db, null, O, { sedeId: centro, fecha, canal: "ONLINE", clienteId, items: items.map(servicioId => ({ servicioId })), inicio: en(fecha, hhmm) }, temprano).then(r => r.reservaId);

    // Lucía: un carrito de dos servicios y otra reserva suelta el mismo día, y otra al día siguiente. Marta, el mismo día.
    const carrito = await online(lucia, DIA, "10:00", [manos, cejas]);
    const suelta = await online(lucia, DIA, "15:00", [cejas]);
    const manana = await online(lucia, OTRO_DIA, "10:00", [manos]);
    const deMarta = await online(marta, DIA, "17:00", [manos]);
    const ordenar = (filas: unknown[][]) => filas.map(f => JSON.stringify(f)).sort();

    await t.test("una fila por reserva, agrupadas por clienta y día, con cada servicio y su horario", async () => {
      const grupos = await listarReservasWeb(db, R, O, centro);
      assert.deepEqual(ordenar(grupos.map(g => [g.cliente, g.dia, g.reservas.map(r => r.reservaId)])), ordenar([
        ["Lucía Gómez", DIA, [carrito, suelta]],
        ["Lucía Gómez", OTRO_DIA, [manana]],
        ["Marta Ríos", DIA, [deMarta]],
      ]));
      const fila = grupos.flatMap(g => g.reservas).find(r => r.reservaId === carrito)!;
      assert.deepEqual(fila.items.map(i => [i.servicio, i.profesional, i.inicio.toISOString()]), [
        ["Manos", "Ana Paz", en(DIA, "10:00").toISOString()],
        ["Cejas", "Ana Paz", en(DIA, "11:00").toISOString()],
      ]);
      assert.equal(fila.fin!.toISOString(), en(DIA, "11:30").toISOString());
    });

    await t.test("la cancelación desde el portal no suma otra fila: la misma reserva queda cancelada", async () => {
      await db.$transaction(async tx => {
        await tx.reserva.update({ where: { id: suelta }, data: { estado: "CANCELADA" } });
        await registrarEvento(tx, O, suelta, "CANCELADA", "CONFIRMADA", "CANCELADA", null, { canal: "PORTAL" });
      });
      const grupos = await listarReservasWeb(db, R, O, centro);
      assert.equal(grupos.flatMap(g => g.reservas).length, 4);
      const fila = grupos.flatMap(g => g.reservas).find(r => r.reservaId === suelta)!;
      assert.equal(fila.cancelada, true);
      assert.equal(fila.pendientes.length, 2, "la nueva y la cancelación, las dos sin ver");
      // El contador del menú cuenta filas (reservas con algo sin ver), no avisos sueltos.
      assert.equal((await resumenAvisosWeb(db, R, O, centro))!.pendientes, 4);
    });

    await t.test("marcar visto una fila marca todos sus avisos; «Sin ver» muestra el grupo entero", async () => {
      const grupos = await listarReservasWeb(db, R, O, centro);
      const fila = grupos.flatMap(g => g.reservas).find(r => r.reservaId === suelta)!;
      assert.equal(await marcarAvisosWebVistos(db, R, O, centro, fila.pendientes), 2);
      assert.equal((await resumenAvisosWeb(db, R, O, centro))!.pendientes, 3);
      const sinVer = await listarReservasWeb(db, R, O, centro, { soloPendientes: true });
      const deLuciaHoy = sinVer.find(g => g.dia === DIA && g.cliente === "Lucía Gómez")!;
      assert.deepEqual(deLuciaHoy.reservas.map(r => r.reservaId), [carrito, suelta], "la ya vista queda como contexto");
      assert.equal(deLuciaHoy.reservas[1]!.visto?.por, a.recepcion.nombre);

      // Marcar el grupo entero: sus ids pendientes.
      assert.equal(await marcarAvisosWebVistos(db, R, O, centro, deLuciaHoy.pendientes), 1);
      const despues = await listarReservasWeb(db, R, O, centro, { soloPendientes: true });
      assert.ok(!despues.some(g => g.clave === deLuciaHoy.clave));
      assert.equal(despues.length, 2);
    });
  } finally {
    await db.$disconnect();
  }
});

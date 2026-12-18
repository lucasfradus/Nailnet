import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { agregarEspera, registrarEntrada } from "../src/tablero.ts";
import { registrarVenta } from "../src/ventas.ts";
import { abrirCaja, cerrarCaja } from "../src/caja.ts";
import { dashboardSede } from "../src/dashboard.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Las ventas toman la fecha de hoy (como en reportes.test.ts): el dashboard se pide con la hora real.
const TZ = "America/Argentina/Buenos_Aires";
const TODOS_LOS_DIAS = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, "00:00-23:55"]));

test("dashboard de la sede (doc 48)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat.id, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, precio: "30000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos(TODOS_LOS_DIAS));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [semi] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos(TODOS_LOS_DIAS));
    const lucia = (await crearCliente(db, M, O, centro, { nombre: "Lucía", telefono: "1155551234" }))!.id;

    const ahora = new Date();
    const hoy = aLocal(ahora, TZ).fecha;
    const inicioHoy = aUtc(hoy, 0, TZ);
    // Un turno de hoy a la primera hora, tomado antes de que empiece, atendido y cobrado en efectivo.
    const reservaId = (await tomarTurno(db, R, O, { sedeId: centro, fecha: hoy, canal: "RECEPCION", clienteId: lucia, items: [{ servicioId: semi, profesionalId: ana }], inicio: aUtc(hoy, 60, TZ) }, new Date(inicioHoy.getTime() - 3_600_000))).reservaId;
    await marcarAtendida(db, R, O, reservaId, aUtc(hoy, 60, TZ));
    const cajaId = (await abrirCaja(db, ADM, O, { sedeId: centro, montoInicial: "10000" })).id;
    await registrarVenta(db, R, O, { sedeId: centro, reservaId, productos: [], cobros: [{ medio: "EFECTIVO", monto: "30000" }], claveIdempotencia: randomUUID() });
    await registrarEntrada(db, R, O, { sedeId: centro, profesionalId: ana }, new Date(ahora.getTime() - 30 * 60_000));
    await agregarEspera(db, R, O, { sedeId: centro, nombre: "Sofía", servicioIds: [semi] }, new Date(ahora.getTime() - 12 * 60_000));

    await t.test("hoy, ahora y caja abierta", async () => {
      const d = await dashboardSede(db, ADM, O, { sedeId: centro }, ahora);
      assert.equal(d.hoy, hoy);
      assert.deepEqual(d.dia.turnos, { total: 1, atendidos: 1, porAtender: 0, ausentes: 0 });
      assert.equal(d.dia.vendido, 3000000n);
      assert.deepEqual(d.dia.cobros, [{ medio: "EFECTIVO", neto: 3000000n }]);
      assert.deepEqual(d.ahora, { enLocal: 1, atendiendo: 0, libres: 1, esperando: 1, esperaMasLargaMinutos: 12, porCobrar: 0 });
      assert.deepEqual(d.caja, { abierta: true, efectivo: 4000000n }, "10.000 de apertura más 30.000 cobrados");
      assert.deepEqual(d.pendientes, { cajasConDiferencia: [], giftCardsPorVencer: 0 });
    });

    await t.test("el mes contra el mismo tramo del anterior, con la serie por día", async () => {
      const d = await dashboardSede(db, ADM, O, { sedeId: centro }, ahora);
      const dia = Number(hoy.slice(8, 10));
      assert.equal(d.mes.actual.desde, `${hoy.slice(0, 7)}-01`);
      assert.equal(d.mes.actual.hasta, hoy);
      assert.equal(d.mes.anterior.desde.slice(8), "01");
      assert.ok(d.mes.anterior.hasta < d.mes.actual.desde);
      assert.deepEqual([d.mes.actual.vendido, d.mes.actual.ticketPromedio, d.mes.actual.atendidos, d.mes.actual.clientasNuevas], [3000000n, 3000000n, 1, 1]);
      assert.deepEqual([d.mes.anterior.vendido, d.mes.anterior.ticketPromedio, d.mes.anterior.atendidos], [0n, null, 0]);
      assert.equal(d.mes.serie.actual.length, dia, "un valor por día, del 1 a hoy");
      assert.equal(d.mes.serie.actual.at(-1), 3000000n);
      assert.equal(d.mes.serie.actual.slice(0, -1).every(v => v === 0n), true);
      assert.equal(d.mes.serie.anterior.length, Number(d.mes.anterior.hasta.slice(8)));
    });

    await t.test("una caja cerrada con faltante queda para resolver", async () => {
      await cerrarCaja(db, ADM, O, { cajaId, contado: "39900", observaciones: "Faltan 100" });
      const d = await dashboardSede(db, ADM, O, { sedeId: centro }, new Date());
      assert.deepEqual(d.caja, { abierta: false, efectivo: null });
      assert.deepEqual(d.pendientes.cajasConDiferencia.map(c => [c.id, c.diferencia]), [[cajaId, -10000n]]);
    });

    await t.test("recepción no lo ve: no tiene los reportes", async () => {
      await assert.rejects(dashboardSede(db, R, O, { sedeId: centro }, ahora), AccesoDenegado);
      await assert.rejects(dashboardSede(db, ADM, O, { sedeId: randomUUID() }, ahora), AccesoDenegado);
    });
  } finally { await db.$disconnect(); }
});

import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { abrirCaja } from "../src/caja.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { guardarReglaComision } from "../src/comisiones.ts";
import { anularLiquidacion, cerrarLiquidacion, listarLiquidaciones, obtenerLiquidacion, pagarLiquidacion, propuestaLiquidacion } from "../src/liquidaciones.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { anularVenta, registrarCobro, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13"; // martes: el día de los turnos (la venta se fecha hoy y la test la mueve)
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");
const $ = (pesos: number) => BigInt(pesos) * 100n;

test("liquidación de comisiones (L01 etapa 2, doc 33)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: nails, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true, precio: "10000" });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Pérez" })).id;
    const bea = (await crearProfesional(db, M, O, centro, { nombre: "Bea" })).id;
    for (const p of [ana, bea]) {
      await guardarHabilidades(db, M, O, p, { skillIds: [], servicioIds: [semi] });
      await guardarHorarioProfesional(db, M, O, p, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    }
    await guardarReglaComision(db, ADM, O, ana, { objetivo: `categoria:${nails}`, porcentaje: "30" });
    await guardarReglaComision(db, ADM, O, bea, { objetivo: `servicio:${semi}`, porcentaje: "50" });

    const hoy = aLocal(new Date(), TZ).fecha;
    const dia = (n: number) => { const d = new Date(`${hoy}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    const libres: Record<string, number> = { [ana]: 8, [bea]: 8 };
    /** Venta de un Semi de la profesional, fechada `hace` días; cobrada con débito o pendiente. */
    const vender = async (profesionalId: string, hace: number, cobrada = true) => {
      const hora = `${String(libres[profesionalId]!++).padStart(2, "0")}:00`;
      const { reservaId } = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteProvisional: "Lucía", items: [{ servicioId: semi, profesionalId }], inicio: en(hora) }, ahora);
      await marcarAtendida(db, R, O, reservaId, en(hora));
      const v = await registrarVenta(db, R, O, { sedeId: centro, reservaId, productos: [], cobros: cobrada ? [{ medio: "TARJETA_DEBITO", monto: "10000" }] : [], claveIdempotencia: randomUUID() });
      // La venta se fecha hoy: para armar períodos pasados se mueve su fecha (sin los triggers de la venta).
      await db.$transaction([db.$executeRaw`SET LOCAL session_replication_role = replica`, db.$executeRaw`UPDATE "Venta" SET fecha = ${new Date(`${dia(hace)}T00:00:00Z`)} WHERE id = ${v.id}::uuid`]);
      return v.id;
    };
    const itemDe = async (ventaId: string) => (await db.ventaItem.findFirstOrThrow({ where: { ventaId } })).id;
    const sel = (profesionalId: string, desde: number, hasta: number) => ({ sedeId: centro, profesionalId, desde: dia(desde), hasta: dia(hasta) });

    const v1 = await vender(ana, 10), v2 = await vender(ana, 8), v3 = await vender(ana, 8, false), v5 = await vender(ana, 20);
    await vender(bea, 9);

    let primera = "";
    await t.test("propuesta: lo cobrado del período, lo pendiente aparte; solo la administración de la sede", async () => {
      const p = await propuestaLiquidacion(db, ADM, O, sel(ana, 14, 7));
      assert.deepEqual(p.lineas.map(l => [l.ventaId, l.tipo, l.monto]), [[v1, "COMISION", $(3000)], [v2, "COMISION", $(3000)]]);
      assert.deepEqual([p.total, p.pendientes.servicios, p.superpuesta, p.ultima], [$(6000), 1, null, null]);
      assert.equal(p.lineas[0]!.clienta, "Lucía");
      await assert.rejects(propuestaLiquidacion(db, R, O, sel(ana, 14, 7)), AccesoDenegado, "recepción");
      await assert.rejects(propuestaLiquidacion(db, a.profesional.id, O, sel(ana, 14, 7)), AccesoDenegado, "la profesional");
      await assert.rejects(propuestaLiquidacion(db, ADM, O, sel(ana, 1, -1)), /todavía no terminó/);
      await assert.rejects(propuestaLiquidacion(db, ADM, O, { ...sel(ana, 14, 7), profesionalId: randomUUID() }), AccesoDenegado);
    });

    await t.test("cerrar: congela líneas y total; otra que se pise se rechaza; lo anterior a la primera no se arrastra", async () => {
      primera = (await cerrarLiquidacion(db, ADM, O, sel(ana, 14, 7))).id;
      const l = await db.liquidacionComision.findUniqueOrThrow({ where: { id: primera }, include: { lineas: true } });
      assert.deepEqual([l.estado, l.total.toFixed(2), l.lineas.length], ["CERRADA", "6000.00", 2]);
      await assert.rejects(cerrarLiquidacion(db, ADM, O, sel(ana, 7, 6)), /Se pisa con la liquidación/);
      await assert.rejects(cerrarLiquidacion(db, ADM, O, sel(ana, 40, 31)), /No hay servicios cobrados/);
      const p = await propuestaLiquidacion(db, ADM, O, sel(ana, 6, 0));
      assert.deepEqual([p.ultima?.id, p.sugerido], [primera, { desde: dia(6), hasta: hoy }]);
      assert.ok(!p.lineas.some(l => l.ventaId === v5), "lo anterior a la primera liquidación no se arrastra solo");
      assert.ok(await db.auditLog.findFirst({ where: { accion: "comision.liquidacion.cerrar", entidadId: primera } }));
    });

    await t.test("dos cierres simultáneos del mismo período: pasa uno solo", async () => {
      await vender(bea, 6);
      const r = await Promise.allSettled([cerrarLiquidacion(db, ADM, O, sel(bea, 6, 6)), cerrarLiquidacion(db, M, O, sel(bea, 6, 6))]);
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.match(String((r.find(x => x.status === "rejected") as PromiseRejectedResult).reason), /Se pisa/);
    });

    let segunda = "";
    await t.test("siguiente: arrastra lo que estaba pendiente y descuenta las anuladas con un ajuste", async () => {
      await registrarCobro(db, R, O, v3, { medio: "TARJETA_DEBITO", monto: "10000", claveIdempotencia: randomUUID() });
      await anularVenta(db, R, O, v1, { motivo: "Se cargó dos veces", reponerStock: false });
      const v7 = await vender(ana, 3);
      const p = await propuestaLiquidacion(db, ADM, O, sel(ana, 6, 0));
      assert.deepEqual(p.lineas.map(l => [l.ventaId, l.tipo, l.monto]), [[v3, "COMISION", $(3000)], [v7, "COMISION", $(3000)], [v1, "AJUSTE", -$(3000)]]);
      assert.equal(p.total, $(3000));
      segunda = (await cerrarLiquidacion(db, ADM, O, sel(ana, 6, 0))).id;
      assert.equal(await db.lineaLiquidacion.count({ where: { ventaItemId: await itemDe(v1), tipo: "AJUSTE", vigente: true } }), 1, "el ajuste se hace una sola vez");
    });

    await t.test("pagar: gasto «Comisiones» en la sede; en efectivo sale de la caja; no se paga dos veces", async () => {
      await assert.rejects(pagarLiquidacion(db, ADM, O, primera, { medioPago: "CHEQUE" }), /medio/);
      await assert.rejects(pagarLiquidacion(db, R, O, primera, { medioPago: "TRANSFERENCIA" }), AccesoDenegado);
      await pagarLiquidacion(db, ADM, O, primera, { medioPago: "TRANSFERENCIA" });
      const l = await db.liquidacionComision.findUniqueOrThrow({ where: { id: primera }, include: { gasto: { include: { categoria: true } } } });
      assert.deepEqual([l.estado, l.medioPago, l.gasto?.monto.toFixed(2), l.gasto?.categoria.nombre, l.gasto?.sedeId], ["PAGADA", "TRANSFERENCIA", "6000.00", "Comisiones", centro]);
      assert.match(l.gasto!.descripcion, /^Comisiones de Ana Pérez · /);
      await assert.rejects(pagarLiquidacion(db, ADM, O, primera, { medioPago: "TRANSFERENCIA" }), /ya está pagada/);
      await assert.rejects(anularLiquidacion(db, ADM, O, primera, "Me equivoqué"), /pagada no se anula/);

      // En efectivo con la caja cerrada no se paga nada (la transacción entera se deshace).
      await assert.rejects(pagarLiquidacion(db, ADM, O, segunda, { medioPago: "EFECTIVO", desdeCaja: true }), /caja de la sede está cerrada/);
      assert.equal((await db.liquidacionComision.findUniqueOrThrow({ where: { id: segunda } })).estado, "CERRADA");
      await abrirCaja(db, ADM, O, { sedeId: centro, montoInicial: "50000" });
      const { gastoId } = await pagarLiquidacion(db, ADM, O, segunda, { medioPago: "EFECTIVO", desdeCaja: true });
      const mov = await db.movimientoCaja.findFirstOrThrow({ where: { gastoId: gastoId! } });
      assert.deepEqual([mov.tipo, mov.monto.toFixed(2)], ["EGRESO_GASTO", "-3000.00"]);
      assert.equal(await db.categoriaGasto.count({ where: { organizacionId: O, nombre: "Comisiones" } }), 1, "la categoría se crea una sola vez");
    });

    await t.test("anular una sin pagar: sus servicios vuelven a quedar libres", async () => {
      const deBea = (await listarLiquidaciones(db, ADM, O, { sedeId: centro, profesionalId: bea }))[0]!;
      await assert.rejects(anularLiquidacion(db, ADM, O, deBea.id, "x"), /motivo/);
      await anularLiquidacion(db, ADM, O, deBea.id, "Faltaba un servicio");
      const l = await db.liquidacionComision.findUniqueOrThrow({ where: { id: deBea.id }, include: { lineas: true } });
      assert.deepEqual([l.estado, l.motivoAnulacion, l.lineas.every(x => !x.vigente)], ["ANULADA", "Faltaba un servicio", true]);
      assert.equal((await propuestaLiquidacion(db, ADM, O, sel(bea, 6, 6))).total, $(5000), "50 % de 10.000, otra vez disponible");
      await cerrarLiquidacion(db, ADM, O, sel(bea, 6, 6));
    });

    await t.test("lectura: la administración ve la sede; la profesional solo las suyas y sin abrir ventas", async () => {
      const deSede = await listarLiquidaciones(db, ADM, O, { sedeId: centro });
      assert.equal(deSede.length, 4, "dos de Ana y dos de Bea (una anulada)");
      await assert.rejects(listarLiquidaciones(db, R, O, { sedeId: centro }), AccesoDenegado);
      const detalle = await obtenerLiquidacion(db, ADM, O, segunda);
      assert.deepEqual([detalle.comisiones, detalle.ajustes, detalle.total, detalle.puede.pagar], [$(6000), -$(3000), $(3000), false]);
      assert.equal(detalle.lineas.at(-1)!.ventaAnulada, true);

      await db.profesional.update({ where: { id: ana }, data: { usuarioId: a.profesional.id } });
      const propias = await listarLiquidaciones(db, a.profesional.id, O);
      assert.deepEqual(propias.map(x => x.id).sort(), [primera, segunda].sort());
      const vista = await obtenerLiquidacion(db, a.profesional.id, O, primera);
      assert.ok(vista.lineas.every(x => x.ventaId === null) && vista.gastoId === null && !vista.puede.pagar);
      await assert.rejects(obtenerLiquidacion(db, a.profesional.id, O, deSede.find(x => x.profesional.id === bea)!.id), AccesoDenegado);
      await assert.rejects(listarLiquidaciones(db, a.profesional.id, O, { profesionalId: bea }), AccesoDenegado);
    });

    await t.test("la base protege lo liquidado: no cambia, no se borra y un servicio no se liquida dos veces", async () => {
      await assert.rejects(db.liquidacionComision.update({ where: { id: primera }, data: { total: "1.00" } }), /Lo liquidado no cambia/);
      await assert.rejects(db.liquidacionComision.delete({ where: { id: segunda } }), /no se borra/);
      const linea = await db.lineaLiquidacion.findFirstOrThrow({ where: { liquidacionId: primera } });
      await assert.rejects(db.lineaLiquidacion.update({ where: { id: linea.id }, data: { monto: "1.00" } }), /solo cambia vigente/);
      await assert.rejects(db.lineaLiquidacion.create({ data: { organizacionId: O, liquidacionId: segunda, ventaItemId: linea.ventaItemId, tipo: "COMISION", base: "10000", porcentaje: "30", monto: "3000" } }), /Unique constraint/);
      await assert.rejects(db.lineaLiquidacion.create({ data: { organizacionId: O, liquidacionId: segunda, ventaItemId: await itemDe(v2), tipo: "AJUSTE", base: "10000", porcentaje: "30", monto: "3000" } }), /LineaLiquidacion_forma/, "un ajuste es negativo");
    });
  } finally {
    await db.$disconnect();
  }
});

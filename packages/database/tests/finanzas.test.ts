import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { abrirCaja, cerrarCaja } from "../src/caja.ts";
import { crearCategoria, guardarServicio } from "../src/catalogo.ts";
import { crearCliente } from "../src/clientes.ts";
import { crearCuenta, guardarCondicionCuenta, guardarCondicionMedio, registrarAjuste, registrarAporte, registrarPase, resumenCuentas } from "../src/cuentas.ts";
import { cashflow, crearPrevisto, detalleEgresos, detalleIngresos, estadoResultados, listarPrevistos, opcionesFinanzas, pagarPrevisto, posicionCajas, quitarPrevisto } from "../src/finanzas.ts";
import { actualizarCategoriaGasto, anularGasto, crearCategoriaGasto, listarCategoriasGasto, registrarGasto } from "../src/gastos.ts";
import { aprobarLiquidacion, cargarLiquidacion, pagarLiquidacion } from "../src/liquidaciones.ts";
import { crearMedioPago } from "../src/medios-pago.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { reporteSede } from "../src/reportes.ts";
import { guardarPrecioProducto, guardarProducto, registrarCompra } from "../src/stock.ts";
import { anularVenta, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const $ = (pesos: number) => BigInt(pesos) * 100n;

test("reportes financieros (D46, doc 70)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, ADM = a.admin.id, R = a.recepcion.id, O = a.org.id, centro = a.centro.id;
    const hoy = aLocal(new Date(), "America/Argentina/Buenos_Aires").fecha;
    const masDias = (n: number) => { const d = new Date(`${hoy}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const en = (n: number) => new Date(Date.now() + n * 86_400_000);
    const p = { sedeId: centro, desde: masDias(-10), hasta: masDias(20) };
    const resultado = () => estadoResultados(db, F, O, p), flujo = (ahora?: Date) => cashflow(db, F, O, p, ahora);
    const monto = (l: readonly { nombre: string; monto: bigint }[], n: string) => l.find(x => x.nombre === n)?.monto ?? 0n;
    // El cashflow y la posición tienen que dar siempre lo mismo que la pantalla de Cajas.
    const cuadra = async () => {
      const [r, pos, f] = [await resumenCuentas(db, F, O, centro), await posicionCajas(db, F, O, { sedeId: centro, fecha: hoy }), await flujo()];
      assert.deepEqual([pos.disponible, pos.aAcreditar], [r.disponible, r.aAcreditar], "posición = cajas");
      assert.equal(f.saldoReal, r.disponible, "cashflow = cajas");
      assert.equal(f.saldoInicial + f.filas.filter(x => !x.proyectado).reduce((s, x) => s + x.neto, 0n), f.saldoReal, "el cuadro cierra");
      for (const c of pos.cajas.filter(x => x.tipo !== "RECEPCION")) {
        const s = await db.movimientoCuenta.aggregate({ where: { cuentaId: c.id }, _sum: { monto: true } });
        assert.equal(c.total, BigInt((s._sum.monto?.mul(100) ?? 0).toFixed(0)), `${c.nombre} = la suma de sus movimientos`);
      }
      return { pos, f };
    };

    const cuentas = (await resumenCuentas(db, F, O, centro)).cuentas, id = (n: string) => cuentas.find(c => c.nombre === n)!.id;
    const recepcion = id("Recepción"), oficina = id("Oficina"), aportes = id("Aportes");
    const esmalte = (await guardarProducto(db, M, O, { nombre: "Esmalte", unidad: "UNIDAD", vendible: true, activo: true })).id;
    await guardarPrecioProducto(db, ADM, O, centro, esmalte, "100000");
    await registrarCompra(db, M, O, { sedeId: centro, proveedor: "Distribuidora", fecha: hoy, items: [{ productoId: esmalte, cantidad: "50", costoUnitario: "500" }] });
    const cc = (await crearCuenta(db, F, O, { sedeId: centro, nombre: "Recaudadora", tipo: "DIGITAL" })).id;
    const medioCC = (await crearMedioPago(db, ADM, O, centro, { nombre: "Transferencias CC", tipo: "TRANSFERENCIA", ajuste: "0" })).id;
    await guardarCondicionMedio(db, F, O, { medioPagoId: medioCC, cuentaId: cc, comision: "3,5", dias: "3", desde: hoy });
    await guardarCondicionCuenta(db, F, O, { cuentaId: cc, cashback: "1", sobre: "SALIDAS", desde: hoy });
    const efectivo = (await db.medioPagoSede.findFirstOrThrow({ where: { sedeId: centro, tipo: "EFECTIVO" } })).id;
    await db.medioPagoSede.update({ where: { id: efectivo }, data: { ajustePct: "0" } });
    const vender = (medio: string) => registrarVenta(db, R, O, { sedeId: centro, productos: [{ productoId: esmalte, cantidad: "1" }], cobros: [{ medio, monto: "100000" }], claveIdempotencia: randomUUID() });
    const alquiler = (await crearCategoriaGasto(db, M, O, { nombre: "Alquiler del local", sedeId: null, rubro: "ALQUILER" })).id;
    const varios = (await crearCategoriaGasto(db, M, O, { nombre: "Varios", sedeId: null })).id;
    const gasto = (categoriaId: string, m: string, cuentaId: string | null, medioPago = "TRANSFERENCIA") => registrarGasto(db, F, O, { sedeId: centro, categoriaId, fecha: hoy, monto: m, medioPago, descripcion: "Pago de prueba", cuentaId });

    await t.test("solo el dueño: ni administración, ni recepción, ni otra sede", async () => {
      for (const u of [ADM, R, a.profesional.id]) for (const f of [
        () => estadoResultados(db, u, O, p), () => cashflow(db, u, O, p), () => posicionCajas(db, u, O, { sedeId: centro, fecha: hoy }), () => detalleIngresos(db, u, O, p), () => detalleEgresos(db, u, O, p), () => opcionesFinanzas(db, u, O, centro),
        () => listarPrevistos(db, u, O, centro), () => crearPrevisto(db, u, O, { sedeId: centro, categoriaId: varios, fecha: hoy, monto: "1", descripcion: "No puede" }),
      ]) await assert.rejects(f(), AccesoDenegado);
      await assert.rejects(estadoResultados(db, F, O, { ...p, sedeId: a.sur.id }), AccesoDenegado, "Sur es de otro franquiciado");
      await reporteSede(db, ADM, O, { sedeId: centro, desde: p.desde, hasta: hoy });
      await estadoResultados(db, M, O, p);
      await assert.rejects(estadoResultados(db, F, O, { ...p, desde: masDias(21) }), DatosInvalidos);
    });

    await t.test("ventas por fecha de venta, con la comisión del medio como egreso", async () => {
      await abrirCaja(db, R, O, { sedeId: centro, montoInicial: "80000" });
      await vender(efectivo);
      const ventaCC = await vender(medioCC);
      const anulada = await vender(medioCC);
      await anularVenta(db, ADM, O, anulada.id, { motivo: "Prueba de anulación", reponerStock: true });
      const r = await resultado();
      assert.deepEqual([monto(r.ingresos, "Productos"), monto(r.egresos, "Comisiones de medios de pago"), r.resultado], [$(200_000), $(3_500), $(196_500)]);
      assert.equal(r.aparte.compras.total, $(25_000), "la compra de stock se informa, no resta");
      const { f, pos } = await cuadra();
      const [dia] = f.filas;
      assert.deepEqual([dia!.fecha, dia!.cobros, dia!.ajustes, dia!.saldo], [hoy, $(100_000), $(80_000), $(180_000)], "el fondo de la caja va en ajustes");
      assert.deepEqual(f.filas.filter(x => x.proyectado).map(x => [x.fecha, x.cobros, x.comisiones, x.saldo]), [[masDias(3), $(100_000), -$(3_500), $(276_500)]], "lo que se acredita, en su día");
      assert.deepEqual(pos.cajas.find(c => c.id === cc)!.proxima, masDias(3));
      const i = await detalleIngresos(db, F, O, p);
      assert.deepEqual([i.filas.length, i.bruto, i.comision, i.neto], [4, $(200_000), -$(3_500), $(196_500)]);
      const uno = (await detalleIngresos(db, F, O, { ...p, cajaId: cc })).filas.find(x => x.ventaId === ventaCC.id)!;
      assert.deepEqual([uno.bruto, uno.comision, uno.neto, uno.acredita], [$(100_000), -$(3_500), $(96_500), masDias(3)]);
      assert.deepEqual((await detalleIngresos(db, F, O, { ...p, medio: "EFECTIVO" })).filas.map(x => x.caja?.nombre), ["Recepción"]);
    });

    await t.test("un aporte, un pase y un ajuste no cambian el resultado", async () => {
      const antes = await resultado();
      await registrarAporte(db, F, O, { cuentaId: aportes, monto: "300000", aportante: "Socia A" });
      await registrarPase(db, F, O, { sedeId: centro, origenId: aportes, destinoId: oficina, monto: "50000", motivo: "Fondo para la oficina" });
      await registrarPase(db, R, O, { sedeId: centro, origenId: recepcion, destinoId: oficina, monto: "30000", motivo: "Alivio de la tarde" });
      await registrarAjuste(db, F, O, { cuentaId: cc, monto: "200000", motivo: "Saldo inicial" });
      const r = await resultado();
      assert.deepEqual([r.totalIngresos, r.totalEgresos, r.resultado, r.margen], [antes.totalIngresos, antes.totalEgresos, antes.resultado, antes.margen]);
      assert.equal(r.aparte.aportes, $(300_000));
      const { f } = await cuadra();
      assert.deepEqual([f.filas[0]!.aportes, f.filas[0]!.ajustes], [$(300_000), $(280_000)], "los pases se compensan");
      assert.equal((await detalleIngresos(db, F, O, p)).filas.some(x => x.bruto === $(300_000)), false);
    });

    await t.test("gastos por rubro; uno anulado no cuenta y el cashback de la salida suma", async () => {
      await gasto(alquiler, "50000", cc);
      const g = await gasto(alquiler, "7000", oficina, "EFECTIVO");
      await anularGasto(db, F, O, g.id, "Se cargó dos veces");
      await gasto(varios, "10000", null);
      let r = await resultado();
      assert.deepEqual([monto(r.egresos, "Alquiler"), monto(r.egresos, "Sin rubro"), monto(r.ingresos, "Cashback de las cuentas"), r.sinRubro], [$(50_000), $(10_000), $(500), ["Varios"]]);
      const e = await detalleEgresos(db, F, O, p);
      assert.equal(e.total, r.totalEgresos, "el detalle da lo mismo que el resultado");
      assert.equal((await detalleEgresos(db, F, O, { ...p, rubro: "ALQUILER" })).total, $(50_000));
      assert.equal((await detalleEgresos(db, F, O, { ...p, rubro: "MEDIOS" })).total, $(3_500));
      assert.deepEqual((await detalleEgresos(db, F, O, { ...p, cajaId: "ninguna" })).filas.map(x => [x.categoria, x.monto]), [["Varios", $(10_000)]]);
      assert.equal((await cuadra()).f.sinCaja.gastado, $(10_000), "lo que no salió de una caja se avisa");
      assert.deepEqual((await detalleIngresos(db, F, O, { ...p, tipo: "CASHBACK" })).filas.map(x => x.neto), [$(500)]);
      await assert.rejects(actualizarCategoriaGasto(db, F, O, varios, { rubro: "OTROS" }), AccesoDenegado, "una global la edita el master");
      await assert.rejects(actualizarCategoriaGasto(db, M, O, varios, { rubro: "CUALQUIERA" }), DatosInvalidos);
      await actualizarCategoriaGasto(db, M, O, varios, { rubro: "OTROS" });
      assert.equal((await listarCategoriasGasto(db, F, O, centro)).categorias.find(c => c.id === varios)!.rubro, "OTROS");
      r = await resultado();
      assert.deepEqual([monto(r.egresos, "Otros"), r.sinRubro], [$(10_000), []]);
    });

    await t.test("los sueldos aprobados se proyectan hasta que se pagan, y ahí son gasto de Personal", async () => {
      const bea = (await crearProfesional(db, M, O, centro, { nombre: "Bea" })).id;
      const { id: liq } = await cargarLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: bea, desde: masDias(-3), hasta: masDias(-3), ajusteMonto: "60000", ajusteMotivo: "Premio del mes" });
      assert.equal((await flujo()).proyeccion.sueldos, 0n, "sin aprobar no se proyecta");
      await aprobarLiquidacion(db, F, O, liq);
      const f = await flujo();
      assert.equal(f.proyeccion.sueldos, $(60_000));
      assert.deepEqual(f.filas.filter(x => x.proyectado && x.fecha === hoy).map(x => x.gastos), [-$(60_000)]);
      await pagarLiquidacion(db, ADM, O, liq, { cuentaId: oficina, medioPago: "EFECTIVO", monto: "20000" });
      assert.deepEqual([(await flujo()).proyeccion.sueldos, (await resultado()).aparte.sueldosPorPagar], [$(40_000), $(40_000)]);
      await pagarLiquidacion(db, ADM, O, liq, { cuentaId: oficina, medioPago: "EFECTIVO" });
      assert.equal((await flujo()).proyeccion.sueldos, 0n);
      assert.equal(monto((await resultado()).egresos, "Personal"), $(60_000), "la categoría de sueldos es de Personal");
      await cuadra();
    });

    await t.test("gastos previstos: se proyectan, se pagan una sola vez y vuelven si el gasto se anula", async () => {
      const antes = (await flujo()).saldoProyectado;
      const { ids } = await crearPrevisto(db, F, O, { sedeId: centro, categoriaId: alquiler, fecha: masDias(5), monto: "40000", descripcion: "Alquiler del mes", meses: "3" });
      assert.equal(ids.length, 3);
      let f = await flujo();
      assert.deepEqual([f.proyeccion.previstos, f.saldoProyectado], [$(40_000), antes - $(40_000)], "solo el que cae en el período");
      assert.equal((await flujo(en(10))).filas.find(x => x.proyectado)!.fecha, masDias(10), "uno vencido se proyecta para hoy");
      const pagar = () => pagarPrevisto(db, F, O, ids[0]!, { monto: "45000", medioPago: "TRANSFERENCIA", cuentaId: cc });
      const dos = await Promise.allSettled([pagar(), pagar()]);
      assert.deepEqual(dos.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      f = await flujo();
      assert.deepEqual([f.proyeccion.previstos, monto((await resultado()).egresos, "Alquiler")], [0n, $(95_000)], "con lo que se pagó de verdad");
      await cuadra();
      const pagado = await db.gastoPrevisto.findUniqueOrThrow({ where: { id: ids[0]! } });
      await anularGasto(db, F, O, pagado.gastoId!, "Transferencia rechazada");
      assert.equal((await flujo()).proyeccion.previstos, $(40_000));
      await assert.rejects(pagarPrevisto(db, ADM, O, ids[0]!, { monto: "", medioPago: "TRANSFERENCIA", cuentaId: cc }), AccesoDenegado);
      for (const x of ids) await quitarPrevisto(db, F, O, x);
      await assert.rejects(quitarPrevisto(db, F, O, ids[1]!), /ya se quitó/);
      assert.equal((await listarPrevistos(db, F, O, centro)).previstos.length, 0);
    });

    await t.test("la seña de quien faltó es del local; la que quedó a favor o se aplicó, no", async () => {
      const pr = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id, cat = (await crearCategoria(db, M, O, "Uñas"))!;
      const semi = (await guardarServicio(db, M, O, { categoriaId: cat.id, nombre: "Semi", duracionMinutos: 30, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: null, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
      let horas = 2;
      /** Un turno señado y reprogramado: el pago queda en la reserva original. */
      const turno = async (estado: "AUSENTE" | "CANCELADA", destino: "local" | "clienta") => {
        const c = (await crearCliente(db, M, O, centro, { nombre: "Lucía", email: `${randomUUID()}@example.invalid` }))!.id;
        const inicio = new Date(Date.now() - 86_400_000 * horas++), fin = new Date(inicio.getTime() + 1_800_000), base = { organizacionId: O, sedeId: centro, clienteId: c, canal: "ONLINE" as const };
        const original = (await db.reserva.create({ data: { ...base, estado: "CANCELADA" } })).id;
        const nueva = (await db.reserva.create({ data: { ...base, estado, reemplazaId: original } })).id;
        await db.reservaItem.create({ data: { organizacionId: O, reservaId: nueva, posicion: 0, servicioId: semi, profesionalId: pr, inicio, fin, ocupaDesde: inicio, ocupaHasta: fin, duracionMinutos: 30, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, precio: "30000" } });
        const pago = { organizacionId: O, sedeId: centro, reservaId: original, proveedor: "MERCADO_PAGO" as const, ambiente: "PRUEBA" as const, monto: "9000" };
        const checkoutId = (await db.checkoutPago.create({ data: { ...pago, expiraEn: fin } })).id;
        const pagoId = (await db.pago.create({ data: { ...pago, checkoutId, externoId: randomUUID(), moneda: "ARS", estado: "APROBADO", estadoExterno: "approved", aprobadoEn: inicio } })).id;
        if (destino === "clienta") await db.movimientoSaldoFavor.create({ data: { organizacionId: O, sedeId: centro, clienteId: c, tipo: "ACREDITACION", monto: "9000", pagoId, reservaId: nueva } });
      };
      const antes = await resultado();
      await turno("AUSENTE", "local"); await turno("AUSENTE", "clienta"); await turno("CANCELADA", "clienta");
      const r = await resultado();
      assert.equal(monto(r.ingresos, "Señas de clientas que faltaron"), $(9_000), "una sola");
      assert.equal(r.resultado, antes.resultado + $(9_000));
      assert.equal((await detalleIngresos(db, F, O, { ...p, tipo: "SENA" })).bruto, $(27_000), "en ingresos figura todo lo cobrado");
      assert.equal((await flujo()).sinCaja.cobrado, $(27_000), "Mercado Pago no tiene caja en esta sede");
    });

    await t.test("posición a una fecha pasada, con la caja cerrada y la diferencia de arqueo", async () => {
      const ayer = await posicionCajas(db, F, O, { sedeId: centro, fecha: masDias(-1) });
      assert.deepEqual([ayer.disponible, ayer.aAcreditar], [0n, 0n]);
      await assert.rejects(posicionCajas(db, F, O, { sedeId: centro, fecha: masDias(1) }), DatosInvalidos);
      const luego = await posicionCajas(db, F, O, { sedeId: centro, fecha: masDias(3) }, en(3));
      assert.equal(luego.aAcreditar, 0n);
      const caja = await db.caja.findFirstOrThrow({ where: { sedeId: centro, estado: "ABIERTA" } });
      const esperado = (await posicionCajas(db, F, O, { sedeId: centro, fecha: hoy })).cajas.find(c => c.id === recepcion)!.disponible;
      await cerrarCaja(db, R, O, { cajaId: caja.id, contado: String(esperado / 100n - 1000n), observaciones: "Faltan mil" });
      const { pos } = await cuadra();
      assert.equal(pos.cajas.find(c => c.id === recepcion)!.disponible, esperado - $(1_000));
    });
  } finally { await db.$disconnect(); }
});

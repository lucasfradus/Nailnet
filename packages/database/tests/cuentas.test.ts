import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { abrirCaja, estadoCaja, revertirMovimientoCaja } from "../src/caja.ts";
import { actualizarCuenta, cajasParaElegir, condicionesMedios, crearCuenta, guardarCondicionCuenta, guardarCondicionMedio, obtenerCuenta, registrarAjuste, registrarAporte, registrarPase, resumenCuentas, revertirMovimientoCuenta, revertirPase } from "../src/cuentas.ts";
import { anularGasto, registrarGasto } from "../src/gastos.ts";
import { aprobarLiquidacion, cargarLiquidacion, obtenerLiquidacion, pagarLiquidacion, rechazarLiquidacion } from "../src/liquidaciones.ts";
import { crearMedioPago } from "../src/medios-pago.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { obtenerRecibo } from "../src/recibos-staff.ts";
import { guardarPrecioProducto, guardarProducto, registrarCompra } from "../src/stock.ts";
import { anularVenta, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const $ = (pesos: number) => BigInt(pesos) * 100n;

test("cajas de la sede (D42, doc 66)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, ADM = a.admin.id, R = a.recepcion.id, O = a.org.id, centro = a.centro.id;
    const hoy = aLocal(new Date(), "America/Argentina/Buenos_Aires").fecha;
    const masDias = (n: number) => { const d = new Date(`${hoy}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const en3 = new Date(Date.now() + 3 * 86_400_000);
    const resumen = (ahora?: Date) => resumenCuentas(db, F, O, centro, ahora);
    const caja = async (nombre: string, ahora?: Date) => (await resumen(ahora)).cuentas.find(c => c.nombre === nombre)!;
    const inicial = (await resumen()).cuentas, id = (n: string) => inicial.find(c => c.nombre === n)!.id;
    const recepcion = id("Recepción"), oficina = id("Oficina"), aportes = id("Aportes");

    const esmalte = (await guardarProducto(db, M, O, { nombre: "Esmalte", unidad: "UNIDAD", vendible: true, activo: true })).id;
    await guardarPrecioProducto(db, ADM, O, centro, esmalte, "100000");
    await registrarCompra(db, M, O, { sedeId: centro, proveedor: "Distribuidora", fecha: hoy, items: [{ productoId: esmalte, cantidad: "50", costoUnitario: "500" }] });
    const vender = (medio: string, monto = "100000") => registrarVenta(db, R, O, { sedeId: centro, productos: [{ productoId: esmalte, cantidad: "1" }], cobros: [{ medio, monto }], claveIdempotencia: randomUUID() });
    const categoria = (await db.categoriaGasto.create({ data: { organizacionId: O, nombre: "Alquiler" } })).id;
    const gasto = (actor: string, cuentaId: string | null | undefined, monto: string, medioPago = "TRANSFERENCIA") => registrarGasto(db, actor, O, { sedeId: centro, categoriaId: categoria, fecha: hoy, monto, medioPago, descripcion: "Alquiler del local", cuentaId });

    await t.test("cada sede nace con Recepción, Oficina y Aportes; los saldos son del dueño", async () => {
      assert.deepEqual(inicial.map(c => [c.nombre, c.tipo, c.disponible]), [["Recepción", "RECEPCION", 0n], ["Oficina", "EFECTIVO", 0n], ["Aportes", "APORTES", 0n]]);
      for (const u of [ADM, R, a.profesional.id]) {
        await assert.rejects(resumenCuentas(db, u, O, centro), AccesoDenegado);
        await assert.rejects(obtenerCuenta(db, u, O, oficina), AccesoDenegado);
        await assert.rejects(condicionesMedios(db, u, O, centro), AccesoDenegado);
        await assert.rejects(crearCuenta(db, u, O, { sedeId: centro, nombre: "Otra", tipo: "DIGITAL" }), AccesoDenegado);
        await assert.rejects(registrarAporte(db, u, O, { cuentaId: aportes, monto: "1", aportante: "Socio" }), AccesoDenegado);
        await assert.rejects(registrarAjuste(db, u, O, { cuentaId: oficina, monto: "1", motivo: "Saldo inicial" }), AccesoDenegado);
      }
      await assert.rejects(resumenCuentas(db, F, O, a.sur.id), AccesoDenegado, "Sur es de otro franquiciado");
      assert.equal((await resumenCuentas(db, M, O, centro)).puedeOperar, true);
      assert.deepEqual(await cajasParaElegir(db, ADM, O, centro).then(x => [x.verSaldos, x.cuentas.length]), [false, 3]);
      await assert.rejects(cajasParaElegir(db, a.profesional.id, O, centro), AccesoDenegado);
    });

    let cc = "", medioCC = "", ventaCC = "";
    await t.test("una venta de $100.000 por Transferencias CC deja $96.500 a acreditar a los 3 días", async () => {
      medioCC = (await crearMedioPago(db, ADM, O, centro, { nombre: "Transferencias CC", tipo: "TRANSFERENCIA", ajuste: "0" })).id;
      await vender(medioCC);
      assert.equal(await db.movimientoCuenta.count({ where: { organizacionId: O } }), 0, "sin configurar, el cobro no cambia");
      cc = (await crearCuenta(db, F, O, { sedeId: centro, nombre: "Recaudadora", tipo: "DIGITAL" })).id;
      await assert.rejects(crearCuenta(db, F, O, { sedeId: centro, nombre: "recaudadora", tipo: "DIGITAL" }), /ese nombre/);
      await assert.rejects(crearCuenta(db, F, O, { sedeId: centro, nombre: "Otra recepción", tipo: "RECEPCION" }), DatosInvalidos);
      await assert.rejects(guardarCondicionMedio(db, F, O, { medioPagoId: medioCC, cuentaId: oficina, comision: "1", dias: "0", desde: hoy }), /posnet o cuenta digital/);
      await assert.rejects(guardarCondicionMedio(db, F, O, { medioPagoId: medioCC, cuentaId: null, comision: "1", dias: "0", desde: hoy }), /a qué caja/);
      await guardarCondicionMedio(db, F, O, { medioPagoId: medioCC, cuentaId: cc, comision: "3,5", dias: "3", desde: hoy });
      await guardarCondicionCuenta(db, F, O, { cuentaId: cc, cashback: "1", sobre: "SALIDAS", desde: hoy });
      ventaCC = (await vender(medioCC)).id;
      const c = await caja("Recaudadora");
      assert.deepEqual([c.disponible, c.aAcreditar, c.proxima], [0n, $(96_500), masDias(3)]);
      const luego = await caja("Recaudadora", en3);
      assert.deepEqual([luego.disponible, luego.aAcreditar], [$(96_500), 0n]);
      const d = await obtenerCuenta(db, F, O, cc);
      assert.deepEqual(d.movimientos.map(m => [m.tipo, m.monto, m.porcentaje]), [["COMISION", -$(3_500), 350n], ["COBRO", $(100_000), null]]);
      assert.equal(d.movimientos[1]!.ventaId, ventaCC, "la venta conserva el bruto");
    });

    await t.test("una condición futura no toca lo de hoy, y lo ya cobrado queda congelado", async () => {
      await guardarCondicionMedio(db, F, O, { medioPagoId: medioCC, cuentaId: cc, comision: "10", dias: "0", desde: masDias(1) });
      const m = (await condicionesMedios(db, F, O, centro)).medios.find(x => x.id === medioCC)!;
      assert.deepEqual([m.vigente!.comisionPct, m.proximas.map(p => p.comisionPct)], [350n, [1000n]]);
      assert.equal((await caja("Recaudadora")).aAcreditar, $(96_500));
    });

    await t.test("anular la venta saca el cobro y su comisión, también de lo que falta acreditar", async () => {
      await anularVenta(db, ADM, O, ventaCC, { motivo: "Prueba de anulación", reponerStock: false });
      for (const cuando of [new Date(), en3]) { const c = await caja("Recaudadora", cuando); assert.deepEqual([c.disponible, c.aAcreditar], [0n, 0n]); }
    });

    await t.test("aportes y ajustes: quién aportó, con motivo y anulables una sola vez", async () => {
      await assert.rejects(registrarAporte(db, F, O, { cuentaId: oficina, monto: "100", aportante: "Socia" }), /caja de aportes/);
      await assert.rejects(registrarAjuste(db, F, O, { cuentaId: recepcion, monto: "100", motivo: "Saldo inicial" }), DatosInvalidos);
      const ap = await registrarAporte(db, F, O, { cuentaId: aportes, monto: "300000", aportante: "Socia A" });
      assert.equal((await obtenerCuenta(db, F, O, aportes)).movimientos[0]!.aportante, "Socia A");
      const dos = await Promise.allSettled([1, 2].map(() => revertirMovimientoCuenta(db, F, O, ap.id, "Se cargó mal")));
      assert.deepEqual(dos.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      assert.equal((await caja("Aportes")).disponible, 0n);
      await registrarAporte(db, F, O, { cuentaId: aportes, monto: "300000", aportante: "Socia A" });
      await registrarAjuste(db, F, O, { cuentaId: cc, monto: "200000", motivo: "Saldo inicial" });
    });

    await t.test("un pase de $50.000 no cambia el total de la sede ni el arqueo de recepción", async () => {
      await abrirCaja(db, R, O, { sedeId: centro, montoInicial: "80000" });
      const antes = await resumen();
      const p = await registrarPase(db, F, O, { sedeId: centro, origenId: aportes, destinoId: oficina, monto: "50000", motivo: "Fondo para la oficina" });
      const despues = await resumen();
      assert.equal(despues.disponible, antes.disponible);
      assert.deepEqual([(await caja("Oficina")).disponible, (await caja("Aportes")).disponible, (await caja("Recepción")).disponible], [$(50_000), $(250_000), $(80_000)]);
      // Con cashback sobre las salidas, el pase desde la digital suma el 1 %.
      await registrarPase(db, F, O, { sedeId: centro, origenId: cc, destinoId: oficina, monto: "100000", motivo: "Retiro de efectivo" });
      assert.equal((await caja("Recaudadora")).disponible, $(101_000));
      await assert.rejects(registrarPase(db, F, O, { sedeId: centro, origenId: oficina, destinoId: aportes, monto: "150001", motivo: "Más de lo que hay" }), /hay \$ 150000,00/);
      await revertirPase(db, F, O, p.id, "Se cargó mal");
      await assert.rejects(revertirPase(db, F, O, p.id, "Se cargó mal"), /ya fue anulado/);
      assert.deepEqual([(await caja("Oficina")).disponible, (await caja("Aportes")).disponible], [$(100_000), $(300_000)]);
    });

    await t.test("alivio: recepción pasa a Oficina, sale del arqueo y se anula solo entero", async () => {
      const p = await registrarPase(db, R, O, { sedeId: centro, origenId: recepcion, destinoId: oficina, monto: "30000", motivo: "Alivio de la tarde" });
      assert.equal((await caja("Recepción")).disponible, $(50_000));
      await assert.rejects(registrarPase(db, R, O, { sedeId: centro, origenId: recepcion, destinoId: oficina, monto: "50001", motivo: "Más de lo que hay" }), DatosInvalidos);
      for (const u of [R, ADM]) {
        await assert.rejects(registrarPase(db, u, O, { sedeId: centro, origenId: oficina, destinoId: recepcion, monto: "1", motivo: "Vuelta de la oficina" }), AccesoDenegado);
        await assert.rejects(registrarPase(db, u, O, { sedeId: centro, origenId: recepcion, destinoId: aportes, monto: "1", motivo: "No es un alivio" }), AccesoDenegado);
        await assert.rejects(revertirPase(db, u, O, p.id, "Se cargó mal"), AccesoDenegado);
      }
      const pata = await db.movimientoCaja.findFirstOrThrow({ where: { paseId: p.id } });
      await assert.rejects(revertirMovimientoCaja(db, F, O, pata.id, "Una sola pata"), /pase entre cajas/);
      await revertirPase(db, F, O, p.id, "Se contó mal");
      assert.equal((await caja("Recepción")).disponible, $(80_000));
      const abierta = (await estadoCaja(db, R, O, centro)).abierta!;
      assert.equal(abierta.esperado, "80000.00", "el arqueo de recepción da lo mismo");
      assert.deepEqual(abierta.movimientos.filter(m => m.pase).map(m => m.revertible), [false, false]);
    });

    await t.test("un gasto sale de la caja elegida, no la deja en negativo y al anularlo vuelve", async () => {
      await assert.rejects(gasto(F, cc, "1000", "EFECTIVO"), /no sale efectivo/);
      await assert.rejects(gasto(F, oficina, "1000", "TRANSFERENCIA"), /sale efectivo/);
      await assert.rejects(gasto(F, a.norte.id, "1000"), AccesoDenegado, "una caja ajena no existe");
      const sinSaldo = await gasto(ADM, cc, "500000").then(() => "", e => (e as Error).message);
      assert.match(sinSaldo, /no tiene saldo disponible suficiente$/, "la administración no ve cuánto hay");
      const g = await gasto(ADM, cc, "50000");
      assert.equal((await caja("Recaudadora")).disponible, $(51_500), "−50.000 y 1 % de cashback");
      await anularGasto(db, ADM, O, g.id, "Se cargó dos veces");
      assert.equal((await caja("Recaudadora")).disponible, $(101_000));
      // De recepción: como siempre, por su caja.
      const e = await gasto(ADM, recepcion, "10000", "EFECTIVO");
      assert.equal((await caja("Recepción")).disponible, $(70_000));
      await anularGasto(db, ADM, O, e.id, "Se cargó dos veces");
      assert.equal(await db.movimientoCuenta.count({ where: { gastoId: e.id } }), 0);
      await gasto(ADM, null, "10000", "EFECTIVO");
      assert.equal((await caja("Recepción")).disponible, $(80_000), "de ninguna caja");
      // Dos gastos a la vez no gastan dos veces el mismo saldo.
      const dos = await Promise.allSettled([1, 2].map(() => gasto(F, cc, "100000")));
      assert.deepEqual(dos.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      assert.equal((await caja("Recaudadora")).disponible, $(2_000));
      await registrarAjuste(db, F, O, { cuentaId: cc, monto: "98000", motivo: "Vuelve a cien mil" });
    });

    await t.test("una liquidación se paga en partes y desde varias cajas, sin superar el total", async () => {
      const bea = (await crearProfesional(db, M, O, centro, { nombre: "Bea" })).id;
      const { id: liq } = await cargarLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: bea, desde: masDias(-3), hasta: masDias(-3), ajusteMonto: "100000", ajusteMotivo: "Premio del mes" });
      await aprobarLiquidacion(db, F, O, liq);
      const pagar = (cuentaId: string, medioPago: string, monto?: string) => pagarLiquidacion(db, ADM, O, liq, { cuentaId, medioPago, monto });
      const uno = await pagar(cc, "TRANSFERENCIA", "60000");
      assert.deepEqual([uno.falta, uno.reciboId], [$(40_000), null]);
      let l = await obtenerLiquidacion(db, ADM, O, liq);
      assert.deepEqual([l.estado, l.pagado, l.pagos.map(p => p.caja)], ["APROBADA", $(60_000), ["Recaudadora"]]);
      await assert.rejects(pagar(oficina, "EFECTIVO", "40001"), /supera lo que falta/);
      await assert.rejects(rechazarLiquidacion(db, F, O, liq, "Estaba mal cargada"), /ya tiene pagos/);
      // Anular el gasto de una parte devuelve la plata y lo que falta.
      await anularGasto(db, F, O, uno.gastoId!, "Transferencia rechazada");
      assert.equal((await obtenerLiquidacion(db, ADM, O, liq)).pagado, 0n);
      await pagar(cc, "TRANSFERENCIA", "60000");
      const dos = await Promise.allSettled([1, 2].map(() => pagar(oficina, "EFECTIVO")));
      assert.deepEqual(dos.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      l = await obtenerLiquidacion(db, ADM, O, liq);
      assert.deepEqual([l.estado, l.pagado, l.pagos.map(p => [p.caja, p.monto])], ["PAGADA", $(100_000), [["Recaudadora", $(60_000)], ["Oficina", $(40_000)]]]);
      const r = await obtenerRecibo(db, ADM, O, l.recibo!.id);
      assert.ok(r.tipo === "PAGO");
      assert.equal(r.contenido.medioPago, "Transferencia $ 60.000,00 + Efectivo $ 40.000,00");
      assert.equal((await caja("Oficina")).disponible, $(60_000));
    });

    await t.test("no se desactiva una caja con saldo o que recibe cobros", async () => {
      await assert.rejects(actualizarCuenta(db, F, O, oficina, { activa: false }), /tiene saldo/);
      await assert.rejects(actualizarCuenta(db, F, O, recepcion, { activa: false }), /no se desactiva/);
      const c = await caja("Recaudadora");
      await registrarAjuste(db, F, O, { cuentaId: cc, monto: `-${c.disponible / 100n},${String(c.disponible % 100n).padStart(2, "0")}`, motivo: "Se cierra la cuenta" });
      await assert.rejects(actualizarCuenta(db, F, O, cc, { activa: false }), /Transferencias CC/);
      await actualizarCuenta(db, F, O, cc, { nombre: "Cuenta CC" });
      const vacia = (await crearCuenta(db, F, O, { sedeId: centro, nombre: "Posnet viejo", tipo: "DIGITAL" })).id;
      await actualizarCuenta(db, F, O, vacia, { activa: false });
      await assert.rejects(registrarAjuste(db, F, O, { cuentaId: vacia, monto: "1", motivo: "Está inactiva" }), /inactiva/);
      assert.ok(!(await cajasParaElegir(db, ADM, O, centro)).cuentas.some(x => x.id === vacia));
    });

    await t.test("la base sostiene las reglas: solo inserción, pase completo y sin saldo negativo", async () => {
      const m = await db.movimientoCuenta.findFirstOrThrow({ where: { organizacionId: O } });
      await assert.rejects(db.movimientoCuenta.update({ where: { id: m.id }, data: { monto: "1" } }));
      await assert.rejects(db.movimientoCuenta.delete({ where: { id: m.id } }));
      const fecha = new Date(`${hoy}T00:00:00Z`), base = { organizacionId: O, sedeId: centro, fecha, registradoPorId: F };
      await assert.rejects(db.paseCuenta.create({ data: { ...base, origenId: aportes, destinoId: oficina, monto: "10", motivo: "Sin sus patas" } }), /salida y su entrada/);
      await assert.rejects(db.movimientoCuenta.create({ data: { ...base, cuentaId: recepcion, tipo: "AJUSTE", monto: "10", disponibleDesde: fecha, motivo: "En recepción" } }), /recepción/);
      await assert.rejects(db.cuentaSede.create({ data: { organizacionId: O, sedeId: centro, nombre: "Dos", tipo: "RECEPCION", orden: 9 } }));
    });
  } finally { await db.$disconnect(); }
});

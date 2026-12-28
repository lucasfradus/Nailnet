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
import { comisionesProfesional, guardarReglaComision } from "../src/comisiones.ts";
import { periodoSugerido } from "@nailnet/domain/sueldos";
import { aprobarLiquidacion, bandejaLiquidaciones, cargarLiquidacion, listarLiquidaciones, obtenerLiquidacion, pagarLiquidacion, propuestaLiquidacion, rechazarLiquidacion } from "../src/liquidaciones.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { anularVenta, registrarCobro, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13"; // martes: el día de los turnos (la venta se fecha hoy y la test la mueve)
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");
const $ = (pesos: number) => BigInt(pesos) * 100n;

test("liquidación de comisiones (L01 etapa 2, doc 33; aprobación, doc 42)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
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

    await t.test("cargar: queda pendiente, congela líneas y total; otra que se pise se rechaza; lo anterior a la primera no se arrastra", async () => {
      primera = (await cargarLiquidacion(db, ADM, O, sel(ana, 14, 7))).id;
      const l = await db.liquidacionComision.findUniqueOrThrow({ where: { id: primera }, include: { lineas: true } });
      assert.deepEqual([l.estado, l.total.toFixed(2), l.lineas.length, l.cargadaPorId], ["PENDIENTE", "6000.00", 2, ADM]);
      await assert.rejects(cargarLiquidacion(db, ADM, O, sel(ana, 7, 6)), /Se pisa con la liquidación/);
      await assert.rejects(cargarLiquidacion(db, ADM, O, sel(ana, 40, 31)), /No hay nada para liquidar/);
      const p = await propuestaLiquidacion(db, ADM, O, sel(ana, 6, 0));
      assert.deepEqual([p.ultima?.id, p.sugerido], [primera, periodoSugerido({ frecuencia: "SEMANAL", hoy, ultima: dia(7), arranque: null })]);
      assert.equal(p.sugerido?.desde, dia(6));
      assert.ok(!p.lineas.some(l => l.ventaId === v5), "lo anterior a la primera liquidación no se arrastra solo");
      assert.ok(await db.auditLog.findFirst({ where: { accion: "comision.liquidacion.cargar", entidadId: primera } }));
    });

    await t.test("dos cargas simultáneas del mismo período: pasa una sola", async () => {
      await vender(bea, 6);
      const r = await Promise.allSettled([cargarLiquidacion(db, ADM, O, sel(bea, 6, 6)), cargarLiquidacion(db, M, O, sel(bea, 6, 6))]);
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
      segunda = (await cargarLiquidacion(db, ADM, O, sel(ana, 6, 0))).id;
      assert.equal(await db.lineaLiquidacion.count({ where: { ventaItemId: await itemDe(v1), tipo: "AJUSTE", vigente: true } }), 1, "el ajuste se hace una sola vez");
    });

    await t.test("aprobar: solo el dueño (franquiciado de la sede o master); la administración carga pero no aprueba", async () => {
      await assert.rejects(pagarLiquidacion(db, F, O, primera, { medioPago: "TRANSFERENCIA" }), /Primero hay que aprobarla/);
      await assert.rejects(aprobarLiquidacion(db, ADM, O, primera), AccesoDenegado, "la administración de sede");
      await assert.rejects(aprobarLiquidacion(db, R, O, primera), AccesoDenegado);
      const bandeja = await bandejaLiquidaciones(db, F, O);
      assert.deepEqual([bandeja?.paraAprobar.map(x => x.id).includes(primera), bandeja?.sinPagar.length], [true, 0]);
      assert.deepEqual(await bandejaLiquidaciones(db, ADM, O), { paraAprobar: [], sinPagar: [] }, "la administración no aprueba: solo ve las que faltan pagar");
      assert.equal(await bandejaLiquidaciones(db, R, O), null, "recepción no tiene bandeja");
      const vista = await obtenerLiquidacion(db, F, O, primera);
      assert.deepEqual([vista.puede.aprobar, vista.puede.rechazar, vista.puede.pagar, vista.cargadaPor], [true, true, false, "admin"]);
      assert.deepEqual((await obtenerLiquidacion(db, ADM, O, primera)).puede, { aprobar: false, rechazar: false, pagar: false, verVentas: true });
      await aprobarLiquidacion(db, F, O, primera);
      await assert.rejects(aprobarLiquidacion(db, F, O, primera), /ya está aprobada/);
      const l = await db.liquidacionComision.findUniqueOrThrow({ where: { id: primera } });
      assert.deepEqual([l.estado, l.aprobadaPorId], ["APROBADA", F]);
      assert.deepEqual((await bandejaLiquidaciones(db, F, O))?.sinPagar.map(x => x.id).includes(primera), true);
      assert.deepEqual((await bandejaLiquidaciones(db, ADM, O))?.sinPagar.map(x => x.id), [primera]);
      assert.equal((await obtenerLiquidacion(db, ADM, O, primera)).puede.pagar, true);
      await aprobarLiquidacion(db, M, O, segunda);
    });

    await t.test("pagar: el dueño o la administración de la sede (doc 62); gasto «Comisiones» en la sede; en efectivo sale de la caja; no se paga dos veces", async () => {
      await assert.rejects(pagarLiquidacion(db, F, O, primera, { medioPago: "CHEQUE" }), /medio/);
      await assert.rejects(pagarLiquidacion(db, R, O, primera, { medioPago: "TRANSFERENCIA" }), AccesoDenegado);
      await pagarLiquidacion(db, ADM, O, primera, { medioPago: "TRANSFERENCIA" });
      // «Vas a cobrar» deja afuera lo ya pagado (v2); v1 se anuló; v3 y v7 están en una aprobada sin pagar; v5 nunca se liquidó.
      const c = await comisionesProfesional(db, ADM, O, { profesionalId: ana, desde: dia(21), hasta: hoy });
      assert.deepEqual([c.resumen.aCobrar.comision, c.resumen.pagado, c.resumen.porCobrar], [$(12000), { servicios: 1, comision: $(3000) }, { servicios: 3, comision: $(9000) }]);
      const liq = new Map(await Promise.all([v2, v3, v5].map(async v => [await itemDe(v), v] as const)));
      assert.deepEqual(c.servicios.filter(s => liq.has(s.id)).map(s => [liq.get(s.id), s.liquidacion]).sort(), [[v2, "PAGADA"], [v3, "APROBADA"], [v5, null]].sort());
      const l = await db.liquidacionComision.findUniqueOrThrow({ where: { id: primera }, include: { gasto: { include: { categoria: true } } } });
      assert.deepEqual([l.estado, l.medioPago, l.gasto?.monto.toFixed(2), l.gasto?.categoria.nombre, l.gasto?.sedeId], ["PAGADA", "TRANSFERENCIA", "6000.00", "Comisiones", centro]);
      assert.match(l.gasto!.descripcion, /^Comisiones de Ana Pérez · /);
      await assert.rejects(pagarLiquidacion(db, F, O, primera, { medioPago: "TRANSFERENCIA" }), /ya está pagada/);
      await assert.rejects(rechazarLiquidacion(db, F, O, primera, "Me equivoqué"), /pagada no se rechaza/);

      // En efectivo con la caja cerrada no se paga nada (la transacción entera se deshace).
      await assert.rejects(pagarLiquidacion(db, F, O, segunda, { medioPago: "EFECTIVO", desdeCaja: true }), /caja de la sede está cerrada/);
      assert.equal((await db.liquidacionComision.findUniqueOrThrow({ where: { id: segunda } })).estado, "APROBADA");
      await abrirCaja(db, ADM, O, { sedeId: centro, montoInicial: "50000" });
      const { gastoId } = await pagarLiquidacion(db, F, O, segunda, { medioPago: "EFECTIVO", desdeCaja: true });
      const mov = await db.movimientoCaja.findFirstOrThrow({ where: { gastoId: gastoId! } });
      assert.deepEqual([mov.tipo, mov.monto.toFixed(2)], ["EGRESO_GASTO", "-3000.00"]);
      assert.equal(await db.categoriaGasto.count({ where: { organizacionId: O, nombre: "Comisiones" } }), 1, "la categoría se crea una sola vez");
      const r = (await comisionesProfesional(db, ADM, O, { profesionalId: ana, desde: dia(21), hasta: hoy })).resumen;
      assert.deepEqual([r.pagado.comision, r.porCobrar.comision], [$(9000), $(3000)], "pagada la segunda, solo queda v5");
    });

    await t.test("rechazar una sin pagar (con motivo, solo el dueño): sus servicios vuelven a quedar libres", async () => {
      const deBea = (await listarLiquidaciones(db, ADM, O, { sedeId: centro, profesionalId: bea }))[0]!;
      await assert.rejects(rechazarLiquidacion(db, F, O, deBea.id, "x"), /motivo/);
      await assert.rejects(rechazarLiquidacion(db, ADM, O, deBea.id, "Faltaba un servicio"), AccesoDenegado);
      await rechazarLiquidacion(db, F, O, deBea.id, "Faltaba un servicio");
      await assert.rejects(aprobarLiquidacion(db, F, O, deBea.id), /está rechazada/);
      const l = await db.liquidacionComision.findUniqueOrThrow({ where: { id: deBea.id }, include: { lineas: true } });
      assert.deepEqual([l.estado, l.motivoRechazo, l.rechazadaPorId, l.aprobadaEn, l.lineas.every(x => !x.vigente)], ["RECHAZADA", "Faltaba un servicio", F, null, true]);
      assert.equal((await propuestaLiquidacion(db, ADM, O, sel(bea, 6, 6))).total, $(5000), "50 % de 10.000, otra vez disponible");
      // También se rechaza una aprobada sin pagar: conserva quién la aprobó.
      const otra = (await cargarLiquidacion(db, ADM, O, sel(bea, 6, 6))).id;
      await aprobarLiquidacion(db, M, O, otra);
      await rechazarLiquidacion(db, M, O, otra, "El porcentaje estaba mal");
      const r = await db.liquidacionComision.findUniqueOrThrow({ where: { id: otra } });
      assert.deepEqual([r.estado, r.aprobadaPorId, r.rechazadaPorId], ["RECHAZADA", M, M]);
      await cargarLiquidacion(db, ADM, O, sel(bea, 6, 6));
    });

    await t.test("lectura: la administración ve la sede; la profesional solo las suyas y sin abrir ventas", async () => {
      const deSede = await listarLiquidaciones(db, ADM, O, { sedeId: centro });
      assert.equal(deSede.length, 5, "dos de Ana y tres de Bea (dos rechazadas, una pendiente)");
      await assert.rejects(listarLiquidaciones(db, R, O, { sedeId: centro }), AccesoDenegado);
      const detalle = await obtenerLiquidacion(db, ADM, O, segunda);
      assert.deepEqual([detalle.comisiones, detalle.ajustes, detalle.total, detalle.puede.pagar, detalle.estado], [$(6000), -$(3000), $(3000), false, "PAGADA"]);
      assert.equal(detalle.lineas.at(-1)!.ventaAnulada, true);

      await db.profesional.update({ where: { id: ana }, data: { usuarioId: a.profesional.id } });
      const propias = await listarLiquidaciones(db, a.profesional.id, O);
      assert.deepEqual(propias.map(x => x.id).sort(), [primera, segunda].sort(), "las pagadas; ni pendientes ni rechazadas");
      const vista = await obtenerLiquidacion(db, a.profesional.id, O, primera);
      assert.ok(vista.lineas.every(x => x.ventaId === null) && vista.gastoId === null && !vista.puede.pagar && vista.cargadaPor === null);
      await assert.rejects(obtenerLiquidacion(db, a.profesional.id, O, deSede.find(x => x.profesional.id === bea)!.id), AccesoDenegado);
      await assert.rejects(listarLiquidaciones(db, a.profesional.id, O, { profesionalId: bea }), AccesoDenegado);
    });

    await t.test("la base protege lo liquidado: no cambia, no se borra y un servicio no se liquida dos veces", async () => {
      await assert.rejects(db.liquidacionComision.update({ where: { id: primera }, data: { total: "1.00" } }), /Lo liquidado no cambia/);
      await assert.rejects(db.liquidacionComision.delete({ where: { id: segunda } }), /no se borra/);
      await assert.rejects(db.liquidacionComision.update({ where: { id: primera }, data: { estado: "APROBADA" } }), /se aprueba o se rechaza/, "una pagada no vuelve atrás");
      const pendiente = (await listarLiquidaciones(db, ADM, O, { sedeId: centro, profesionalId: bea })).find(x => x.estado === "PENDIENTE")!;
      await assert.rejects(db.liquidacionComision.update({ where: { id: pendiente.id }, data: { estado: "PAGADA", pagadaEn: new Date(), pagadaPorId: M, medioPago: "EFECTIVO" } }), /se aprueba o se rechaza/, "no se paga sin aprobar");
      await assert.rejects(db.liquidacionComision.update({ where: { id: pendiente.id }, data: { estado: "APROBADA" } }), /LiquidacionComision_forma/, "aprobada sin quién");
      const linea = await db.lineaLiquidacion.findFirstOrThrow({ where: { liquidacionId: primera } });
      await assert.rejects(db.lineaLiquidacion.update({ where: { id: linea.id }, data: { monto: "1.00" } }), /solo cambia vigente/);
      await assert.rejects(db.lineaLiquidacion.create({ data: { organizacionId: O, liquidacionId: segunda, ventaItemId: linea.ventaItemId, tipo: "COMISION", base: "10000", porcentaje: "30", monto: "3000" } }), /Unique constraint/);
      await assert.rejects(db.lineaLiquidacion.create({ data: { organizacionId: O, liquidacionId: segunda, ventaItemId: await itemDe(v2), tipo: "AJUSTE", base: "10000", porcentaje: "30", monto: "3000" } }), /LineaLiquidacion_forma/, "un ajuste es negativo");
    });
  } finally {
    await db.$disconnect();
  }
});

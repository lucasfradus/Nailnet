// L01 etapa 2 · Liquidación de comisiones (doc 33). Definido con el usuario el 2026-12-05:
// - una liquidación por profesional y sede (cada sede paga lo que se hizo en ella), por fechas libres que no se
//   pisan con otra vigente de la misma profesional y sede;
// - al pagarla se elige el medio y se registra un gasto «Comisiones» de la sede (en efectivo, sale de la caja);
// - cierran, pagan y anulan quienes configuran comisiones (master, franquiciado, administración de sede) en sus
//   sedes; la profesional ve las suyas.
//
// Qué entra: cada servicio cobrado del período que va a comisión, una sola vez (índice único parcial). También
// los de períodos ya liquidados que entonces estaban pendientes de cobro y se cobraron después. Si se anula la
// venta de un servicio ya liquidado, la liquidación siguiente lo descuenta con un AJUSTE: lo cerrado no se
// reescribe (doc 02). Una liquidación sin pagar se puede anular: sus servicios vuelven a quedar libres.
import { AccesoDenegado, cubreSede, tienePermiso } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { importe } from "@nailnet/domain/catalogo";
import { armarLiquidacion, desdePorcentajeDecimal, diaSiguiente, periodosSeSuperponen, porcentajeDecimal, validarMotivoAnulacionLiquidacion, validarPeriodoLiquidacion, type CandidatoLiquidacion, type ComisionAnulada } from "@nailnet/domain/comisiones";
import { MEDIOS_PAGO_GASTO, type MedioPagoGasto } from "@nailnet/domain/gastos";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds, mapaSedes } from "./access.ts";
import { centavos } from "./caja.ts";
import { registrarGastoEn } from "./gastos.ts";
import { conReintento } from "./reservas.ts";

type Cliente = Database | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);
const fechaCorta = (f: string) => f.split("-").reverse().join("/");
const nombreCompleto = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");
const clientaCorta = (c: { nombre: string; apellido: string | null } | null | undefined, provisional: string | null | undefined) =>
  c ? `${c.nombre}${c.apellido ? ` ${c.apellido[0]}.` : ""}` : provisional ?? "Clienta sin ficha";
/** La categoría de gastos con la que se registra el pago (de la organización; se crea la primera vez). */
export const CATEGORIA_COMISIONES = "Comisiones";

export type SeleccionLiquidacion = { sedeId: string; profesionalId: string; desde: string; hasta: string };

// ─── Alcance ──────────────────────────────────────────────────────────────────

/** La administración de la sede (comision:configurar que la cubre). */
async function exigirAdministracion(db: Cliente, actorId: string, organizacionId: string, sedeId: string) {
  const [actor, franquiciadoDe] = await Promise.all([asignacionesActor(db, actorId, organizacionId), mapaSedes(db, organizacionId)]);
  if (!actor.some(a => tienePermiso(a, "comision:configurar") && cubreSede(a, sedeId, franquiciadoDe))) throw new AccesoDenegado();
}

/** ¿El actor administra la sede? (sin lanzar) */
async function administra(db: Cliente, actorId: string, organizacionId: string, sedeId: string) {
  return exigirAdministracion(db, actorId, organizacionId, sedeId).then(() => true, e => { if (e instanceof AccesoDenegado) return false; throw e; });
}

/** La ficha de profesional vinculada al actor, si tiene comision:propia. */
async function profesionalPropia(db: Cliente, actorId: string, organizacionId: string) {
  const actor = await asignacionesActor(db, actorId, organizacionId);
  if (!actor.some(a => tienePermiso(a, "comision:propia"))) return null;
  return db.profesional.findFirst({ where: { organizacionId, usuarioId: actorId }, select: { id: true } });
}

async function hoyEnSede(db: Cliente, sedeId: string) {
  const s = await db.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  return aLocal(new Date(), s.timezone).fecha;
}

// ─── Cálculo ──────────────────────────────────────────────────────────────────

/**
 * Lo que entraría hoy en la liquidación de la profesional en la sede para el período: los servicios sin liquidar
 * del período y los arrastrados de períodos ya liquidados, más los ajustes de las anuladas. Devuelve también las
 * liquidaciones vigentes (para la superposición y el período sugerido).
 */
async function calcular(db: Cliente, organizacionId: string, sel: SeleccionLiquidacion) {
  const previas = (await db.liquidacionComision.findMany({
    where: { organizacionId, sedeId: sel.sedeId, profesionalId: sel.profesionalId, estado: { not: "ANULADA" } },
    orderBy: { hasta: "desc" }, select: { id: true, desde: true, hasta: true },
  })).map(l => ({ id: l.id, desde: fechaTexto(l.desde), hasta: fechaTexto(l.hasta) }));
  // Solo se arrastra lo de períodos ya liquidados: lo anterior a la primera liquidación no entra solo.
  const inicio = [sel.desde, ...previas.map(p => p.desde)].sort()[0]!;
  const items = await db.ventaItem.findMany({
    where: {
      organizacionId, tipo: "SERVICIO", profesionalId: sel.profesionalId,
      venta: { sedeId: sel.sedeId, estado: { in: ["PENDIENTE", "COMPLETADA"] }, fecha: { gte: fechaDb(inicio), lte: fechaDb(sel.hasta) } },
      lineasLiquidacion: { none: { vigente: true, tipo: "COMISION" } },
    },
    orderBy: [{ venta: { fecha: "asc" } }, { venta: { createdAt: "asc" } }, { posicion: "asc" }],
    select: { id: true, precioEfectivo: true, comisionPct: true, bonificado: true, venta: { select: { fecha: true, estado: true } } },
  });
  const cubierto = (f: string) => f >= sel.desde || previas.some(p => p.desde <= f && f <= p.hasta);
  const candidatos: CandidatoLiquidacion[] = items.filter(i => cubierto(fechaTexto(i.venta.fecha))).map(i => ({
    ventaItemId: i.id, estadoVenta: i.venta.estado as "PENDIENTE" | "COMPLETADA", bonificado: i.bonificado,
    base: i.precioEfectivo === null ? null : centavos(i.precioEfectivo),
    porcentaje: i.comisionPct === null ? null : desdePorcentajeDecimal(i.comisionPct.toFixed(2)),
  }));
  const anuladas: ComisionAnulada[] = (await db.lineaLiquidacion.findMany({
    where: {
      organizacionId, vigente: true, tipo: "COMISION",
      liquidacion: { sedeId: sel.sedeId, profesionalId: sel.profesionalId, estado: { not: "ANULADA" } },
      ventaItem: { venta: { estado: "ANULADA" }, lineasLiquidacion: { none: { vigente: true, tipo: "AJUSTE" } } },
    },
    orderBy: { createdAt: "asc" },
    select: { ventaItemId: true, base: true, porcentaje: true, monto: true },
  })).map(l => ({ ventaItemId: l.ventaItemId, base: centavos(l.base), porcentaje: desdePorcentajeDecimal(l.porcentaje.toFixed(2)), monto: centavos(l.monto) }));
  return { propuesta: armarLiquidacion(candidatos, anuladas), previas };
}

/** Fecha, servicio y clienta de cada servicio (para mostrar las líneas). */
async function detalleServicios(db: Cliente, ids: string[]) {
  const items = await db.ventaItem.findMany({
    where: { id: { in: ids } },
    select: {
      id: true, servicio: { select: { nombre: true } }, descripcion: true,
      venta: { select: { id: true, fecha: true, estado: true, reserva: { select: { clienteProvisional: true, cliente: { select: { nombre: true, apellido: true } } } } } },
    },
  });
  return new Map(items.map(i => [i.id, {
    fecha: fechaTexto(i.venta.fecha), ventaId: i.venta.id, ventaAnulada: i.venta.estado === "ANULADA",
    servicio: i.servicio?.nombre ?? i.descripcion, clienta: clientaCorta(i.venta.reserva?.cliente, i.venta.reserva?.clienteProvisional),
  }]));
}

function periodo(sel: SeleccionLiquidacion, hoy: string) {
  exigirIds(sel.sedeId, sel.profesionalId);
  const p = validarPeriodoLiquidacion(sel.desde, sel.hasta, hoy);
  if ("error" in p) throw new DatosInvalidos(p.error);
  return { ...sel, ...p };
}

async function profesionalDe(db: Cliente, organizacionId: string, profesionalId: string) {
  const p = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, select: { id: true, nombre: true, apellido: true } });
  if (!p) throw new AccesoDenegado();
  return p;
}

// ─── Propuesta y cierre ───────────────────────────────────────────────────────

/**
 * Vista previa de la liquidación (no guarda nada): líneas, totales, lo que queda pendiente y si se pisa con otra.
 * `sugerido` es el período que sigue a la última liquidación (desde el día siguiente hasta hoy).
 */
export async function propuestaLiquidacion(db: Database, actorId: string, organizacionId: string, seleccion: SeleccionLiquidacion) {
  exigirIds(seleccion.sedeId, seleccion.profesionalId);
  await exigirAdministracion(db, actorId, organizacionId, seleccion.sedeId);
  const hoy = await hoyEnSede(db, seleccion.sedeId);
  const sel = periodo(seleccion, hoy);
  const profesional = await profesionalDe(db, organizacionId, sel.profesionalId);
  const { propuesta, previas } = await calcular(db, organizacionId, sel);
  const detalle = await detalleServicios(db, propuesta.lineas.map(l => l.ventaItemId));
  const superpuesta = previas.find(p => periodosSeSuperponen(p, sel)) ?? null;
  return {
    profesional: { id: profesional.id, nombre: nombreCompleto(profesional) }, desde: sel.desde, hasta: sel.hasta, hoy,
    lineas: propuesta.lineas.map(l => ({ ...l, ...detalle.get(l.ventaItemId)! })),
    comisiones: propuesta.comisiones, ajustes: propuesta.ajustes, pendientes: propuesta.pendientes, total: propuesta.total,
    superpuesta, sugerido: previas[0] && previas[0].hasta < hoy ? { desde: diaSiguiente(previas[0].hasta), hasta: hoy } : null,
    ultima: previas[0] ?? null,
  };
}

/**
 * Cierra la liquidación: congela sus líneas y su total. Un lock por profesional y sede serializa dos cierres
 * simultáneos (el segundo ve la superposición); el índice único parcial impide liquidar un servicio dos veces.
 */
export async function cerrarLiquidacion(db: Database, actorId: string, organizacionId: string, seleccion: SeleccionLiquidacion) {
  exigirIds(seleccion.sedeId, seleccion.profesionalId);
  return conReintento(() => db.$transaction(async tx => {
    await exigirAdministracion(tx, actorId, organizacionId, seleccion.sedeId);
    const sel = periodo(seleccion, await hoyEnSede(tx, seleccion.sedeId));
    const profesional = await profesionalDe(tx, organizacionId, sel.profesionalId);
    await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`liquidacion:${sel.profesionalId}:${sel.sedeId}`}, 0))) AS l`;
    const { propuesta, previas } = await calcular(tx, organizacionId, sel);
    const pisada = previas.find(p => periodosSeSuperponen(p, sel));
    if (pisada) throw new DatosInvalidos(`Se pisa con la liquidación del ${fechaCorta(pisada.desde)} al ${fechaCorta(pisada.hasta)}: elegí fechas desde el ${fechaCorta(diaSiguiente(previas[0]!.hasta))}`);
    if (!propuesta.lineas.length) throw new DatosInvalidos("No hay servicios cobrados para liquidar en ese período");
    if (propuesta.total < 0n) throw new DatosInvalidos("Los ajustes por ventas anuladas superan lo generado en el período: liquidá un período más largo");
    const liq = await tx.liquidacionComision.create({
      data: { organizacionId, sedeId: sel.sedeId, profesionalId: sel.profesionalId, desde: fechaDb(sel.desde), hasta: fechaDb(sel.hasta), total: importe(propuesta.total), cerradaPorId: actorId },
      select: { id: true },
    });
    await tx.lineaLiquidacion.createMany({ data: propuesta.lineas.map(l => ({
      organizacionId, liquidacionId: liq.id, ventaItemId: l.ventaItemId, tipo: l.tipo, base: importe(l.base), porcentaje: porcentajeDecimal(l.porcentaje), monto: importe(l.monto),
    })) });
    await auditar(tx, organizacionId, actorId, "comision.liquidacion.cerrar", "LiquidacionComision", liq.id, {
      profesional: nombreCompleto(profesional), sedeId: sel.sedeId, desde: sel.desde, hasta: sel.hasta, total: importe(propuesta.total), servicios: propuesta.comisiones.servicios, ajustes: propuesta.ajustes.servicios,
    });
    return { id: liq.id, total: importe(propuesta.total) };
  }));
}

// ─── Pago y anulación ─────────────────────────────────────────────────────────

async function bloquear(tx: Tx, organizacionId: string, id: string) {
  exigirIds(id);
  const [fila] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM "LiquidacionComision" WHERE id = ${id}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  if (!fila) throw new AccesoDenegado();
  return tx.liquidacionComision.findUniqueOrThrow({ where: { id }, include: { profesional: { select: { nombre: true, apellido: true } } } });
}

/** La categoría «Comisiones» de la organización: se crea la primera vez. Si alguien la desactivó, se avisa. */
async function categoriaComisiones(tx: Tx, organizacionId: string) {
  const existente = await tx.categoriaGasto.findFirst({ where: { organizacionId, sedeId: null, nombre: CATEGORIA_COMISIONES }, select: { id: true, activo: true } });
  if (existente && !existente.activo) throw new DatosInvalidos(`La categoría de gastos «${CATEGORIA_COMISIONES}» está inactiva: activala en Gastos › Categorías`);
  return existente?.id ?? (await tx.categoriaGasto.create({ data: { organizacionId, sedeId: null, nombre: CATEGORIA_COMISIONES }, select: { id: true } })).id;
}

/**
 * Marca pagada una liquidación cerrada y registra su gasto «Comisiones» en la sede, con el medio elegido. En
 * efectivo sale de la caja abierta (`desdeCaja` como en Gastos: true la exige, false no la toca). Con total 0
 * no hay gasto.
 */
export async function pagarLiquidacion(db: Database, actorId: string, organizacionId: string, liquidacionId: string, pago: { medioPago: string; desdeCaja?: boolean }) {
  if (!(MEDIOS_PAGO_GASTO as readonly string[]).includes(pago.medioPago)) throw new DatosInvalidos("Elegí con qué medio se pagó");
  return conReintento(() => db.$transaction(async tx => {
    const l = await bloquear(tx, organizacionId, liquidacionId);
    await exigirAdministracion(tx, actorId, organizacionId, l.sedeId);
    if (l.estado !== "CERRADA") throw new DatosInvalidos(l.estado === "PAGADA" ? "La liquidación ya está pagada" : "La liquidación está anulada");
    let gastoId: string | null = null;
    if (!l.total.isZero()) {
      const gasto = await registrarGastoEn(tx, actorId, organizacionId, {
        sedeId: l.sedeId, categoriaId: await categoriaComisiones(tx, organizacionId), fecha: await hoyEnSede(tx, l.sedeId), monto: l.total.toFixed(2), medioPago: pago.medioPago,
        descripcion: `Comisiones de ${nombreCompleto(l.profesional)} · ${fechaCorta(fechaTexto(l.desde))} al ${fechaCorta(fechaTexto(l.hasta))}`,
        comprobante: `Liquidación ${l.id.slice(0, 8)}`, desdeCaja: pago.desdeCaja,
      });
      gastoId = gasto.id;
    }
    await tx.liquidacionComision.update({ where: { id: l.id }, data: { estado: "PAGADA", pagadaEn: new Date(), pagadaPorId: actorId, medioPago: pago.medioPago as MedioPagoGasto, gastoId } });
    await auditar(tx, organizacionId, actorId, "comision.liquidacion.pagar", "LiquidacionComision", l.id, { medioPago: pago.medioPago, gastoId, total: l.total.toFixed(2) });
    return { gastoId };
  }));
}

/** Anula una liquidación sin pagar: sus servicios vuelven a quedar libres para liquidarse de nuevo. */
export async function anularLiquidacion(db: Database, actorId: string, organizacionId: string, liquidacionId: string, motivo: string) {
  const m = validarMotivoAnulacionLiquidacion(motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  return db.$transaction(async tx => {
    const l = await bloquear(tx, organizacionId, liquidacionId);
    await exigirAdministracion(tx, actorId, organizacionId, l.sedeId);
    if (l.estado !== "CERRADA") throw new DatosInvalidos(l.estado === "PAGADA" ? "Una liquidación pagada no se anula: anulá su gasto y registrá la corrección en la próxima" : "La liquidación ya está anulada");
    await tx.liquidacionComision.update({ where: { id: l.id }, data: { estado: "ANULADA", anuladaEn: new Date(), anuladaPorId: actorId, motivoAnulacion: m.motivo } });
    await tx.lineaLiquidacion.updateMany({ where: { liquidacionId: l.id, vigente: true }, data: { vigente: false } });
    await auditar(tx, organizacionId, actorId, "comision.liquidacion.anular", "LiquidacionComision", l.id, { motivo: m.motivo });
  });
}

// ─── Lectura ──────────────────────────────────────────────────────────────────

const resumenLiquidacion = (l: { id: string; sedeId: string; desde: Date; hasta: Date; estado: string; total: Prisma.Decimal; createdAt: Date; pagadaEn: Date | null; medioPago: string | null; sede: { nombre: string }; profesional: { id: string; nombre: string; apellido: string | null } }) => ({
  id: l.id, sedeId: l.sedeId, sede: l.sede.nombre, profesional: { id: l.profesional.id, nombre: nombreCompleto(l.profesional) },
  desde: fechaTexto(l.desde), hasta: fechaTexto(l.hasta), estado: l.estado as "CERRADA" | "PAGADA" | "ANULADA", total: centavos(l.total),
  cerradaEn: l.createdAt, pagadaEn: l.pagadaEn, medioPago: l.medioPago,
});
const selResumen = { id: true, sedeId: true, desde: true, hasta: true, estado: true, total: true, createdAt: true, pagadaEn: true, medioPago: true, sede: { select: { nombre: true } }, profesional: { select: { id: true, nombre: true, apellido: true } } } satisfies Prisma.LiquidacionComisionSelect;

/**
 * Liquidaciones, de la más reciente a la más vieja. La administración: las de una sede (y, si indica, de una
 * profesional). La profesional (sin `sedeId`): las suyas, de todas las sedes, sin las anuladas.
 */
export async function listarLiquidaciones(db: Database, actorId: string, organizacionId: string, filtro: { sedeId?: string | null; profesionalId?: string | null } = {}) {
  exigirIds(filtro.sedeId ?? null, filtro.profesionalId ?? null);
  let where: Prisma.LiquidacionComisionWhereInput;
  if (filtro.sedeId) {
    await exigirAdministracion(db, actorId, organizacionId, filtro.sedeId);
    where = { organizacionId, sedeId: filtro.sedeId, ...filtro.profesionalId ? { profesionalId: filtro.profesionalId } : {} };
  } else {
    const propia = await profesionalPropia(db, actorId, organizacionId);
    if (!propia || (filtro.profesionalId && filtro.profesionalId !== propia.id)) throw new AccesoDenegado();
    where = { organizacionId, profesionalId: propia.id, estado: { not: "ANULADA" } };
  }
  const filas = await db.liquidacionComision.findMany({ where, orderBy: [{ hasta: "desc" }, { createdAt: "desc" }], take: 100, select: selResumen });
  return filas.map(resumenLiquidacion);
}

/** Una liquidación con sus líneas. La ve la administración de su sede o la propia profesional (sin abrir ventas). */
export async function obtenerLiquidacion(db: Database, actorId: string, organizacionId: string, liquidacionId: string) {
  exigirIds(liquidacionId);
  const l = await db.liquidacionComision.findFirst({
    where: { id: liquidacionId, organizacionId },
    // Las líneas que tuvo: las vigentes, o todas si la liquidación se anuló (para ver qué se había cerrado).
    select: { ...selResumen, motivoAnulacion: true, anuladaEn: true, gastoId: true, lineas: { orderBy: { createdAt: "asc" }, select: { ventaItemId: true, tipo: true, base: true, porcentaje: true, monto: true } } },
  });
  if (!l) throw new AccesoDenegado();
  const admin = await administra(db, actorId, organizacionId, l.sedeId);
  if (!admin) {
    const propia = await profesionalPropia(db, actorId, organizacionId);
    if (!propia || propia.id !== l.profesional.id || l.estado === "ANULADA") throw new AccesoDenegado();
  }
  const detalle = await detalleServicios(db, l.lineas.map(x => x.ventaItemId));
  const lineas = l.lineas.map(x => {
    const d = detalle.get(x.ventaItemId)!;
    return {
      tipo: x.tipo, base: centavos(x.base), porcentaje: desdePorcentajeDecimal(x.porcentaje.toFixed(2)), monto: centavos(x.monto),
      fecha: d.fecha, servicio: d.servicio, clienta: d.clienta, ventaAnulada: d.ventaAnulada,
      // El detalle de la venta es de la administración; la profesional no lo abre.
      ventaId: admin ? d.ventaId : null,
    };
  }).sort((a, b) => a.tipo === b.tipo ? a.fecha.localeCompare(b.fecha) : a.tipo === "COMISION" ? -1 : 1);
  return {
    ...resumenLiquidacion(l), motivoAnulacion: l.motivoAnulacion, anuladaEn: l.anuladaEn, gastoId: admin ? l.gastoId : null, lineas,
    comisiones: lineas.filter(x => x.tipo === "COMISION").reduce((s, x) => s + x.monto, 0n),
    ajustes: lineas.filter(x => x.tipo === "AJUSTE").reduce((s, x) => s + x.monto, 0n),
    puede: { pagar: admin && l.estado === "CERRADA", anular: admin && l.estado === "CERRADA", verVentas: admin },
  };
}

// Reportes financieros de la sede (doc 70, D46): estado de resultados, cashflow, posición de cajas, detalle de ingresos y
// de egresos, y gastos previstos. Solo el dueño (`reporte:financiero`: franquiciado en sus sedes y master).
// Todo es lectura salvo los previstos. Dinero en centavos (bigint); nunca Number.
import { AccesoDenegado, cubreSede, tienePermiso } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { importe } from "@nailnet/domain/catalogo";
import type { TipoCuenta } from "@nailnet/domain/cuentas";
import { RUBROS, RUBRO_ETIQUETA, SIN_RUBRO, estadoDeResultados, flujoPorDia, validarPrevisto, type AltaPrevisto, type ConceptoFlujo, type MovimientoFlujo, type Rubro } from "@nailnet/domain/finanzas";
import { sumarDias, validarPeriodo, type MedioPagoGasto } from "@nailnet/domain/gastos";
import { resumenPack, totalSesiones } from "@nailnet/domain/packs";
import type { MedioCobro } from "@nailnet/domain/ventas";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds, mapaSedes } from "./access.ts";
import { centavos } from "./caja.ts";
import { registrarGastoEn } from "./gastos.ts";
import { CATEGORIA_COMISIONES } from "./liquidaciones.ts";
import { ventas } from "./reportes.ts";
import { conReintento } from "./reservas.ts";

type Cliente = Database | Prisma.TransactionClient;
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);
const suma = (l: readonly bigint[]) => l.reduce((s, x) => s + x, 0n);
const nombreDe = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");
const MAX_FILAS = 5000;
const DEMASIADAS = "Demasiados movimientos en el período: acotalo";

async function exigirFinanzas(db: Cliente, actorId: string, organizacionId: string, sedeId: string) {
  exigirIds(sedeId);
  const actor = await asignacionesActor(db, actorId, organizacionId), franquiciadoDe = await mapaSedes(db, organizacionId);
  if (!actor.some(a => tienePermiso(a, "reporte:financiero") && cubreSede(a, sedeId, franquiciadoDe))) throw new AccesoDenegado();
  const sede = await db.sede.findFirst({ where: { id: sedeId, organizacionId }, select: { id: true, nombre: true, timezone: true } });
  if (!sede) throw new AccesoDenegado();
  return sede;
}
type Sede = Awaited<ReturnType<typeof exigirFinanzas>>;
type Periodo = { sedeId: string; desde: string; hasta: string };
function exigirPeriodo(p: Periodo) {
  const error = validarPeriodo(p.desde, p.hasta);
  if (error) throw new DatosInvalidos(error);
}
const instantes = (sede: Sede, desde: string, hasta: string) => ({ gte: aUtc(desde, 0, sede.timezone), lt: aUtc(sumarDias(hasta, 1), 0, sede.timezone) });
const dias = (desde: string, hasta: string) => ({ gte: fechaDb(desde), lte: fechaDb(hasta) });

/** El rubro de una categoría. La de sueldos la crea el sistema: sin asignar, es de personal. */
export const rubroDe = (c: { rubro: Rubro | null; nombre: string; sedeId: string | null }): Rubro | null =>
  c.rubro ?? (c.sedeId === null && c.nombre === CATEGORIA_COMISIONES ? "PERSONAL" : null);
const etiquetaRubro = (r: Rubro | null) => r ? RUBRO_ETIQUETA[r] : SIN_RUBRO;
const selCategoria = { select: { id: true, nombre: true, rubro: true, sedeId: true } } as const;

// ─── Estado de resultados ─────────────────────────────────────────────────────

/**
 * Lo vendido (por fecha de venta) menos lo gastado (por fecha del gasto) y lo que cobran los medios de pago. Aportes,
 * pases y ajustes de saldo no son ni ingreso ni gasto: se informan aparte. Las compras de stock no generan un gasto
 * (doc 26), así que tampoco restan: se muestran para que el dueño sepa si le falta cargarlas.
 */
export async function estadoResultados(db: Database, actorId: string, organizacionId: string, p: Periodo, ahora = new Date()) {
  const sede = await exigirFinanzas(db, actorId, organizacionId, p.sedeId);
  exigirPeriodo(p);
  const base = { organizacionId, sedeId: sede.id }, fecha = dias(p.desde, p.hasta);
  const [v, gastos, cuentas, senas, compras, sueldos, packs] = await Promise.all([
    ventas(db, base, p.desde, p.hasta, null),
    db.gasto.groupBy({ by: ["categoriaId"], where: { ...base, fecha }, _sum: { monto: true } }),
    db.movimientoCuenta.findMany({ where: { ...base, fecha, tipo: { in: ["COMISION", "CASHBACK", "APORTE", "REVERSO"] } }, select: { tipo: true, monto: true, revierte: { select: { tipo: true } } } }),
    senasPerdidas(db, base, instantes(sede, p.desde, p.hasta)),
    db.compra.aggregate({ where: { ...base, fecha }, _sum: { total: true }, _count: true }),
    sueldosPorPagar(db, base),
    packsPendientes(db, base, sede.timezone, ahora),
  ]);
  const categorias = new Map((await db.categoriaGasto.findMany({ where: { id: { in: gastos.map(g => g.categoriaId) } }, select: selCategoria.select })).map(c => [c.id, c]));
  const de = (tipo: string) => suma(cuentas.filter(m => (m.revierte?.tipo ?? m.tipo) === tipo).map(m => centavos(m.monto)));
  const detalle = gastos.map(g => { const c = categorias.get(g.categoriaId)!; return { rubro: rubroDe(c), categoria: c.nombre, monto: g._sum.monto ? centavos(g._sum.monto) : 0n }; })
    .filter(g => g.monto !== 0n).sort((a, b) => a.monto === b.monto ? a.categoria.localeCompare(b.categoria, "es") : a.monto > b.monto ? -1 : 1);
  const rubros = [...RUBROS, null].map(r => ({ rubro: r, nombre: etiquetaRubro(r), monto: suma(detalle.filter(d => d.rubro === r).map(d => d.monto)), categorias: detalle.filter(d => d.rubro === r) }));
  const estado = estadoDeResultados([
    { nombre: "Servicios", monto: v.servicios }, { nombre: "Productos", monto: v.productos ?? 0n }, { nombre: "Packs vendidos", monto: v.packs ?? 0n }, { nombre: "Gift cards vendidas", monto: v.giftCards ?? 0n },
    { nombre: "Señas de clientas que faltaron", monto: senas }, { nombre: "Cashback de las cuentas", monto: de("CASHBACK") },
  ].filter((r, i) => i === 0 || r.monto !== 0n), [
    { nombre: "Comisiones de medios de pago", monto: -de("COMISION") }, ...rubros.filter(r => r.monto !== 0n).map(r => ({ nombre: r.nombre, monto: r.monto })),
  ]);
  return {
    sede: { nombre: sede.nombre }, desde: p.desde, hasta: p.hasta, ...estado, rubros: rubros.filter(r => r.categorias.length),
    sinRubro: rubros.at(-1)!.categorias.map(c => c.categoria),
    aparte: { aportes: de("APORTE"), compras: { cantidad: compras._count, total: compras._sum.total ? centavos(compras._sum.total) : 0n }, sueldosPorPagar: suma(sueldos.map(s => s.monto)), ventasConSaldo: v.pendientes, packs },
  };
}
export type EstadoResultados = Awaited<ReturnType<typeof estadoResultados>>;

/**
 * [SUPUESTO, doc 70] La seña de quien faltó queda para el local: es un ingreso del día del turno. El pago está en la
 * reserva original aunque se haya reprogramado. Lo aplicado a una venta ya es parte de su total y lo que quedó a favor
 * de la clienta todavía no es del local: ninguno de los dos suma acá.
 */
async function senasPerdidas(db: Database, base: { organizacionId: string; sedeId: string }, cuando: { gte: Date; lt: Date }) {
  const ausentes = await db.reserva.findMany({ where: { ...base, estado: "AUSENTE", items: { some: { posicion: 0, inicio: cuando } } }, select: { id: true, reemplazaId: true } });
  if (!ausentes.length) return 0n;
  const ids = new Set(ausentes.map(r => r.id));
  let previas = ausentes.flatMap(r => r.reemplazaId ? [r.reemplazaId] : []);
  for (let i = 0; previas.length && i < 20; i++) {
    previas.forEach(id => ids.add(id));
    previas = (await db.reserva.findMany({ where: { id: { in: previas }, organizacionId: base.organizacionId }, select: { reemplazaId: true } })).flatMap(r => r.reemplazaId ? [r.reemplazaId] : []);
  }
  const pagos = await db.pago.findMany({ where: { ...base, reservaId: { in: [...ids] }, estado: "APROBADO", saldoAFavor: { is: null }, ventas: { none: { estado: { not: "ANULADA" } } } }, select: { monto: true } });
  return suma(pagos.map(p => centavos(p.monto)));
}

/** Liquidaciones aprobadas con lo que falta pagar de cada una. Un pago con su gasto anulado no cuenta. */
async function sueldosPorPagar(db: Database, base: { organizacionId: string; sedeId: string }) {
  const l = await db.liquidacionComision.findMany({
    where: { ...base, estado: "APROBADA" }, orderBy: [{ hasta: "asc" }, { createdAt: "asc" }],
    select: { id: true, total: true, profesional: { select: { nombre: true, apellido: true } }, pagos: { where: { gasto: { reverso: null } }, select: { monto: true } } },
  });
  return l.map(x => ({ id: x.id, nombre: nombreDe(x.profesional), monto: centavos(x.total) - suma(x.pagos.map(p => centavos(p.monto))) })).filter(x => x.monto > 0n);
}

/** Sesiones de packs cobrados que todavía se deben, hoy, y la parte del precio que les toca. */
async function packsPendientes(db: Database, base: { organizacionId: string; sedeId: string }, timezone: string, ahora: Date) {
  const packs = await db.packCliente.findMany({
    where: { ...base, anuladoEn: null, venta: { estado: { not: "ANULADA" } } },
    select: { sesionesPagas: true, sesionesBonificadas: true, vigenciaDias: true, sesiones: { select: { numero: true, estado: true, inicio: true } }, venta: { select: { items: { where: { tipo: "PACK" }, select: { subtotal: true } } } } },
  });
  const hoy = aLocal(ahora, timezone).fecha;
  let cantidad = 0, sesiones = 0, valor = 0n;
  for (const p of packs) {
    const r = resumenPack({ ...p, pagado: true, anulado: false }, p.sesiones.map(s => ({ numero: s.numero, estado: s.estado, dia: aLocal(s.inicio, timezone).fecha })), hoy);
    const faltan = r.disponibles + r.reservadas;
    if (!faltan) continue;
    cantidad++; sesiones += faltan;
    valor += suma(p.venta!.items.map(i => centavos(i.subtotal))) * BigInt(faltan) / BigInt(totalSesiones(p));
  }
  return { cantidad, sesiones, valor };
}

// ─── Cajas: saldos a una fecha ────────────────────────────────────────────────

/**
 * El efectivo de recepción en un instante: lo contado en el último cierre o, con la caja abierta, lo inicial más lo que
 * se movió. Se cargan las cajas que tocan el período y la anterior; la función devuelta no vuelve a consultar.
 */
async function efectivoRecepcion(db: Database, base: { organizacionId: string; sedeId: string }, desde: Date, hasta: Date) {
  const select = { id: true, montoInicial: true, contado: true, abiertaEn: true, cerradaEn: true, movimientos: { orderBy: { orden: "asc" }, select: { monto: true, createdAt: true, tipo: true, paseId: true, revierte: { select: { tipo: true, paseId: true } } } } } as const;
  const [anterior, cajas] = await Promise.all([
    db.caja.findFirst({ where: { ...base, abiertaEn: { lt: desde } }, orderBy: { abiertaEn: "desc" }, select }),
    db.caja.findMany({ where: { ...base, abiertaEn: { gte: desde, lt: hasta } }, orderBy: { abiertaEn: "asc" }, select }),
  ]);
  const todas = [...anterior ? [anterior] : [], ...cajas];
  return {
    movimientos: todas.flatMap(c => c.movimientos),
    saldo: (fin: Date) => {
      const c = todas.filter(x => x.abiertaEn < fin).at(-1);
      if (!c) return 0n;
      if (c.cerradaEn && c.cerradaEn < fin) return centavos(c.contado!);
      return centavos(c.montoInicial) + suma(c.movimientos.filter(m => m.createdAt < fin).map(m => centavos(m.monto)));
    },
  };
}

/** Saldo disponible y a acreditar de cada caja al terminar un día (hoy: en este momento). */
export async function posicionCajas(db: Database, actorId: string, organizacionId: string, p: { sedeId: string; fecha: string }, ahora = new Date()) {
  const sede = await exigirFinanzas(db, actorId, organizacionId, p.sedeId);
  const error = validarPeriodo(p.fecha, p.fecha), hoy = aLocal(ahora, sede.timezone).fecha;
  if (error) throw new DatosInvalidos("Fecha inválida");
  if (p.fecha > hoy) throw new DatosInvalidos("La posición es de hoy o de un día anterior: lo que viene está en el cashflow");
  const base = { organizacionId, sedeId: sede.id }, corte = fechaDb(p.fecha), fin = aUtc(sumarDias(p.fecha, 1), 0, sede.timezone);
  const sumar = (disponibleDesde: Prisma.DateTimeFilter) => db.movimientoCuenta.groupBy({ by: ["cuentaId"], where: { ...base, fecha: { lte: corte }, disponibleDesde }, _sum: { monto: true }, _min: { disponibleDesde: true } });
  const [cuentas, listas, futuras, recepcion] = await Promise.all([
    db.cuentaSede.findMany({ where: base, orderBy: [{ orden: "asc" }, { createdAt: "asc" }], select: { id: true, nombre: true, tipo: true, activa: true } }),
    sumar({ lte: corte }), sumar({ gt: corte }), efectivoRecepcion(db, base, fin, fin),
  ]);
  const de = (l: typeof listas, id: string) => { const m = l.find(x => x.cuentaId === id)?._sum.monto; return m ? centavos(m) : 0n; };
  const cajas = cuentas.map(c => {
    const proxima = futuras.find(x => x.cuentaId === c.id)?._min.disponibleDesde;
    const disponible = c.tipo === "RECEPCION" ? recepcion.saldo(fin) : de(listas, c.id), aAcreditar = de(futuras, c.id);
    return { ...c, tipo: c.tipo as TipoCuenta, disponible, aAcreditar, total: disponible + aAcreditar, proxima: proxima && aAcreditar !== 0n ? fechaTexto(proxima) : null };
  }).filter(c => c.activa || c.total !== 0n);
  return { sede: { nombre: sede.nombre }, fecha: p.fecha, hoy, cajas, disponible: suma(cajas.map(c => c.disponible)), aAcreditar: suma(cajas.map(c => c.aAcreditar)), total: suma(cajas.map(c => c.total)) };
}
export type PosicionCajas = Awaited<ReturnType<typeof posicionCajas>>;

// ─── Cashflow ─────────────────────────────────────────────────────────────────

const CONCEPTO_CUENTA: Partial<Record<string, ConceptoFlujo>> = { COBRO: "cobros", COMISION: "comisiones", CASHBACK: "cashback", GASTO: "gastos", APORTE: "aportes" };
const CONCEPTO_CAJA: Partial<Record<string, ConceptoFlujo>> = { INGRESO_COBRO: "cobros", EGRESO_GASTO: "gastos" };

/**
 * Lo que entró y salió de las cajas, por el día en que la plata estuvo disponible, y desde hoy lo que se espera: cobros
 * por acreditar, sueldos aprobados sin pagar y gastos previstos. [SUPUESTO, doc 70] Los sueldos aprobados y los previstos
 * vencidos se proyectan para hoy: no tienen otra fecha.
 */
export async function cashflow(db: Database, actorId: string, organizacionId: string, p: Periodo, ahora = new Date()) {
  const sede = await exigirFinanzas(db, actorId, organizacionId, p.sedeId);
  exigirPeriodo(p);
  const base = { organizacionId, sedeId: sede.id }, hoy = aLocal(ahora, sede.timezone).fecha;
  if (p.desde > hoy) throw new DatosInvalidos("El cashflow empieza hoy o antes: lo que viene se proyecta desde el saldo de hoy");
  const hastaReal = p.hasta < hoy ? p.hasta : hoy, real = instantes(sede, p.desde, hastaReal), conProyeccion = p.hasta >= hoy;
  const [inicial, movimientos, recepcion, sueldos, previstos, sinCaja] = await Promise.all([
    db.movimientoCuenta.aggregate({ where: { ...base, disponibleDesde: { lt: fechaDb(p.desde) } }, _sum: { monto: true } }),
    db.movimientoCuenta.findMany({ where: { ...base, disponibleDesde: dias(p.desde, p.hasta) }, select: { tipo: true, monto: true, disponibleDesde: true, revierte: { select: { tipo: true } } } }),
    efectivoRecepcion(db, base, real.gte, real.lt),
    conProyeccion ? sueldosPorPagar(db, base) : [],
    conProyeccion ? previstosPendientes(db, base, p.hasta) : [],
    fueraDeCajas(db, base, real, dias(p.desde, hastaReal)),
  ]);
  const aFlujo = (m: (typeof movimientos)[number]): MovimientoFlujo[] => { const c = CONCEPTO_CUENTA[m.revierte?.tipo ?? m.tipo]; return c ? [{ fecha: fechaTexto(m.disponibleDesde), concepto: c, monto: centavos(m.monto) }] : []; };
  const deRecepcion = recepcion.movimientos.filter(m => m.createdAt >= real.gte && m.createdAt < real.lt).flatMap((m): MovimientoFlujo[] => {
    const c = CONCEPTO_CAJA[m.revierte?.tipo ?? m.tipo];
    return c ? [{ fecha: aLocal(m.createdAt, sede.timezone).fecha, concepto: c, monto: centavos(m.monto) }] : [];
  });
  const cuentasPorDia = new Map<string, bigint>();
  for (const m of movimientos) { const f = fechaTexto(m.disponibleDesde); cuentasPorDia.set(f, (cuentasPorDia.get(f) ?? 0n) + centavos(m.monto)); }
  let cuentas = inicial._sum.monto ? centavos(inicial._sum.monto) : 0n;
  const saldoInicial = cuentas + recepcion.saldo(real.gte), saldos: { fecha: string; saldo: bigint }[] = [];
  for (let f = p.desde; f <= hastaReal; f = sumarDias(f, 1)) {
    cuentas += cuentasPorDia.get(f) ?? 0n;
    saldos.push({ fecha: f, saldo: cuentas + recepcion.saldo(aUtc(sumarDias(f, 1), 0, sede.timezone)) });
  }
  const saldoReal = saldos.at(-1)!.saldo;
  const futuros = movimientos.filter(m => fechaTexto(m.disponibleDesde) > hoy);
  const proyectados = conProyeccion ? [
    ...futuros.flatMap(aFlujo),
    ...sueldos.map((s): MovimientoFlujo => ({ fecha: hoy, concepto: "gastos", monto: -s.monto })),
    ...previstos.map((g): MovimientoFlujo => ({ fecha: g.fecha < hoy ? hoy : g.fecha, concepto: "gastos", monto: -g.monto })),
  ] : [];
  const filas = flujoPorDia({ saldoInicial, saldos, reales: [...movimientos.filter(m => fechaTexto(m.disponibleDesde) <= hastaReal).flatMap(aFlujo), ...deRecepcion], proyectados, saldoHoy: saldoReal });
  return {
    sede: { nombre: sede.nombre }, desde: p.desde, hasta: p.hasta, hoy, conProyeccion, saldoInicial, saldoReal, saldoProyectado: filas.at(-1)?.saldo ?? saldoReal, filas,
    /** El peor momento de lo proyectado: si queda en rojo, avisa cuándo. */
    enRojo: filas.find(f => f.proyectado && f.saldo < 0n)?.fecha ?? null,
    proyeccion: { aAcreditar: suma(futuros.map(m => centavos(m.monto))), sueldos: suma(sueldos.map(s => s.monto)), previstos: suma(previstos.map(g => g.monto)) },
    sinCaja,
  };
}
export type Cashflow = Awaited<ReturnType<typeof cashflow>>;

/** Lo cobrado y lo gastado que no pasó por ninguna caja: no está en el cashflow y conviene que el dueño lo sepa. */
async function fueraDeCajas(db: Database, base: { organizacionId: string; sedeId: string }, cuando: { gte: Date; lt: Date }, fecha: { gte: Date; lte: Date }) {
  const sin = { movimientoCaja: { is: null }, movimientoCuenta: { is: null } };
  const [cobros, senas, gastos] = await Promise.all([
    db.cobroVenta.aggregate({ where: { ...base, createdAt: cuando, ...sin }, _sum: { monto: true } }),
    db.pago.aggregate({ where: { ...base, estado: "APROBADO", aprobadoEn: cuando, reservaId: { not: null }, movimientoCuenta: { is: null } }, _sum: { monto: true } }),
    db.gasto.aggregate({ where: { ...base, fecha, ...sin }, _sum: { monto: true } }),
  ]);
  const de = (d: Prisma.Decimal | null) => d ? centavos(d) : 0n;
  return { cobrado: de(cobros._sum.monto) + de(senas._sum.monto), gastado: de(gastos._sum.monto) };
}

// ─── Detalle de ingresos ──────────────────────────────────────────────────────

export const TIPOS_INGRESO = ["VENTA", "SENA", "CASHBACK"] as const;
export type TipoIngreso = (typeof TIPOS_INGRESO)[number];
/** `cajaId`: una caja, o «ninguna». */
export type FiltroIngresos = Periodo & { tipo?: string | null; medio?: string | null; cajaId?: string | null };
export type Ingreso = { fecha: string; en: Date; tipo: TipoIngreso; detalle: string; ventaId: string | null; medio: MedioCobro; medioNombre: string | null; caja: { id: string; nombre: string } | null; acredita: string | null; bruto: bigint; comision: bigint; cashback: bigint; neto: bigint };
export const SIN_CAJA_FILTRO = "ninguna";
const deCaja = (caja: { id: string } | null, pedido?: string | null) => !pedido || (pedido === SIN_CAJA_FILTRO ? !caja : caja?.id === pedido);

/** Cada cobro y cada devolución, por el día en que se registró, con lo que descontó el medio de pago. */
export async function detalleIngresos(db: Database, actorId: string, organizacionId: string, p: FiltroIngresos) {
  const sede = await exigirFinanzas(db, actorId, organizacionId, p.sedeId);
  exigirPeriodo(p);
  const base = { organizacionId, sedeId: sede.id }, cuando = instantes(sede, p.desde, p.hasta), fecha = dias(p.desde, p.hasta);
  const movimiento = { select: { id: true, disponibleDesde: true, cuenta: { select: { id: true, nombre: true } }, derivados: { select: { tipo: true, monto: true, revierte: { select: { tipo: true } } } } } } as const;
  const [recepcion, cobros, pagos, devueltas, cashback] = await Promise.all([
    db.cuentaSede.findFirst({ where: { ...base, tipo: "RECEPCION" }, select: { id: true, nombre: true } }),
    db.cobroVenta.findMany({ where: { ...base, createdAt: cuando }, take: MAX_FILAS + 1, select: { id: true, createdAt: true, medio: true, medioNombre: true, monto: true, tipo: true, ventaId: true, movimientoCaja: { select: { id: true } }, movimientoCuenta: movimiento, venta: { select: { items: { orderBy: { posicion: "asc" }, select: { descripcion: true } } } } } }),
    db.pago.findMany({ where: { ...base, reservaId: { not: null }, aprobadoEn: cuando }, take: MAX_FILAS + 1, select: { aprobadoEn: true, externoId: true, monto: true, movimientoCuenta: movimiento } }),
    // La devolución de una seña entra por el movimiento de la caja o, si no pasó por ninguna, por la última novedad del pago.
    db.pago.findMany({ where: { ...base, reservaId: { not: null }, aprobadoEn: { not: null }, estado: "REEMBOLSADO", OR: [{ movimientoCuenta: { reverso: { createdAt: cuando } } }, { movimientoCuenta: null, updatedAt: cuando }] }, select: { externoId: true, monto: true, updatedAt: true, movimientoCuenta: { select: { reverso: { select: { createdAt: true, ...movimiento.select } } } } } }),
    db.movimientoCuenta.findMany({ where: { ...base, fecha, OR: [{ tipo: "CASHBACK", origen: { tipo: { in: ["GASTO", "PASE"] } } }, { tipo: "REVERSO", revierte: { tipo: "CASHBACK", origen: { tipo: { in: ["GASTO", "PASE"] } } } }] }, select: { monto: true, createdAt: true, disponibleDesde: true, tipo: true, cuenta: { select: { id: true, nombre: true } } } }),
  ]);
  if (cobros.length + pagos.length > MAX_FILAS) throw new DatosInvalidos(DEMASIADAS);
  type Mov = Prisma.MovimientoCuentaGetPayload<typeof movimiento> | null | undefined;
  const local = (d: Date) => aLocal(d, sede.timezone).fecha;
  const fila = (en: Date, monto: bigint, m: Mov, resto: Pick<Ingreso, "tipo" | "detalle" | "ventaId" | "medio" | "medioNombre">, enRecepcion = false): Ingreso => {
    const de = (tipo: string) => suma((m?.derivados ?? []).filter(d => (d.revierte?.tipo ?? d.tipo) === tipo).map(d => centavos(d.monto)));
    const comision = de("COMISION"), gana = de("CASHBACK");
    return { fecha: local(en), en, ...resto, caja: m ? m.cuenta : enRecepcion ? recepcion : null, acredita: m ? fechaTexto(m.disponibleDesde) : enRecepcion ? local(en) : null, bruto: monto, comision, cashback: gana, neto: monto + comision + gana };
  };
  const filas = [
    ...cobros.map(c => fila(c.createdAt, centavos(c.monto), c.movimientoCuenta, { tipo: "VENTA", detalle: `${c.tipo === "REVERSO" ? "Devolución: " : ""}${c.venta.items.map(i => i.descripcion).join(", ")}`, ventaId: c.ventaId, medio: c.medio, medioNombre: c.medioNombre }, !!c.movimientoCaja)),
    ...pagos.map(x => fila(x.aprobadoEn!, centavos(x.monto), x.movimientoCuenta, { tipo: "SENA", detalle: `Seña online ${x.externoId}`, ventaId: null, medio: "MERCADO_PAGO", medioNombre: null })),
    ...devueltas.map(x => { const r = x.movimientoCuenta?.reverso; return fila(r?.createdAt ?? x.updatedAt, -centavos(x.monto), r, { tipo: "SENA", detalle: `Devolución de la seña ${x.externoId}`, ventaId: null, medio: "MERCADO_PAGO", medioNombre: null }); }),
    ...cashback.map((c): Ingreso => ({ fecha: local(c.createdAt), en: c.createdAt, tipo: "CASHBACK", detalle: c.tipo === "REVERSO" ? "Cashback anulado" : "Cashback de una salida", ventaId: null, medio: "OTRO", medioNombre: null, caja: c.cuenta, acredita: fechaTexto(c.disponibleDesde), bruto: 0n, comision: 0n, cashback: centavos(c.monto), neto: centavos(c.monto) })),
  ].filter(f => (!p.tipo || f.tipo === p.tipo) && (!p.medio || (f.medio === p.medio && f.tipo !== "CASHBACK")) && deCaja(f.caja, p.cajaId)).sort((a, b) => b.en.getTime() - a.en.getTime());
  return { sede: { nombre: sede.nombre }, desde: p.desde, hasta: p.hasta, filas, bruto: suma(filas.map(f => f.bruto)), comision: suma(filas.map(f => f.comision)), cashback: suma(filas.map(f => f.cashback)), neto: suma(filas.map(f => f.neto)) };
}
export type DetalleIngresos = Awaited<ReturnType<typeof detalleIngresos>>;

// ─── Detalle de egresos ───────────────────────────────────────────────────────

export const RUBRO_COMISIONES = "MEDIOS";
export const RUBRO_SIN_ASIGNAR = "SIN_RUBRO";
/** `rubro`: uno de los rubros, `MEDIOS` (lo que cobran los medios de pago) o `SIN_RUBRO`. */
export type FiltroEgresos = Periodo & { rubro?: string | null; categoriaId?: string | null; medio?: string | null; cajaId?: string | null };
export type Egreso = { fecha: string; rubro: string; rubroNombre: string; categoriaId: string | null; categoria: string; detalle: string; comprobante: string | null; medio: MedioPagoGasto | null; caja: { id: string; nombre: string } | null; monto: bigint };

/** Los gastos sin anular y lo que cobraron los medios de pago. El total coincide con el del estado de resultados. */
export async function detalleEgresos(db: Database, actorId: string, organizacionId: string, p: FiltroEgresos) {
  const sede = await exigirFinanzas(db, actorId, organizacionId, p.sedeId);
  exigirPeriodo(p);
  const base = { organizacionId, sedeId: sede.id }, fecha = dias(p.desde, p.hasta);
  const [recepcion, gastos, comisiones] = await Promise.all([
    db.cuentaSede.findFirst({ where: { ...base, tipo: "RECEPCION" }, select: { id: true, nombre: true } }),
    db.gasto.findMany({ where: { ...base, fecha, tipo: "GASTO", reverso: { is: null } }, take: MAX_FILAS + 1, include: { categoria: selCategoria, movimientoCaja: { select: { id: true } }, movimientoCuenta: { select: { cuenta: { select: { id: true, nombre: true } } } } } }),
    db.movimientoCuenta.findMany({ where: { ...base, fecha, OR: [{ tipo: "COMISION" }, { tipo: "REVERSO", revierte: { tipo: "COMISION" } }] }, take: MAX_FILAS + 1, select: { fecha: true, monto: true, tipo: true, cuenta: { select: { id: true, nombre: true } }, origen: { select: { cobro: { select: { medioNombre: true } }, revierte: { select: { cobro: { select: { medioNombre: true } } } } } } } }),
  ]);
  if (gastos.length + comisiones.length > MAX_FILAS) throw new DatosInvalidos(DEMASIADAS);
  const filas = [
    ...gastos.map((g): Egreso => { const r = rubroDe(g.categoria); return { fecha: fechaTexto(g.fecha), rubro: r ?? RUBRO_SIN_ASIGNAR, rubroNombre: etiquetaRubro(r), categoriaId: g.categoriaId, categoria: g.categoria.nombre, detalle: g.descripcion, comprobante: g.comprobante, medio: g.medioPago as MedioPagoGasto, caja: g.movimientoCuenta?.cuenta ?? (g.movimientoCaja ? recepcion : null), monto: centavos(g.monto) }; }),
    ...comisiones.map((c): Egreso => ({ fecha: fechaTexto(c.fecha), rubro: RUBRO_COMISIONES, rubroNombre: "Comisiones de medios de pago", categoriaId: null, categoria: "—", detalle: `${c.tipo === "REVERSO" ? "Devolución de la comisión" : "Comisión"} · ${c.origen?.cobro?.medioNombre ?? c.origen?.revierte?.cobro?.medioNombre ?? "Mercado Pago"}`, comprobante: null, medio: null, caja: c.cuenta, monto: -centavos(c.monto) })),
  ].filter(f => (!p.rubro || f.rubro === p.rubro) && (!p.categoriaId || f.categoriaId === p.categoriaId) && (!p.medio || f.medio === p.medio) && deCaja(f.caja, p.cajaId)).sort((a, b) => b.fecha.localeCompare(a.fecha));
  return { sede: { nombre: sede.nombre }, desde: p.desde, hasta: p.hasta, filas, total: suma(filas.map(f => f.monto)) };
}
export type DetalleEgresos = Awaited<ReturnType<typeof detalleEgresos>>;

/** Las opciones de los filtros: cajas y categorías de la sede. */
export async function opcionesFinanzas(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  const sede = await exigirFinanzas(db, actorId, organizacionId, sedeId);
  const [cajas, categorias] = await Promise.all([
    db.cuentaSede.findMany({ where: { organizacionId, sedeId: sede.id }, orderBy: [{ orden: "asc" }], select: { id: true, nombre: true } }),
    db.categoriaGasto.findMany({ where: { organizacionId, OR: [{ sedeId: null }, { sedeId: sede.id }] }, orderBy: { nombre: "asc" }, select: { id: true, nombre: true, activo: true } }),
  ]);
  return { cajas, categorias };
}

// ─── Gastos previstos ─────────────────────────────────────────────────────────

/** Pendiente: no se quitó y no se pagó, o su gasto se anuló. */
const PENDIENTE = { quitadoEn: null, OR: [{ gastoId: null }, { gasto: { reverso: { isNot: null } } }] } satisfies Prisma.GastoPrevistoWhereInput;
async function previstosPendientes(db: Cliente, base: { organizacionId: string; sedeId: string }, hasta?: string) {
  const l = await db.gastoPrevisto.findMany({ where: { ...base, ...PENDIENTE, ...hasta ? { fecha: { lte: fechaDb(hasta) } } : {} }, orderBy: [{ fecha: "asc" }, { createdAt: "asc" }], include: { categoria: selCategoria } });
  return l.map(g => ({ id: g.id, fecha: fechaTexto(g.fecha), monto: centavos(g.monto), descripcion: g.descripcion, categoria: g.categoria.nombre, rubro: etiquetaRubro(rubroDe(g.categoria)) }));
}

export async function listarPrevistos(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()) {
  const sede = await exigirFinanzas(db, actorId, organizacionId, sedeId);
  const base = { organizacionId, sedeId: sede.id };
  const [previstos, sueldos] = await Promise.all([previstosPendientes(db, base), sueldosPorPagar(db, base)]);
  return { hoy: aLocal(ahora, sede.timezone).fecha, previstos, total: suma(previstos.map(g => g.monto)), sueldos, totalSueldos: suma(sueldos.map(s => s.monto)) };
}

/** Carga uno, o el mismo todos los meses hasta un año. */
export async function crearPrevisto(db: Database, actorId: string, organizacionId: string, datos: AltaPrevisto & { sedeId: string; categoriaId: string }) {
  exigirIds(datos.categoriaId);
  return db.$transaction(async tx => {
    const sede = await exigirFinanzas(tx, actorId, organizacionId, datos.sedeId);
    const v = validarPrevisto(datos, aLocal(new Date(), sede.timezone).fecha);
    if ("error" in v) throw new DatosInvalidos(v.error);
    const c = await tx.categoriaGasto.findFirst({ where: { id: datos.categoriaId, organizacionId, OR: [{ sedeId: null }, { sedeId: sede.id }] }, select: { activo: true } });
    if (!c) throw new AccesoDenegado();
    if (!c.activo) throw new DatosInvalidos("La categoría está inactiva");
    const ids: string[] = [];
    for (const f of v.fechas) {
      const g = await tx.gastoPrevisto.create({ data: { organizacionId, sedeId: sede.id, categoriaId: datos.categoriaId, fecha: fechaDb(f), monto: importe(v.monto), descripcion: v.descripcion, creadoPorId: actorId }, select: { id: true } });
      await auditar(tx, organizacionId, actorId, "gasto.previsto.crear", "GastoPrevisto", g.id, { sedeId: sede.id, fecha: f, monto: importe(v.monto) });
      ids.push(g.id);
    }
    return { ids };
  });
}

async function previstoPendiente(tx: Prisma.TransactionClient, actorId: string, organizacionId: string, previstoId: string) {
  exigirIds(previstoId);
  await tx.$queryRaw`SELECT id FROM "GastoPrevisto" WHERE id = ${previstoId}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  const g = await tx.gastoPrevisto.findFirst({ where: { id: previstoId, organizacionId }, include: { gasto: { select: { reverso: { select: { id: true } } } } } });
  if (!g) throw new AccesoDenegado();
  await exigirFinanzas(tx, actorId, organizacionId, g.sedeId);
  if (g.quitadoEn) throw new DatosInvalidos("Ese gasto previsto ya se quitó");
  if (g.gasto && !g.gasto.reverso) throw new DatosInvalidos("Ese gasto previsto ya se pagó");
  return g;
}

/** Lo paga: registra el gasto real de hoy, que sale de la caja elegida, y deja de proyectarse. El monto puede ser otro. */
export async function pagarPrevisto(db: Database, actorId: string, organizacionId: string, previstoId: string, pago: { monto: string; medioPago: string; cuentaId: string | null; comprobante?: string | null }) {
  return conReintento(() => db.$transaction(async tx => {
    const g = await previstoPendiente(tx, actorId, organizacionId, previstoId);
    const sede = await tx.sede.findUniqueOrThrow({ where: { id: g.sedeId }, select: { timezone: true } });
    const gasto = await registrarGastoEn(tx, actorId, organizacionId, { sedeId: g.sedeId, categoriaId: g.categoriaId, fecha: aLocal(new Date(), sede.timezone).fecha, monto: pago.monto.trim() || g.monto.toFixed(2), medioPago: pago.medioPago, descripcion: g.descripcion, comprobante: pago.comprobante, cuentaId: pago.cuentaId });
    await tx.gastoPrevisto.update({ where: { id: g.id }, data: { gastoId: gasto.id } });
    await auditar(tx, organizacionId, actorId, "gasto.previsto.pagar", "GastoPrevisto", g.id, { gastoId: gasto.id });
    return { gastoId: gasto.id };
  }));
}

/** No va, o ya se cargó en Gastos: deja de proyectarse. */
export async function quitarPrevisto(db: Database, actorId: string, organizacionId: string, previstoId: string) {
  await db.$transaction(async tx => {
    const g = await previstoPendiente(tx, actorId, organizacionId, previstoId);
    await tx.gastoPrevisto.update({ where: { id: g.id }, data: { quitadoEn: new Date(), quitadoPorId: actorId } });
    await auditar(tx, organizacionId, actorId, "gasto.previsto.quitar", "GastoPrevisto", g.id, {});
  });
}

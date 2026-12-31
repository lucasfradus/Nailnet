// L01 etapa 2 · Liquidación de comisiones (doc 33). Definido con el usuario el 2026-12-05:
// - una liquidación por profesional y sede (cada sede paga lo que se hizo en ella), por fechas libres que no se
//   pisan con otra vigente de la misma profesional y sede;
// - al pagarla se elige el medio y se registra un gasto «Comisiones» de la sede (en efectivo, sale de la caja);
// - la profesional ve las suyas.
// Aprobación (doc 42, etapa 3; D28, definido con el usuario el 2026-12-16): la administración de la sede la carga
// (PENDIENTE); el dueño (el franquiciado en sus sedes, el master en todas) la aprueba o la rechaza con motivo, y la
// paga. Una rechazada libera sus servicios. Lo cargado no se edita: se rechaza y se vuelve a cargar.
// Adelantos (doc 42, etapa 4): los confirmados se descuentan con líneas ADELANTO hasta dejar el total en 0; lo que
// no entra queda para la próxima. Los que el staff todavía no confirmó quedan en espera, a la vista del dueño.
// Sueldo y horas (doc 42, etapa 5): según la modalidad de pago vigente cada día (sueldos.ts), entran líneas SUELDO
// (prorrateado por días del mes) y HORAS (presencias × tarifa); los días sin comisión no suman los servicios. Una
// presencia sin salida en un día por hora frena la carga. Al cargar se puede sumar un AJUSTE_MANUAL con motivo.
// Semanales (doc 62): líneas SUELDO_SEMANAL y MINIMO (la diferencia hasta el mínimo garantizado de cada semana). Nada
// anterior al arranque de la sede se liquida. Una aprobada la paga también la administración de la sede.
//
// Qué entra: cada servicio cobrado del período que va a comisión, una sola vez (índice único parcial). También
// los de períodos ya liquidados que entonces estaban pendientes de cobro y se cobraron después. Si se anula la
// venta de un servicio ya liquidado, la liquidación siguiente lo descuenta con un AJUSTE: lo cerrado no se
// reescribe (doc 02). Lo mismo si se corrigió quién hizo el servicio (doc 57): cada línea guarda con qué asignación
// se liquidó (correccionId; null = la de la venta), se le descuenta a quien ya no le corresponde y se le suma a la otra.
import { AccesoDenegado, cubreSede, tienePermiso, type PermisoLiquidacion } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { aCentavos, importe } from "@nailnet/domain/catalogo";
import { MAX_DIAS_PERIODO, armarLiquidacion, descontarAdelantos, desdePorcentajeDecimal, diaSiguiente, periodosSeSuperponen, porcentajeDecimal, validarMotivoRechazoLiquidacion, validarPeriodoLiquidacion, type CandidatoLiquidacion, type ComisionAnulada } from "@nailnet/domain/comisiones";
import { MEDIOS_PAGO_GASTO, type MedioPagoGasto } from "@nailnet/domain/gastos";
import { TIPO_MEDIO_ETIQUETA } from "@nailnet/domain/medios-pago";
import { formatoPesos } from "@nailnet/domain/ventas";
import { contenidoReciboPago, estadoRecibo } from "@nailnet/domain/recibos-staff";
import { domingoDe, lineasHoras, lineasMinimo, lineasSueldo, lineasSueldoSemanal, lunesDe, modalidadDelDia, necesitaPresencia, periodoSugerido, vaAComision, validarAjusteManual } from "@nailnet/domain/sueldos";
import { horasDelPeriodo, modalidadesDe, reglasLiquidacion } from "./sueldos.ts";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds, mapaSedes, sedesConPermiso } from "./access.ts";
import { asignacion, conCorrecciones, nombrePersona, reemplazoDe, type Correccion } from "./asignacion-venta.ts";
import { centavos } from "./caja.ts";
import { registrarGastoEn } from "./gastos.ts";
import { conReintento } from "./reservas.ts";

type Cliente = Database | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);
const fechaCorta = (f: string) => f.split("-").reverse().join("/");
export const nombreCompleto = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");
const clientaCorta = (c: { nombre: string; apellido: string | null } | null | undefined, provisional: string | null | undefined) =>
  c ? `${c.nombre}${c.apellido ? ` ${c.apellido[0]}.` : ""}` : provisional ?? "Clienta sin ficha";
/** La categoría de gastos con la que se registra el pago (de la organización; se crea la primera vez). */
export const CATEGORIA_COMISIONES = "Comisiones";

/** El período y, si se carga, un ajuste manual (premio con importe positivo, descuento con «-»; motivo obligatorio). */
export type SeleccionLiquidacion = { sedeId: string; profesionalId: string; desde: string; hasta: string; ajusteMonto?: string | null; ajusteMotivo?: string | null };

// ─── Alcance ──────────────────────────────────────────────────────────────────

/** ¿El actor tiene el permiso en la sede? Ver las liquidaciones es de la administración (comision:configurar). */
export async function puedeEnSede(db: Cliente, actorId: string, organizacionId: string, sedeId: string, permiso: PermisoLiquidacion | "comision:configurar") {
  const [actor, franquiciadoDe] = await Promise.all([asignacionesActor(db, actorId, organizacionId), mapaSedes(db, organizacionId)]);
  return actor.some(a => tienePermiso(a, permiso) && cubreSede(a, sedeId, franquiciadoDe));
}

async function exigirEnSede(db: Cliente, actorId: string, organizacionId: string, sedeId: string, permiso: PermisoLiquidacion | "comision:configurar") {
  if (!await puedeEnSede(db, actorId, organizacionId, sedeId, permiso)) throw new AccesoDenegado();
}

/** La ficha de profesional vinculada al actor, si tiene comision:propia. */
export async function profesionalPropia(db: Cliente, actorId: string, organizacionId: string) {
  const actor = await asignacionesActor(db, actorId, organizacionId);
  if (!actor.some(a => tienePermiso(a, "comision:propia"))) return null;
  return db.profesional.findFirst({ where: { organizacionId, usuarioId: actorId }, select: { id: true } });
}

export async function hoyEnSede(db: Cliente, sedeId: string) {
  const s = await db.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  return aLocal(new Date(), s.timezone).fecha;
}

// ─── Cálculo ──────────────────────────────────────────────────────────────────

/**
 * Adelantos de la persona (en la sede, si se indica) con lo que falta descontar de cada uno (`saldo`): lo entregado
 * menos sus líneas ADELANTO vigentes. Por defecto, los no anulados; `hasta`: entregados ese día o antes.
 */
export async function adelantosConSaldo(db: Cliente, organizacionId: string, filtro: { profesionalId: string; sedeId?: string; estados?: ("PENDIENTE" | "CONFIRMADO" | "NO_RECIBIDO")[]; hasta?: string }) {
  const filas = await db.adelanto.findMany({
    where: {
      organizacionId, profesionalId: filtro.profesionalId, ...filtro.sedeId ? { sedeId: filtro.sedeId } : {},
      estado: { in: filtro.estados ?? ["PENDIENTE", "CONFIRMADO", "NO_RECIBIDO"] }, ...filtro.hasta ? { fecha: { lte: fechaDb(filtro.hasta) } } : {},
    },
    orderBy: [{ fecha: "asc" }, { createdAt: "asc" }],
    select: { id: true, sedeId: true, fecha: true, monto: true, medioPago: true, motivo: true, estado: true, createdAt: true, respondidoEn: true, sede: { select: { nombre: true } }, lineas: { where: { vigente: true }, select: { monto: true } } },
  });
  return filas.map(a => {
    const monto = centavos(a.monto), descontado = -a.lineas.reduce((s, l) => s + centavos(l.monto), 0n);
    return {
      id: a.id, sedeId: a.sedeId, sede: a.sede.nombre, fecha: fechaTexto(a.fecha), monto, descontado, saldo: monto - descontado,
      medioPago: a.medioPago, motivo: a.motivo, estado: a.estado as "PENDIENTE" | "CONFIRMADO" | "NO_RECIBIDO", entregadoEn: a.createdAt, respondidoEn: a.respondidoEn,
    };
  });
}

/**
 * Lo que entraría hoy en la liquidación de la profesional en la sede para el período: los servicios sin liquidar
 * del período y los arrastrados de períodos ya liquidados, más los ajustes de lo ya liquidado que se anuló o que se
 * corrigió a nombre de otra persona (doc 57). Un servicio que se le corrigió a ella entra siempre, aunque sea de antes
 * del período: si no, nadie lo cobraría. Devuelve también las
 * liquidaciones vigentes (para la superposición y el período sugerido).
 */
async function calcular(db: Cliente, organizacionId: string, sel: SeleccionLiquidacion) {
  const previas = (await db.liquidacionComision.findMany({
    where: { organizacionId, sedeId: sel.sedeId, profesionalId: sel.profesionalId, estado: { not: "RECHAZADA" } },
    orderBy: { hasta: "desc" }, select: { id: true, desde: true, hasta: true },
  })).map(l => ({ id: l.id, desde: fechaTexto(l.desde), hasta: fechaTexto(l.hasta) }));
  // Solo se arrastra lo de períodos ya liquidados: lo anterior a la primera liquidación no entra solo.
  const inicio = [sel.desde, ...previas.map(p => p.desde)].sort()[0]!;
  const items = (await db.ventaItem.findMany({
    where: {
      // Doc 69: también la comisión por la venta de un pack.
      organizacionId, tipo: { in: ["SERVICIO", "PACK"] },
      venta: { sedeId: sel.sedeId, estado: { in: ["PENDIENTE", "COMPLETADA"] }, fecha: { lte: fechaDb(sel.hasta) } },
      OR: [
        { profesionalId: sel.profesionalId, correcciones: { none: {} }, venta: { fecha: { gte: fechaDb(inicio) } }, lineasLiquidacion: { none: { vigente: true, tipo: "COMISION" } } },
        { correcciones: { some: { vigente: true, aProfesionalId: sel.profesionalId, lineasLiquidacion: { none: { vigente: true, tipo: "COMISION" } } } } },
      ],
    },
    orderBy: [{ venta: { fecha: "asc" } }, { venta: { createdAt: "asc" } }, { posicion: "asc" }],
    select: { id: true, profesionalId: true, precioEfectivo: true, comisionPct: true, bonificado: true, correcciones: conCorrecciones, venta: { select: { fecha: true, estado: true } } },
  })).map(i => ({ ...i, ...asignacion(i) }));
  const cubierto = (f: string) => f >= sel.desde || previas.some(p => p.desde <= f && f <= p.hasta);
  // Modalidad de pago de cada día: los días a sueldo o por hora no suman comisión.
  const modalidades = await modalidadesDe(db, organizacionId, sel.profesionalId, sel.sedeId);
  const conComision = (f: string) => vaAComision(modalidadDelDia(modalidades, f));
  // Un servicio que se le corrigió entra aunque sea de antes del período, pero no de antes del arranque de la sede.
  const { arranque } = await reglasLiquidacion(db, sel.sedeId);
  const candidatos: CandidatoLiquidacion[] = items.filter(i => ((i.correccion && (!arranque || fechaTexto(i.venta.fecha) >= arranque)) || cubierto(fechaTexto(i.venta.fecha))) && conComision(fechaTexto(i.venta.fecha))).map(i => ({
    ventaItemId: i.id, correccionId: i.correccion?.id ?? null, estadoVenta: i.venta.estado as "PENDIENTE" | "COMPLETADA", bonificado: i.bonificado,
    base: i.precioEfectivo === null ? null : centavos(i.precioEfectivo),
    porcentaje: i.comisionPct === null ? null : desdePorcentajeDecimal(i.comisionPct.toFixed(2)),
  }));
  const yaNoCorresponden = (await db.lineaLiquidacion.findMany({
    where: {
      organizacionId, vigente: true, tipo: "COMISION",
      liquidacion: { sedeId: sel.sedeId, profesionalId: sel.profesionalId, estado: { not: "RECHAZADA" } },
      OR: [{ ventaItem: { venta: { estado: "ANULADA" } } }, { correccionId: null, ventaItem: { correcciones: { some: {} } } }, { correccion: { vigente: false } }],
    },
    orderBy: { createdAt: "asc" },
    select: { ventaItemId: true, correccionId: true, base: true, porcentaje: true, monto: true, ventaItem: { select: { venta: { select: { fecha: true } }, lineasLiquidacion: { where: { vigente: true, tipo: "AJUSTE" }, select: { correccionId: true } } } } },
  })).filter(l => !l.ventaItem!.lineasLiquidacion.some(a => a.correccionId === l.correccionId));
  const anuladas: ComisionAnulada[] = yaNoCorresponden.map(l => ({ ventaItemId: l.ventaItemId!, correccionId: l.correccionId, base: centavos(l.base), porcentaje: desdePorcentajeDecimal(l.porcentaje!.toFixed(2)), monto: centavos(l.monto) }));
  const propuesta = armarLiquidacion(candidatos, anuladas);
  // Sueldo del período y horas en el local de los días por hora (con lo que decía la jornada, para comparar).
  const sueldo = lineasSueldo(sel.desde, sel.hasta, modalidades);
  const semanal = lineasSueldoSemanal(sel.desde, sel.hasta, modalidades);
  // Desde el lunes: el mínimo garantizado mira la semana entera, aunque una parte ya esté liquidada.
  const presencia = await horasDelPeriodo(db, organizacionId, { ...sel, desde: lunesDe(sel.desde) });
  const horas = lineasHoras(presencia.dias.filter(d => d.fecha >= sel.desde), modalidades).map(l => ({ ...presencia.dias.find(d => d.fecha === l.fecha)!, ...l }));
  const abiertas = presencia.abiertas.filter(a => a.fecha >= sel.desde && necesitaPresencia(modalidadDelDia(modalidades, a.fecha)));
  const minimo = modalidades.some(m => m.tipo === "MINIMO_SEMANAL") ? await minimosDe() : [];
  async function minimosDe() {
    const fechas = new Map([...items.map(i => [i.id, fechaTexto(i.venta.fecha)] as const), ...yaNoCorresponden.map(l => [l.ventaItemId!, fechaTexto(l.ventaItem!.venta.fecha)] as const)]);
    const nuevas = propuesta.lineas.map(l => ({ fecha: fechas.get(l.ventaItemId)!, monto: l.monto }));
    const semanas = { gte: fechaDb(lunesDe([sel.desde, ...nuevas.map(n => n.fecha)].sort()[0]!)), lte: fechaDb(domingoDe(sel.hasta)) };
    const lineas = await db.lineaLiquidacion.findMany({
      where: {
        organizacionId, vigente: true, liquidacion: { sedeId: sel.sedeId, profesionalId: sel.profesionalId, estado: { not: "RECHAZADA" } },
        OR: [{ tipo: { in: ["COMISION", "AJUSTE"] }, ventaItem: { venta: { fecha: semanas } } }, { tipo: "MINIMO", desde: semanas }],
      },
      select: { tipo: true, base: true, monto: true, desde: true, hasta: true, ventaItem: { select: { venta: { select: { fecha: true } } } } },
    });
    return lineasMinimo({
      desde: sel.desde, hasta: sel.hasta, modalidades, previas, dias: presencia.dias, jornada: presencia.jornada, nuevas,
      liquidadas: lineas.filter(l => l.tipo !== "MINIMO").map(l => ({ fecha: fechaTexto(l.ventaItem!.venta.fecha), monto: centavos(l.monto) })),
      minimosPrevios: lineas.filter(l => l.tipo === "MINIMO").map(l => ({ desde: fechaTexto(l.desde!), hasta: fechaTexto(l.hasta!), base: centavos(l.base), monto: centavos(l.monto) })),
    });
  }
  const ajuste = validarAjusteManual(sel.ajusteMonto, sel.ajusteMotivo);
  if (ajuste && "error" in ajuste) throw new DatosInvalidos(ajuste.error);
  const generado = propuesta.total + [...sueldo, ...semanal, ...horas, ...minimo].reduce((s, l) => s + l.monto, 0n) + (ajuste?.monto ?? 0n);
  // Adelantos entregados hasta el fin del período: los confirmados se descuentan; los demás quedan en espera.
  const adelantos = await adelantosConSaldo(db, organizacionId, { profesionalId: sel.profesionalId, sedeId: sel.sedeId, hasta: sel.hasta });
  const confirmados = adelantos.filter(a => a.estado === "CONFIRMADO");
  const descuento = descontarAdelantos(generado, confirmados.map(a => ({ adelantoId: a.id, monto: a.monto, saldo: a.saldo })));
  const delAdelanto = new Map(adelantos.map(a => [a.id, a]));
  return {
    propuesta, previas, descuento, sueldo, semanal, horas, minimo, abiertas, ajuste, generado, modalidades,
    lineasAdelanto: descuento.lineas.map(l => ({ ...l, fecha: delAdelanto.get(l.adelantoId)!.fecha, motivo: delAdelanto.get(l.adelantoId)!.motivo })),
    enEspera: adelantos.filter(a => a.estado !== "CONFIRMADO" && a.saldo > 0n),
  };
}

/** Fecha, servicio y clienta de cada servicio (para mostrar las líneas). */
async function detalleServicios(db: Cliente, ids: string[]) {
  const items = await db.ventaItem.findMany({
    where: { id: { in: ids } },
    select: {
      id: true, servicio: { select: { nombre: true } }, descripcion: true, correcciones: conCorrecciones,
      venta: { select: { id: true, fecha: true, estado: true, reserva: { select: { clienteProvisional: true, cliente: { select: { nombre: true, apellido: true } } } }, pack: { select: { cliente: { select: { nombre: true, apellido: true } } } } } },
    },
  });
  return new Map(items.map(i => [i.id, {
    fecha: fechaTexto(i.venta.fecha), ventaId: i.venta.id, ventaAnulada: i.venta.estado === "ANULADA",
    servicio: i.servicio?.nombre ?? i.descripcion, clienta: clientaCorta(i.venta.reserva?.cliente ?? i.venta.pack?.cliente, i.venta.reserva?.clienteProvisional),
    correcciones: i.correcciones,
  }]));
}

/**
 * De una línea, la corrección que le dio el servicio a la persona (`recibido`) y la que después se lo pasó a otra
 * (`reemplazo`: en un AJUSTE, el porqué del descuento; si es null, se anuló la venta). Doc 57.
 */
function correccionesDeLinea(correcciones: readonly Correccion[], correccionId: string | null) {
  const texto = (c: Correccion | null | undefined) => c ? { de: nombrePersona(c.deProfesional) || "Nadie", a: nombrePersona(c.aProfesional), motivo: c.motivo } : null;
  return { recibido: texto(correccionId ? correcciones.find(c => c.id === correccionId) : null), reemplazo: texto(reemplazoDe(correcciones, correccionId)) };
}

/** Un lock por persona y sede: serializa las cargas entre sí y con las correcciones de quién hizo un servicio. */
export async function bloquearLiquidacionesDe(tx: Tx, sedeId: string, profesionalIds: string[]) {
  // Siempre en el mismo orden, para que dos correcciones cruzadas no se traben.
  for (const id of [...profesionalIds].sort()) await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`liquidacion:${id}:${sedeId}`}, 0))) AS l`;
}

function periodo(sel: SeleccionLiquidacion, hoy: string) {
  exigirIds(sel.sedeId, sel.profesionalId);
  const p = validarPeriodoLiquidacion(sel.desde, sel.hasta, hoy);
  if ("error" in p) throw new DatosInvalidos(p.error);
  return { ...sel, ...p };
}

/** Lo anterior al arranque de la sede ya se pagó a mano: no se liquida (doc 62). */
async function exigirArranque(db: Cliente, sel: SeleccionLiquidacion) {
  const reglas = await reglasLiquidacion(db, sel.sedeId);
  if (reglas.arranque && sel.desde < reglas.arranque) throw new DatosInvalidos(`En esta sede se liquida por sistema desde el ${fechaCorta(reglas.arranque)}: lo anterior ya se pagó a mano`);
  return reglas;
}

async function profesionalDe(db: Cliente, organizacionId: string, profesionalId: string) {
  const p = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, select: { id: true, nombre: true, apellido: true } });
  if (!p) throw new AccesoDenegado();
  return p;
}

// ─── Propuesta y cierre ───────────────────────────────────────────────────────

/**
 * Vista previa de la liquidación (no guarda nada): líneas, totales, lo que queda pendiente y si se pisa con otra.
 * `sugerido` es el período que sigue a la última liquidación, según cada cuánto se liquida en la sede (doc 62).
 */
export async function propuestaLiquidacion(db: Database, actorId: string, organizacionId: string, seleccion: SeleccionLiquidacion) {
  exigirIds(seleccion.sedeId, seleccion.profesionalId);
  await exigirEnSede(db, actorId, organizacionId, seleccion.sedeId, "liquidacion:cargar");
  const hoy = await hoyEnSede(db, seleccion.sedeId);
  const sel = periodo(seleccion, hoy);
  const reglas = await exigirArranque(db, sel);
  const profesional = await profesionalDe(db, organizacionId, sel.profesionalId);
  const { propuesta, previas, descuento, lineasAdelanto, enEspera, sueldo, semanal, horas, minimo, abiertas, ajuste, generado, modalidades } = await calcular(db, organizacionId, sel);
  const detalle = await detalleServicios(db, propuesta.lineas.map(l => l.ventaItemId));
  const superpuesta = previas.find(p => periodosSeSuperponen(p, sel)) ?? null;
  return {
    profesional: { id: profesional.id, nombre: nombreCompleto(profesional) }, desde: sel.desde, hasta: sel.hasta, hoy,
    lineas: propuesta.lineas.map(l => {
      const { correcciones, ...d } = detalle.get(l.ventaItemId)!;
      return { ...l, ...d, ...correccionesDeLinea(correcciones, l.correccionId ?? null) };
    }),
    comisiones: propuesta.comisiones, ajustes: propuesta.ajustes, pendientes: propuesta.pendientes,
    // generado: comisiones, ajustes, sueldo, horas y ajuste manual; total: lo que se paga, después de los adelantos.
    generado, total: generado - descuento.descontado,
    sueldo, semanal, horas, minimo, ajuste, abiertas,
    modalidad: modalidadDelDia(modalidades, sel.hasta), conModalidad: modalidades.length > 0,
    adelantos: { lineas: lineasAdelanto, descontado: descuento.descontado, quedan: descuento.quedan, enEspera },
    superpuesta, sugerido: periodoSugerido({ ...reglas, hoy, ultima: previas[0]?.hasta ?? null }),
    ultima: previas[0] ?? null,
  };
}

/**
 * Carga la liquidación (queda PENDIENTE de aprobación): congela sus líneas y su total. Un lock por profesional y
 * sede serializa dos cargas simultáneas (la segunda ve la superposición); el índice único parcial impide liquidar
 * un servicio dos veces.
 */
export async function cargarLiquidacion(db: Database, actorId: string, organizacionId: string, seleccion: SeleccionLiquidacion) {
  exigirIds(seleccion.sedeId, seleccion.profesionalId);
  return conReintento(() => db.$transaction(async tx => {
    await exigirEnSede(tx, actorId, organizacionId, seleccion.sedeId, "liquidacion:cargar");
    const sel = periodo(seleccion, await hoyEnSede(tx, seleccion.sedeId));
    await exigirArranque(tx, sel);
    const profesional = await profesionalDe(tx, organizacionId, sel.profesionalId);
    await bloquearLiquidacionesDe(tx, sel.sedeId, [sel.profesionalId]);
    const { propuesta, previas, descuento, sueldo, semanal, horas, minimo, abiertas, ajuste, generado } = await calcular(tx, organizacionId, sel);
    const pisada = previas.find(p => periodosSeSuperponen(p, sel));
    if (pisada) throw new DatosInvalidos(`Se pisa con la liquidación del ${fechaCorta(pisada.desde)} al ${fechaCorta(pisada.hasta)}: elegí fechas desde el ${fechaCorta(diaSiguiente(previas[0]!.hasta))}`);
    if (abiertas.length) throw new DatosInvalidos(`Hay ${abiertas.length === 1 ? "una presencia" : `${abiertas.length} presencias`} sin salida en el período (${abiertas.map(a => fechaCorta(a.fecha)).join(", ")}): corregí la salida antes de cargar`);
    if (!propuesta.lineas.length && !sueldo.length && !semanal.length && !horas.length && !minimo.some(l => l.base > 0n || l.monto !== 0n) && !ajuste) throw new DatosInvalidos("No hay nada para liquidar en ese período: ni servicios cobrados, ni sueldo, ni horas");
    if (generado < 0n) throw new DatosInvalidos("Los descuentos superan lo generado en el período: revisá el ajuste o liquidá un período más largo");
    const liq = await tx.liquidacionComision.create({
      data: { organizacionId, sedeId: sel.sedeId, profesionalId: sel.profesionalId, desde: fechaDb(sel.desde), hasta: fechaDb(sel.hasta), total: importe(generado - descuento.descontado), cargadaPorId: actorId },
      select: { id: true },
    });
    await tx.lineaLiquidacion.createMany({ data: [
      ...propuesta.lineas.map(l => ({
        organizacionId, liquidacionId: liq.id, ventaItemId: l.ventaItemId, correccionId: l.correccionId ?? null, tipo: l.tipo, base: importe(l.base), porcentaje: porcentajeDecimal(l.porcentaje), monto: importe(l.monto),
      })),
      ...sueldo.map(l => ({ organizacionId, liquidacionId: liq.id, tipo: "SUELDO" as const, base: importe(l.base), porcentaje: null, monto: importe(l.monto), desde: fechaDb(l.desde), hasta: fechaDb(l.hasta), cantidad: l.dias })),
      ...horas.map(l => ({ organizacionId, liquidacionId: liq.id, tipo: "HORAS" as const, base: importe(l.base), porcentaje: null, monto: importe(l.monto), desde: fechaDb(l.fecha), hasta: fechaDb(l.fecha), cantidad: l.minutos, motivo: l.nota })),
      ...semanal.map(l => ({ organizacionId, liquidacionId: liq.id, tipo: "SUELDO_SEMANAL" as const, base: importe(l.base), porcentaje: null, monto: importe(l.monto), desde: fechaDb(l.desde), hasta: fechaDb(l.hasta), cantidad: l.dias })),
      ...minimo.map(l => ({ organizacionId, liquidacionId: liq.id, tipo: "MINIMO" as const, base: importe(l.base), porcentaje: null, monto: importe(l.monto), desde: fechaDb(l.desde), hasta: fechaDb(l.hasta), cantidad: l.faltan, motivo: l.nota })),
      ...ajuste ? [{ organizacionId, liquidacionId: liq.id, tipo: "AJUSTE_MANUAL" as const, base: importe(ajuste.monto < 0n ? -ajuste.monto : ajuste.monto), porcentaje: null, monto: importe(ajuste.monto), motivo: ajuste.motivo }] : [],
      ...descuento.lineas.map(l => ({ organizacionId, liquidacionId: liq.id, adelantoId: l.adelantoId, tipo: "ADELANTO" as const, base: importe(l.base), porcentaje: null, monto: importe(l.monto) })),
    ] });
    await auditar(tx, organizacionId, actorId, "comision.liquidacion.cargar", "LiquidacionComision", liq.id, {
      profesional: nombreCompleto(profesional), sedeId: sel.sedeId, desde: sel.desde, hasta: sel.hasta, total: importe(propuesta.total), servicios: propuesta.comisiones.servicios, ajustes: propuesta.ajustes.servicios,
      adelantos: importe(descuento.descontado), sueldo: importe(sueldo.reduce((s, l) => s + l.monto, 0n)), horas: importe(horas.reduce((s, l) => s + l.monto, 0n)),
      sueldoSemanal: importe(semanal.reduce((s, l) => s + l.monto, 0n)), minimo: minimo.map(l => ({ desde: l.desde, hasta: l.hasta, minimo: importe(l.base), comisiones: importe(l.comisiones), monto: importe(l.monto) })),
      ajusteManual: ajuste ? { monto: importe(ajuste.monto), motivo: ajuste.motivo } : null,
    });
    return { id: liq.id, total: importe(generado - descuento.descontado) };
  }));
}

// ─── Saldo a cobrar (doc 55) ──────────────────────────────────────────────────

/**
 * Lo que se le debe hoy a la persona en la sede, con el mismo cálculo que la liquidación: lo generado desde el día
 * siguiente a la última (o, si nunca se le liquidó, desde el arranque de la sede o, sin arranque, el primero del mes)
 * hasta hoy, menos los adelantos confirmados. Aparte, lo que ya está en una liquidación sin pagar. No autoriza.
 */
export async function saldoEnSede(db: Cliente, organizacionId: string, profesionalId: string, sedeId: string) {
  const [hoy, { arranque }] = await Promise.all([hoyEnSede(db, sedeId), reglasLiquidacion(db, sedeId)]);
  const sinPagar = await db.liquidacionComision.findMany({ where: { organizacionId, sedeId, profesionalId, estado: { in: ["PENDIENTE", "APROBADA"] } }, select: { total: true } });
  const ultima = await db.liquidacionComision.findFirst({ where: { organizacionId, sedeId, profesionalId, estado: { not: "RECHAZADA" } }, orderBy: { hasta: "desc" }, select: { hasta: true } });
  // Hasta un trimestre atrás, el máximo de una liquidación. Si la última llega a hoy, el tramo es solo hoy: lo ya
  // liquidado no se repite (el sueldo y las horas de hoy ya están en ella, así que no se suman).
  const tope = fechaDb(hoy); tope.setUTCDate(tope.getUTCDate() - (MAX_DIAS_PERIODO - 1));
  const siguiente = ultima ? diaSiguiente(fechaTexto(ultima.hasta)) : arranque ?? `${hoy.slice(0, 8)}01`;
  // La sede todavía no arrancó a liquidar por sistema: no hay saldo que mostrar.
  const sinArrancar = !!arranque && arranque > hoy && !ultima;
  const liquidadoHoy = siguiente > hoy;
  const desde = liquidadoHoy ? hoy : siguiente > fechaTexto(tope) ? siguiente : fechaTexto(tope);
  const c = await calcular(db, organizacionId, { sedeId, profesionalId, desde, hasta: hoy });
  const suma = (l: readonly { monto: bigint }[]) => l.reduce((s, x) => s + x.monto, 0n);
  const sueldo = liquidadoHoy ? 0n : suma(c.sueldo) + suma(c.semanal), horas = liquidadoHoy ? 0n : suma(c.horas);
  const nada = { servicios: 0, monto: 0n };
  const { comisiones, ajustes, pendientes } = sinArrancar ? { comisiones: nada, ajustes: nada, pendientes: { servicios: 0, comision: 0n } } : c.propuesta;
  const minimo = sinArrancar ? 0n : suma(c.minimo);
  const generado = comisiones.monto + ajustes.monto + sueldo + horas + minimo;
  const adelantos = await adelantosConSaldo(db, organizacionId, { profesionalId, sedeId });
  const porDescontar = adelantos.filter(a => a.estado === "CONFIRMADO").reduce((s, a) => s + a.saldo, 0n);
  const sinConfirmar = adelantos.filter(a => a.estado !== "CONFIRMADO").reduce((s, a) => s + a.saldo, 0n);
  return {
    sedeId, desde, hasta: hoy,
    comisiones, ajustes, pendientes,
    /** Lo que falta para llegar al mínimo garantizado (doc 62); de la semana en curso cuenta los días hasta hoy. */
    minimo,
    sueldo, horas, minutos: liquidadoHoy ? 0 : c.horas.reduce((s, h) => s + h.minutos, 0), presenciasSinSalida: c.abiertas.length,
    generado, porDescontar, sinConfirmar,
    /** Lo que cobraría hoy: nunca menos de 0; lo que no entra de los adelantos queda para la próxima. */
    aCobrar: generado > porDescontar ? generado - porDescontar : 0n,
    enLiquidacion: { cantidad: sinPagar.length, monto: sinPagar.reduce((s, l) => s + centavos(l.total), 0n) },
  };
}

/** El saldo de quien entra con su usuario, en cada una de sus sedes activas. null: sin ficha vinculada. */
export async function miSaldo(db: Database, actorId: string, organizacionId: string) {
  const propia = await profesionalPropia(db, actorId, organizacionId);
  if (!propia) return null;
  const sedes = await db.profesionalSede.findMany({ where: { organizacionId, profesionalId: propia.id, activo: true, sede: { activo: true } }, orderBy: { sede: { nombre: "asc" } }, select: { sede: { select: { id: true, nombre: true } } } });
  const porSede = await Promise.all(sedes.map(async ({ sede }) => ({ sede: sede.nombre, ...await saldoEnSede(db, organizacionId, propia.id, sede.id) })));
  return {
    porSede,
    aCobrar: porSede.reduce((s, x) => s + x.aCobrar, 0n),
    enLiquidacion: porSede.reduce((s, x) => s + x.enLiquidacion.monto, 0n),
  };
}

// ─── Aprobación, rechazo y pago ────────────────────────────────────────────────

async function bloquear(tx: Tx, organizacionId: string, id: string) {
  exigirIds(id);
  const [fila] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM "LiquidacionComision" WHERE id = ${id}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  if (!fila) throw new AccesoDenegado();
  return tx.liquidacionComision.findUniqueOrThrow({ where: { id }, include: { profesional: { select: { nombre: true, apellido: true } } } });
}

/** La categoría «Comisiones» de la organización: se crea la primera vez. Si alguien la desactivó, se avisa. */
export async function categoriaComisiones(tx: Tx, organizacionId: string) {
  const existente = await tx.categoriaGasto.findFirst({ where: { organizacionId, sedeId: null, nombre: CATEGORIA_COMISIONES }, select: { id: true, activo: true } });
  if (existente && !existente.activo) throw new DatosInvalidos(`La categoría de gastos «${CATEGORIA_COMISIONES}» está inactiva: activala en Gastos › Categorías`);
  return existente?.id ?? (await tx.categoriaGasto.create({ data: { organizacionId, sedeId: null, nombre: CATEGORIA_COMISIONES, rubro: "PERSONAL" }, select: { id: true } })).id;
}

/** El dueño aprueba una liquidación pendiente: queda lista para pagar. */
export async function aprobarLiquidacion(db: Database, actorId: string, organizacionId: string, liquidacionId: string) {
  return db.$transaction(async tx => {
    const l = await bloquear(tx, organizacionId, liquidacionId);
    await exigirEnSede(tx, actorId, organizacionId, l.sedeId, "liquidacion:aprobar");
    if (l.estado !== "PENDIENTE") throw new DatosInvalidos(l.estado === "RECHAZADA" ? "La liquidación está rechazada" : "La liquidación ya está aprobada");
    await tx.liquidacionComision.update({ where: { id: l.id }, data: { estado: "APROBADA", aprobadaEn: new Date(), aprobadaPorId: actorId } });
    await auditar(tx, organizacionId, actorId, "comision.liquidacion.aprobar", "LiquidacionComision", l.id, { total: l.total.toFixed(2) });
  });
}

/**
 * El dueño rechaza una liquidación sin pagar (pendiente o aprobada), con motivo: sus servicios vuelven a quedar
 * libres y la administración la carga de nuevo corregida.
 */
export async function rechazarLiquidacion(db: Database, actorId: string, organizacionId: string, liquidacionId: string, motivo: string) {
  const m = validarMotivoRechazoLiquidacion(motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  return db.$transaction(async tx => {
    const l = await bloquear(tx, organizacionId, liquidacionId);
    await exigirEnSede(tx, actorId, organizacionId, l.sedeId, "liquidacion:aprobar");
    if (l.estado === "PAGADA") throw new DatosInvalidos("Una liquidación pagada no se rechaza: anulá su gasto y registrá la corrección en la próxima");
    if (l.estado === "RECHAZADA") throw new DatosInvalidos("La liquidación ya está rechazada");
    if (await pagadoDe(tx, l.id) > 0n) throw new DatosInvalidos("La liquidación ya tiene pagos: anulá sus gastos antes de rechazarla");
    await tx.liquidacionComision.update({ where: { id: l.id }, data: { estado: "RECHAZADA", rechazadaEn: new Date(), rechazadaPorId: actorId, motivoRechazo: m.motivo } });
    await tx.lineaLiquidacion.updateMany({ where: { liquidacionId: l.id, vigente: true }, data: { vigente: false } });
    await auditar(tx, organizacionId, actorId, "comision.liquidacion.rechazar", "LiquidacionComision", l.id, { motivo: m.motivo, estadoAnterior: l.estado });
  });
}

/** Lo ya pagado de una liquidación: los pagos cuyo gasto no se anuló. */
async function pagadoDe(tx: Tx, liquidacionId: string) {
  const s = await tx.pagoLiquidacion.aggregate({ where: { liquidacionId, gasto: { reverso: null } }, _sum: { monto: true } });
  return s._sum.monto ? centavos(s._sum.monto) : 0n;
}

/**
 * El dueño o la administración de la sede (doc 62) paga una liquidación aprobada, entera o en partes y desde distintas
 * cajas (doc 66). Cada pago registra su gasto «Comisiones» en la sede, con el medio y la caja elegidos; en efectivo de
 * recepción sale de la caja abierta. Queda PAGADA al completar el total, que nunca se supera, y ahí deja el recibo para
 * que lo firme la persona (doc 60). Con total 0 (todo cubierto por adelantos) no hay gasto.
 */
export async function pagarLiquidacion(db: Database, actorId: string, organizacionId: string, liquidacionId: string, pago: { medioPago: string; desdeCaja?: boolean; cuentaId?: string | null; monto?: string | null }) {
  if (!(MEDIOS_PAGO_GASTO as readonly string[]).includes(pago.medioPago)) throw new DatosInvalidos("Elegí con qué medio se pagó");
  return conReintento(() => db.$transaction(async tx => {
    const l = await bloquear(tx, organizacionId, liquidacionId);
    await exigirEnSede(tx, actorId, organizacionId, l.sedeId, "liquidacion:pagar");
    if (l.estado !== "APROBADA") throw new DatosInvalidos({ PENDIENTE: "Primero hay que aprobarla", PAGADA: "La liquidación ya está pagada", RECHAZADA: "La liquidación está rechazada" }[l.estado]);
    const total = centavos(l.total), saldo = total - await pagadoDe(tx, l.id);
    const texto = (pago.monto ?? "").trim(), monto = texto ? aCentavos(texto) : saldo;
    if (monto === null || (total > 0n && monto <= 0n)) throw new DatosInvalidos("Monto inválido: mayor a cero, con hasta 2 decimales");
    if (monto > saldo) throw new DatosInvalidos(`El pago supera lo que falta: ${formatoPesos(saldo)}`);
    let gastoId: string | null = null;
    if (total > 0n) {
      const gasto = await registrarGastoEn(tx, actorId, organizacionId, {
        sedeId: l.sedeId, categoriaId: await categoriaComisiones(tx, organizacionId), fecha: await hoyEnSede(tx, l.sedeId), monto: importe(monto), medioPago: pago.medioPago,
        descripcion: `Comisiones de ${nombreCompleto(l.profesional)} · ${fechaCorta(fechaTexto(l.desde))} al ${fechaCorta(fechaTexto(l.hasta))}${monto < total ? " (pago parcial)" : ""}`,
        comprobante: `Liquidación ${l.id.slice(0, 8)}`, desdeCaja: pago.desdeCaja, cuentaId: pago.cuentaId,
      });
      gastoId = gasto.id;
      await tx.pagoLiquidacion.create({ data: { organizacionId, sedeId: l.sedeId, liquidacionId: l.id, monto: importe(monto), medioPago: pago.medioPago as MedioPagoGasto, cuentaId: pago.cuentaId ?? null, gastoId, registradoPorId: actorId } });
    }
    const falta = saldo - monto;
    await auditar(tx, organizacionId, actorId, "comision.liquidacion.pagar", "LiquidacionComision", l.id, { medioPago: pago.medioPago, gastoId, monto: importe(monto), falta: importe(falta), total: l.total.toFixed(2) });
    if (falta > 0n) return { gastoId, reciboId: null, falta };
    await tx.liquidacionComision.update({ where: { id: l.id }, data: { estado: "PAGADA", pagadaEn: new Date(), pagadaPorId: actorId, medioPago: pago.medioPago as MedioPagoGasto, gastoId } });
    const [d, org] = [await obtenerLiquidacion(tx, actorId, organizacionId, l.id), await tx.organizacion.findUniqueOrThrow({ where: { id: organizacionId }, select: { nombre: true } })];
    const medios = new Set(d.pagos.map(p => p.medioPago));
    const recibo = await tx.reciboStaff.create({
      data: {
        organizacionId, sedeId: l.sedeId, profesionalId: l.profesionalId, tipo: "PAGO", liquidacionId: l.id,
        contenido: contenidoReciboPago({ organizacion: org.nombre, sede: d.sede, nombre: d.profesional.nombre, desde: d.desde, hasta: d.hasta, pagadoEl: await hoyEnSede(tx, l.sedeId),
          // Con varios medios, cuánto con cada uno.
          medioPago: medios.size > 1 ? [...medios].map(x => `${TIPO_MEDIO_ETIQUETA[x]} ${formatoPesos(d.pagos.filter(p => p.medioPago === x).reduce((s, p) => s + p.monto, 0n))}`).join(" + ") : pago.medioPago,
          total: d.total, lineas: d.lineas }),
      }, select: { id: true },
    });
    return { gastoId, reciboId: recibo.id, falta };
  }));
}

// ─── Lectura ──────────────────────────────────────────────────────────────────

export type EstadoLiquidacion = "PENDIENTE" | "APROBADA" | "PAGADA" | "RECHAZADA";
const resumenLiquidacion = (l: Prisma.LiquidacionComisionGetPayload<{ select: typeof selResumen }>) => ({
  id: l.id, sedeId: l.sedeId, sede: l.sede.nombre, profesional: { id: l.profesional.id, nombre: nombreCompleto(l.profesional) },
  desde: fechaTexto(l.desde), hasta: fechaTexto(l.hasta), estado: l.estado as EstadoLiquidacion, total: centavos(l.total),
  cargadaEn: l.createdAt, aprobadaEn: l.aprobadaEn, pagadaEn: l.pagadaEn, medioPago: l.medioPago,
  /** El recibo que firma la persona (doc 60). null: sin pagar, o pagada antes de que existieran. */
  recibo: l.recibo && { id: l.recibo.id, estado: estadoRecibo(l.recibo) },
  /** Los pagos que valen (doc 66): uno con su gasto anulado no cuenta mientras la liquidación siga sin pagar. */
  pagado: l.pagos.reduce((s, p) => s + centavos(p.monto), 0n),
  pagos: l.pagos.map(p => ({ monto: centavos(p.monto), medioPago: p.medioPago, caja: p.cuenta?.nombre ?? (p.gasto.movimientoCaja ? "Recepción" : null), en: p.createdAt })),
});
const selResumen = { id: true, sedeId: true, desde: true, hasta: true, estado: true, total: true, createdAt: true, aprobadaEn: true, pagadaEn: true, medioPago: true, sede: { select: { nombre: true } }, profesional: { select: { id: true, nombre: true, apellido: true } }, recibo: { select: { id: true, firma: { select: { tipo: true } }, observaciones: { take: 1, select: { id: true } } } }, pagos: { where: { gasto: { reverso: null } }, orderBy: { createdAt: "asc" }, select: { monto: true, medioPago: true, createdAt: true, cuenta: { select: { nombre: true } }, gasto: { select: { movimientoCaja: { select: { id: true } } } } } } } satisfies Prisma.LiquidacionComisionSelect;

/**
 * Liquidaciones, de la más reciente a la más vieja. La administración: las de una sede (y, si indica, de una
 * profesional). La profesional (sin `sedeId`): las suyas ya aprobadas o pagadas, de todas las sedes.
 */
export async function listarLiquidaciones(db: Database, actorId: string, organizacionId: string, filtro: { sedeId?: string | null; profesionalId?: string | null } = {}) {
  exigirIds(filtro.sedeId ?? null, filtro.profesionalId ?? null);
  let where: Prisma.LiquidacionComisionWhereInput;
  if (filtro.sedeId) {
    await exigirEnSede(db, actorId, organizacionId, filtro.sedeId, "comision:configurar");
    where = { organizacionId, sedeId: filtro.sedeId, ...filtro.profesionalId ? { profesionalId: filtro.profesionalId } : {} };
  } else {
    const propia = await profesionalPropia(db, actorId, organizacionId);
    if (!propia || (filtro.profesionalId && filtro.profesionalId !== propia.id)) throw new AccesoDenegado();
    where = { organizacionId, profesionalId: propia.id, estado: { in: ["APROBADA", "PAGADA"] } };
  }
  const filas = await db.liquidacionComision.findMany({ where, orderBy: [{ hasta: "desc" }, { createdAt: "desc" }], take: 100, select: selResumen });
  return filas.map(resumenLiquidacion);
}

/** Una liquidación con sus líneas. La ve la administración de su sede o la propia profesional (sin abrir ventas). */
export async function obtenerLiquidacion(db: Cliente, actorId: string, organizacionId: string, liquidacionId: string) {
  exigirIds(liquidacionId);
  const l = await db.liquidacionComision.findFirst({
    where: { id: liquidacionId, organizacionId },
    // Las líneas que tuvo: las vigentes, o todas si la liquidación se rechazó (para ver qué se había cargado).
    select: { ...selResumen, motivoRechazo: true, rechazadaEn: true, cargadaPorId: true, aprobadaPorId: true, rechazadaPorId: true, gastoId: true, lineas: { orderBy: { createdAt: "asc" }, select: { ventaItemId: true, correccionId: true, tipo: true, base: true, porcentaje: true, monto: true, desde: true, hasta: true, cantidad: true, motivo: true, adelanto: { select: { fecha: true, motivo: true } } } } },
  });
  if (!l) throw new AccesoDenegado();
  const admin = await puedeEnSede(db, actorId, organizacionId, l.sedeId, "comision:configurar");
  if (!admin) {
    const propia = await profesionalPropia(db, actorId, organizacionId);
    if (!propia || propia.id !== l.profesional.id || !["APROBADA", "PAGADA"].includes(l.estado)) throw new AccesoDenegado();
  }
  const [aprueba, paga] = admin
    ? await Promise.all([puedeEnSede(db, actorId, organizacionId, l.sedeId, "liquidacion:aprobar"), puedeEnSede(db, actorId, organizacionId, l.sedeId, "liquidacion:pagar")])
    : [false, false];
  // Quién la cargó, aprobó y rechazó: solo para la administración.
  const ids = admin ? [l.cargadaPorId, l.aprobadaPorId, l.rechazadaPorId].filter((x): x is string => !!x) : [];
  const nombres = new Map((await db.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nombre: true } })).map(u => [u.id, u.nombre]));
  const quien = (id: string | null) => id ? nombres.get(id) ?? null : null;
  const detalle = await detalleServicios(db, l.lineas.flatMap(x => x.ventaItemId ? [x.ventaItemId] : []));
  const orden = { SUELDO: 0, SUELDO_SEMANAL: 0, HORAS: 1, MINIMO: 2, COMISION: 3, AJUSTE: 4, AJUSTE_MANUAL: 5, ADELANTO: 6 } as const;
  const NOMBRE_TRAMO = { SUELDO: "Sueldo", SUELDO_SEMANAL: "Sueldo semanal", HORAS: "Horas", MINIMO: "Mínimo garantizado" } as const;
  type Corregido = ReturnType<typeof correccionesDeLinea>;
  const sinCorreccion: Corregido = { recibido: null, reemplazo: null };
  const extra = { hasta: null as string | null, cantidad: null as number | null, ...sinCorreccion };
  const lineas = l.lineas.map(x => {
    if (x.tipo === "ADELANTO") {
      // Un adelanto: la fecha en que se entregó y su motivo.
      return { tipo: x.tipo, base: centavos(x.base), porcentaje: null, monto: centavos(x.monto), fecha: fechaTexto(x.adelanto!.fecha), servicio: "Adelanto", clienta: x.adelanto!.motivo ?? "", ventaAnulada: false, ventaId: null, ...extra };
    }
    if (x.tipo === "SUELDO" || x.tipo === "SUELDO_SEMANAL" || x.tipo === "HORAS" || x.tipo === "MINIMO") {
      // Un tramo de sueldo (días), un día por hora (minutos) o el mínimo de una semana: base = sueldo, tarifa o mínimo.
      // `clienta` lleva la nota: la cuenta del mínimo o la llegada tarde.
      return { tipo: x.tipo, base: centavos(x.base), porcentaje: null, monto: centavos(x.monto), fecha: fechaTexto(x.desde!), servicio: NOMBRE_TRAMO[x.tipo], clienta: x.motivo ?? "", ventaAnulada: false, ventaId: null, hasta: fechaTexto(x.hasta!), cantidad: x.cantidad, ...sinCorreccion };
    }
    if (x.tipo === "AJUSTE_MANUAL") {
      return { tipo: x.tipo, base: centavos(x.base), porcentaje: null, monto: centavos(x.monto), fecha: fechaTexto(l.hasta), servicio: x.monto.isNegative() ? "Descuento" : "Premio", clienta: x.motivo ?? "", ventaAnulada: false, ventaId: null, ...extra };
    }
    const d = detalle.get(x.ventaItemId!)!;
    return {
      tipo: x.tipo, base: centavos(x.base), porcentaje: x.porcentaje === null ? null : desdePorcentajeDecimal(x.porcentaje.toFixed(2)), monto: centavos(x.monto),
      fecha: d.fecha, servicio: d.servicio, clienta: d.clienta, ventaAnulada: d.ventaAnulada,
      // El detalle de la venta es de la administración; la profesional no lo abre.
      ventaId: admin ? d.ventaId : null, ...extra, ...correccionesDeLinea(d.correcciones, x.correccionId),
    };
  }).sort((a, b) => a.tipo === b.tipo ? a.fecha.localeCompare(b.fecha) : orden[a.tipo] - orden[b.tipo]);
  // Para el dueño al aprobar: los adelantos de esa persona en la sede que todavía no confirmó (no se descontaron).
  const enEspera = admin && l.estado === "PENDIENTE"
    ? (await adelantosConSaldo(db, organizacionId, { profesionalId: l.profesional.id, sedeId: l.sedeId, estados: ["PENDIENTE", "NO_RECIBIDO"] })).filter(a => a.saldo > 0n)
    : [];
  return {
    ...resumenLiquidacion(l), motivoRechazo: l.motivoRechazo, rechazadaEn: l.rechazadaEn, gastoId: admin ? l.gastoId : null, lineas,
    cargadaPor: quien(l.cargadaPorId), aprobadaPor: quien(l.aprobadaPorId), rechazadaPor: quien(l.rechazadaPorId),
    comisiones: lineas.filter(x => x.tipo === "COMISION").reduce((s, x) => s + x.monto, 0n),
    ajustes: lineas.filter(x => x.tipo === "AJUSTE").reduce((s, x) => s + x.monto, 0n),
    adelantos: lineas.filter(x => x.tipo === "ADELANTO").reduce((s, x) => s + x.monto, 0n),
    minimo: lineas.filter(x => x.tipo === "MINIMO").reduce((s, x) => s + x.monto, 0n),
    sueldo: lineas.filter(x => x.tipo === "SUELDO" || x.tipo === "SUELDO_SEMANAL").reduce((s, x) => s + x.monto, 0n),
    horas: lineas.filter(x => x.tipo === "HORAS").reduce((s, x) => s + x.monto, 0n),
    ajusteManual: lineas.filter(x => x.tipo === "AJUSTE_MANUAL").reduce((s, x) => s + x.monto, 0n),
    adelantosEnEspera: enEspera,
    puede: {
      aprobar: aprueba && l.estado === "PENDIENTE", rechazar: aprueba && (l.estado === "PENDIENTE" || (l.estado === "APROBADA" && !l.pagos.length)),
      pagar: paga && l.estado === "APROBADA", verVentas: admin,
    },
  };
}

/**
 * La bandeja (doc 42): las liquidaciones pendientes de aprobar de las sedes donde aprueba (el dueño) y las aprobadas
 * sin pagar de las sedes donde paga (también la administración, doc 62), de la más vieja a la más nueva. null si no
 * aprueba ni paga en ninguna sede.
 */
export async function bandejaLiquidaciones(db: Database, actorId: string, organizacionId: string) {
  const [{ ids: aprueba }, { ids: paga }] = await Promise.all([sedesConPermiso(db, actorId, organizacionId, "liquidacion:aprobar"), sedesConPermiso(db, actorId, organizacionId, "liquidacion:pagar")]);
  if (!aprueba.size && !paga.size) return null;
  const filas = await db.liquidacionComision.findMany({
    where: { organizacionId, OR: [{ sedeId: { in: [...aprueba] }, estado: "PENDIENTE" }, { sedeId: { in: [...paga] }, estado: "APROBADA" }] },
    orderBy: [{ createdAt: "asc" }], take: 200, select: selResumen,
  });
  const lista = filas.map(resumenLiquidacion);
  return { paraAprobar: lista.filter(l => l.estado === "PENDIENTE"), sinPagar: lista.filter(l => l.estado === "APROBADA") };
}

// L03 · Reportes de una sede para un período de fechas locales. Ver docs/30-reportes.md.
// Solo lectura. Cada sección declara su fecha de corte: ventas por fecha de venta, cobros por fecha del
// cobro, turnos por el inicio del primer servicio, base comisionable por la fecha en que la venta quedó
// cobrada completa. Dinero en centavos (bigint); nunca Number.
//
// Por universo (doc 31, etapa 5): con `filtro.universo`, y si la sede ofrece servicios de los dos, cada
// sección se limita a ese universo con la regla escrita en docs/30-reportes.md («Por universo»). Lo que es
// de la venta completa (ticket promedio y cobros) no se puede partir y no se calcula. Sin universo, todo
// queda exactamente como antes.
import { AccesoDenegado, cubreSede, tienePermiso } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { UNIVERSOS, esUniverso, type Universo } from "@nailnet/domain/catalogo";
import { aIntervalos, aperturaDelDia, jornadaDelDia, ocupacionDelDia, type Intervalo } from "@nailnet/domain/disponibilidad";
import { sumarDias, validarPeriodo } from "@nailnet/domain/gastos";
import { minutosEnVentana, porcentaje, promedio, prorratearDescuento } from "@nailnet/domain/reportes";
import { ABREVIATURAS, desdeDecimal } from "@nailnet/domain/stock";
import type { MedioCobro } from "@nailnet/domain/ventas";
import type { Database } from "./client.ts";
import { DatosInvalidos, asignacionesActor, exigirIds, mapaSedes } from "./access.ts";
import { conCorrecciones, type Correccion } from "./asignacion-venta.ts";
import { centavos } from "./caja.ts";
import { semanal } from "./disponibilidad.ts";

const MARGEN = 4 * 3_600_000;
const nombre = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");
const sumar = <K>(m: Map<K, bigint>, k: K, v: bigint) => m.set(k, (m.get(k) ?? 0n) + v);

type FiltroReporte = { sedeId: string; desde: string; hasta: string; universo?: Universo | null };
/** Sin universo pedido, el reporte es el de toda la sede: trae los cobros y los productos. */
type ReporteCompleto = Omit<ReporteSede, "universo" | "cobros" | "ventas" | "operacion"> & {
  universo: null; cobros: NonNullable<ReporteSede["cobros"]>; ventas: Omit<ReporteSede["ventas"], "productos"> & { productos: bigint };
  operacion: NonNullable<ReporteSede["operacion"]>;
};

export function reporteSede(db: Database, actorId: string, organizacionId: string, filtro: FiltroReporte & { universo?: null }, ahora?: Date): Promise<ReporteCompleto>;
export function reporteSede(db: Database, actorId: string, organizacionId: string, filtro: FiltroReporte, ahora?: Date): Promise<ReporteSede>;
export function reporteSede(db: Database, actorId: string, organizacionId: string, filtro: FiltroReporte, ahora = new Date()) {
  return armarReporte(db, actorId, organizacionId, filtro, ahora);
}

async function armarReporte(db: Database, actorId: string, organizacionId: string, filtro: FiltroReporte, ahora: Date) {
  exigirIds(filtro.sedeId);
  const error = validarPeriodo(filtro.desde, filtro.hasta);
  if (error) throw new DatosInvalidos(error);
  if (filtro.universo != null && !esUniverso(filtro.universo)) throw new DatosInvalidos("Universo inválido: Manos y pies o Tratamientos");
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const franquiciadoDe = await mapaSedes(db, organizacionId);
  if (!actor.some(a => tienePermiso(a, "reporte:leer") && cubreSede(a, filtro.sedeId, franquiciadoDe))) throw new AccesoDenegado();
  const sede = await db.sede.findFirstOrThrow({ where: { id: filtro.sedeId, organizacionId }, select: { id: true, nombre: true, timezone: true } });
  const { desde, hasta } = filtro;
  const periodo = { gte: aUtc(desde, 0, sede.timezone), lt: aUtc(sumarDias(hasta, 1), 0, sede.timezone) };
  const base = { organizacionId, sedeId: sede.id };
  // Universos activos: los que tienen algún servicio habilitado en la sede. Con uno solo no hay nada que
  // separar (como en el tablero) y el pedido se ignora: `universo` dice qué se aplicó de verdad.
  const habilitados = await db.servicioSede.findMany({
    where: { ...base, habilitado: true, servicio: { activo: true } },
    select: { servicio: { select: { id: true, skills: { select: { skillId: true } }, categoria: { select: { universo: true } } } } },
  });
  const universos = UNIVERSOS.filter(x => habilitados.some(s => s.servicio.categoria.universo === x));
  const universo = filtro.universo && universos.length > 1 ? filtro.universo : null;
  const alcance: Alcance = { universo, fuera: universo ? await profesionalesFuera(db, base, habilitados, universo) : new Set() };

  return {
    sede, desde, hasta, universo, universos,
    ventas: await ventas(db, base, desde, hasta, universo),
    // Los cobros son de la venta completa: no se pueden partir entre universos.
    cobros: universo ? null : await cobros(db, base, periodo),
    turnos: await turnos(db, base, periodo, universo),
    ocupacion: await ocupacion(db, base, desde, hasta, sede.timezone, ahora, alcance),
    clientes: await clientes(db, base, periodo, universo),
    comisiones: await comisiones(db, base, periodo, universo),
    recepcion: await recepcion(db, base, periodo, ahora, alcance),
    // Segunda parte de L03 (2026-12-07): caja, gastos y stock son de toda la sede, no se separan por universo.
    operacion: universo ? null : {
      caja: await caja(db, base, periodo, sede.timezone),
      gastos: await gastos(db, base, desde, hasta),
      stock: await stock(db, base, desde, hasta, periodo),
    },
  };
}
export type ReporteSede = Awaited<ReturnType<typeof armarReporte>>;
type Base = { organizacionId: string; sedeId: string };
/** `fuera`: profesionales de la sede que no son del universo elegido (vacío sin universo). */
type Alcance = { universo: Universo | null; fuera: Set<string> };

/**
 * Misma regla que el tablero (doc 31): una profesional es del universo si hace algún servicio suyo
 * habilitado en la sede (con todas sus habilidades); sin servicios, es de los dos. Se miran todas las que
 * pasaron por la sede, también las dadas de baja, porque el período puede ser pasado. Devuelve las que
 * quedan fuera: una profesional que ya no está vinculada a la sede no figura y cuenta en los dos.
 */
async function profesionalesFuera(db: Database, base: Base, habilitados: { servicio: { id: string; skills: { skillId: string }[]; categoria: { universo: Universo } } }[], universo: Universo) {
  const profesionales = await db.profesional.findMany({
    where: { organizacionId: base.organizacionId, sedes: { some: { sedeId: base.sedeId } } },
    select: { id: true, servicios: { select: { servicioId: true } }, skills: { select: { skillId: true } } },
  });
  const fuera = new Set<string>();
  for (const p of profesionales) {
    const hace = habilitados.filter(({ servicio: s }) => p.servicios.some(x => x.servicioId === s.id) && s.skills.every(k => p.skills.some(x => x.skillId === k.skillId)));
    if (hace.length && !hace.some(s => s.servicio.categoria.universo === universo)) fuera.add(p.id);
  }
  return fuera;
}

/** Un ítem cuenta en el universo si es un servicio de una categoría de ese universo. */
const enUniverso = (universo: Universo | null) => (item: { servicio: { categoria: { universo: Universo } } | null }) =>
  !universo || item.servicio?.categoria.universo === universo;
/** Filtro de reservas: alguna con un servicio del universo. Sin universo no agrega nada. */
const conServicioDe = (universo: Universo | null) => (universo ? [{ items: { some: { servicio: { categoria: { universo } } } } }] : []);

// ─── Ventas: por fecha de venta, netas de descuento ───────────────────────────

const conItems = { items: { orderBy: { posicion: "asc" }, include: { servicio: { select: { nombre: true, categoria: { select: { universo: true } } } }, profesional: { select: { nombre: true, apellido: true } }, correcciones: conCorrecciones } } } as const;
/** Quién hizo el servicio: el de la venta o el de su última corrección (doc 57). */
const quienLoHizo = (item: { profesionalId: string | null; profesional: { nombre: string; apellido: string | null } | null; correcciones: readonly Correccion[] }) => {
  const p = item.correcciones.at(-1)?.aProfesional;
  return { id: p?.id ?? item.profesionalId!, nombre: p ? nombre(p) : item.profesional ? nombre(item.profesional) : "—" };
};

/** Líneas de una venta con su parte del descuento ya restada. */
function lineasNetas<T extends { subtotal: Parameters<typeof centavos>[0] }>(v: { descuento: Parameters<typeof centavos>[0]; items: T[] }) {
  const brutos = v.items.map(i => centavos(i.subtotal));
  const descuentos = prorratearDescuento(brutos, centavos(v.descuento));
  return v.items.map((item, k) => ({ item, bruto: brutos[k]!, descuento: descuentos[k]!, neto: brutos[k]! - descuentos[k]! }));
}

/** Lo vendido en el período. No autoriza: quien llama ya verificó el permiso (también lo usa el estado de resultados, doc 70). */
export async function ventas(db: Database, base: Base, desde: string, hasta: string, universo: Universo | null) {
  const todas = await db.venta.findMany({ where: { ...base, fecha: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) } }, include: conItems });
  // Con universo: el descuento se prorratea sobre la venta completa, como siempre, y después se quedan
  // solo las líneas de servicios del universo. Los productos no tienen universo y quedan fuera.
  const delUniverso = enUniverso(universo);
  const lineas = (v: (typeof todas)[number]) => (universo ? lineasNetas(v).filter(l => l.item.tipo === "SERVICIO" && delUniverso(l.item)) : lineasNetas(v));
  const filas = universo ? todas.filter(v => lineas(v).length) : todas;
  const vigentes = filas.filter(v => v.estado !== "ANULADA");
  const anuladas = filas.filter(v => v.estado === "ANULADA");
  const completadas = vigentes.filter(v => v.estado === "COMPLETADA");
  const total = (xs: typeof filas) => xs.reduce((m, v) => m + (universo ? lineas(v).reduce((a, l) => a + l.neto, 0n) : centavos(v.total)), 0n);
  const descuentos = (xs: typeof filas) => xs.reduce((m, v) => m + (universo ? lineas(v).reduce((a, l) => a + l.descuento, 0n) : centavos(v.descuento)), 0n);
  const porServicio = new Map<string, { nombre: string; cantidad: number; neto: bigint }>();
  const porProfesional = new Map<string, { nombre: string; servicios: number; neto: bigint }>();
  let servicios = 0n, productos = 0n, giftCards = 0n, packs = 0n;
  for (const v of vigentes) for (const { item, neto } of lineas(v)) {
    if (item.tipo === "PRODUCTO") { productos += neto; continue; }
    // Venta de gift cards (doc 35): plata cobrada por servicios que todavía no se hicieron; no es de ningún servicio.
    if (item.tipo === "GIFT_CARD") { giftCards += neto; continue; }
    // Lo mismo con los packs (doc 69): las sesiones se cuentan en $0 cuando se hacen.
    if (item.tipo === "PACK") { packs += neto; continue; }
    servicios += neto;
    const s = porServicio.get(item.servicioId!) ?? { nombre: item.servicio?.nombre ?? item.descripcion, cantidad: 0, neto: 0n };
    porServicio.set(item.servicioId!, { ...s, cantidad: s.cantidad + 1, neto: s.neto + neto });
    const quien = quienLoHizo(item);
    const p = porProfesional.get(quien.id) ?? { nombre: quien.nombre, servicios: 0, neto: 0n };
    porProfesional.set(quien.id, { ...p, servicios: p.servicios + 1, neto: p.neto + neto });
  }
  const totalCompletadas = total(completadas);
  // Desglose por día (doc 48, dashboard): vendido neto de las vigentes por fecha de la venta. Con universo,
  // solo sus líneas, igual que el total. Los días sin ventas no figuran.
  const dia = new Map<string, bigint>();
  for (const v of vigentes) sumar(dia, v.fecha.toISOString().slice(0, 10), total([v]));
  const porNeto = <T extends { neto: bigint }>(a: T, b: T) => (a.neto === b.neto ? 0 : a.neto > b.neto ? -1 : 1);
  return {
    cantidad: vigentes.length, completadas: completadas.length, pendientes: vigentes.length - completadas.length,
    total: total(vigentes), descuentos: descuentos(vigentes), servicios, productos: universo ? null : productos, giftCards: universo ? null : giftCards, packs: universo ? null : packs,
    // Ticket promedio (doc 02): ventas completadas, netas de descuento, sobre la cantidad de ventas completadas.
    // Es de la venta completa: con universo no se calcula.
    ticketPromedio: !universo && completadas.length ? totalCompletadas / BigInt(completadas.length) : null,
    anuladas: { cantidad: anuladas.length, total: total(anuladas) },
    porServicio: [...porServicio.values()].sort(porNeto),
    porProfesional: [...porProfesional.values()].sort(porNeto),
    porDia: [...dia].map(([fecha, total]) => ({ fecha, total })).sort((a, b) => a.fecha.localeCompare(b.fecha)),
  };
}

// ─── Cobros: por fecha del cobro; reversos aparte ─────────────────────────────

async function cobros(db: Database, base: Base, periodo: { gte: Date; lt: Date }) {
  const filas = await db.cobroVenta.findMany({ where: { ...base, createdAt: periodo }, select: { tipo: true, medio: true, monto: true } });
  const cobrado = new Map<MedioCobro, bigint>(), revertido = new Map<MedioCobro, bigint>();
  for (const c of filas) sumar(c.tipo === "REVERSO" ? revertido : cobrado, c.medio, centavos(c.monto));
  const medios = [...new Set([...cobrado.keys(), ...revertido.keys()])];
  const porMedio = medios.map(medio => ({ medio, cobrado: cobrado.get(medio) ?? 0n, revertido: revertido.get(medio) ?? 0n, neto: (cobrado.get(medio) ?? 0n) + (revertido.get(medio) ?? 0n) }))
    .sort((a, b) => (a.neto === b.neto ? 0 : a.neto > b.neto ? -1 : 1));
  // Señas: entran por Mercado Pago antes de la venta; en la venta se aplican como anticipo, no como cobro.
  // Solo señas: el pago de una gift card online (doc 35) ya cuenta como cobro de su venta.
  const senas = await db.pago.findMany({ where: { ...base, aprobadoEn: periodo, reservaId: { not: null } }, select: { monto: true } });
  return {
    porMedio, neto: porMedio.reduce((m, x) => m + x.neto, 0n), revertido: porMedio.reduce((m, x) => m + x.revertido, 0n),
    senas: { cantidad: senas.length, total: senas.reduce((m, p) => m + centavos(p.monto), 0n) },
  };
}

// ─── Turnos: por inicio del primer servicio de la reserva ─────────────────────

async function turnos(db: Database, base: Base, periodo: { gte: Date; lt: Date }, universo: Universo | null) {
  // Con universo: las reservas con algún servicio suyo (una con servicios de los dos cuenta en los dos).
  const filas = await db.reserva.findMany({
    where: { ...base, AND: [{ items: { some: { posicion: 0, inicio: periodo } } }, ...conServicioDe(universo)] },
    select: { estado: true, sinTurnoPrevio: true, reemplazadaPor: { select: { id: true } } },
  });
  const cuenta = (pred: (r: (typeof filas)[number]) => boolean) => filas.filter(pred).length;
  const atendidos = cuenta(r => r.estado === "ATENDIDA"), ausentes = cuenta(r => r.estado === "AUSENTE");
  // Una reprogramación cancela la reserva original y crea otra: cuenta la nueva, no como cancelación.
  const reprogramados = cuenta(r => r.estado === "CANCELADA" && r.reemplazadaPor !== null);
  const cancelados = cuenta(r => r.estado === "CANCELADA" && r.reemplazadaPor === null);
  const confirmados = cuenta(r => r.estado === "CONFIRMADA");
  const pendientes = cuenta(r => r.estado === "PENDIENTE_PAGO" || r.estado === "PAGO_EN_REVISION");
  // Las retenciones vencidas nunca fueron turnos: se informan pero no entran en el denominador.
  const expirados = cuenta(r => r.estado === "EXPIRADA");
  const total = atendidos + ausentes + cancelados + confirmados + pendientes;
  return {
    total, atendidos, ausentes, cancelados, confirmados, pendientes, reprogramados, expirados,
    sinTurnoPrevio: cuenta(r => r.estado === "ATENDIDA" && r.sinTurnoPrevio),
    tasaCancelacion: porcentaje(cancelados, total), tasaAusentismo: porcentaje(ausentes, atendidos + ausentes),
  };
}

// ─── Ocupación: firmes sobre disponible; pendientes aparte ────────────────────

const FIRMES = ["CONFIRMADA", "ATENDIDA", "AUSENTE"] as const;

async function ocupacion(db: Database, base: Base, desde: string, hasta: string, tz: string, ahora: Date, alcance: Alcance) {
  const dias: string[] = [];
  for (let d = desde; d <= hasta; d = sumarDias(d, 1)) dias.push(d);
  const ventana = { gte: new Date(aUtc(desde, 0, tz).getTime() - MARGEN), lt: new Date(aUtc(sumarDias(hasta, 1), 0, tz).getTime() + MARGEN) };
  // Con universo: sus profesionales, con toda su jornada disponible, y solo los minutos de sus servicios.
  // Sin el staff que no atiende turnos (doc 42): su jornada no es lugar para turnos.
  const profesionales = (await db.profesional.findMany({ where: { organizacionId: base.organizacionId, atiendeTurnos: true, sedes: { some: { sedeId: base.sedeId } } }, select: { id: true, nombre: true, apellido: true } }))
    .filter(p => !alcance.fuera.has(p.id));
  const profIds = profesionales.map(p => p.id);
  const [horarios, items, bloqueos, horarioSede, excepciones] = await Promise.all([
    db.horarioProfesional.findMany({ where: { profesionalId: { in: profIds }, sedeId: base.sedeId } }),
    db.reservaItem.findMany({
      where: { profesionalId: { in: profIds }, ocupaDesde: { lt: ventana.lt }, ocupaHasta: { gt: ventana.gte }, ...(alcance.universo ? { servicio: { categoria: { universo: alcance.universo } } } : {}), reserva: { OR: [{ estado: { in: [...FIRMES] } }, { estado: { in: ["PENDIENTE_PAGO", "PAGO_EN_REVISION"] }, expiraEn: { gt: ahora } }] } },
      select: { profesionalId: true, ocupaDesde: true, ocupaHasta: true, reserva: { select: { estado: true } } },
    }),
    db.bloqueoAgenda.findMany({ where: { profesionalId: { in: profIds }, inicio: { lt: ventana.lt }, fin: { gt: ventana.gte } } }),
    db.horarioSede.findMany({ where: { sedeId: base.sedeId } }),
    db.excepcionHorario.findMany({ where: { organizacionId: base.organizacionId, fecha: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) }, OR: [{ sedeId: base.sedeId }, { sedeId: null }] } }),
  ]);
  const semana = horarioSede.map(semanal);
  const intervalo = (d: Date, h: Date): Intervalo => ({ desde: d.getTime(), hasta: h.getTime() });
  const esFirme = (estado: string) => (FIRMES as readonly string[]).includes(estado);
  const filas = profesionales.map(p => {
    const jornada = horarios.filter(h => h.profesionalId === p.id).map(semanal);
    const propios = items.filter(i => i.profesionalId === p.id);
    const firmes = propios.filter(i => esFirme(i.reserva.estado)).map(i => intervalo(i.ocupaDesde, i.ocupaHasta));
    const pendientes = propios.filter(i => !esFirme(i.reserva.estado)).map(i => intervalo(i.ocupaDesde, i.ocupaHasta));
    const ausencias = bloqueos.filter(b => b.profesionalId === p.id).map(b => intervalo(b.inicio, b.fin));
    let disponibleMinutos = 0, ocupadoMinutos = 0, pendienteMinutos = 0;
    for (const dia of dias) {
      const delDia = excepciones.filter(e => e.fecha.toISOString().slice(0, 10) === dia);
      const apertura = aIntervalos(aperturaDelDia(semana, delDia.filter(e => e.sedeId), delDia.filter(e => !e.sedeId), dia), dia, tz);
      const datos = { apertura, jornada: aIntervalos(jornadaDelDia(jornada, dia), dia, tz), bloqueos: ausencias };
      const f = ocupacionDelDia({ ...datos, turnos: firmes });
      disponibleMinutos += f.disponibleMinutos;
      ocupadoMinutos += f.ocupadoMinutos;
      pendienteMinutos += ocupacionDelDia({ ...datos, turnos: pendientes }).ocupadoMinutos;
    }
    return { nombre: nombre(p), disponibleMinutos, ocupadoMinutos, pendienteMinutos, porcentaje: porcentaje(ocupadoMinutos, disponibleMinutos) };
  }).filter(o => o.disponibleMinutos > 0).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  const disponible = filas.reduce((m, o) => m + o.disponibleMinutos, 0), ocupado = filas.reduce((m, o) => m + o.ocupadoMinutos, 0);
  return { profesionales: filas, disponibleMinutos: disponible, ocupadoMinutos: ocupado, pendienteMinutos: filas.reduce((m, o) => m + o.pendienteMinutos, 0), porcentaje: porcentaje(ocupado, disponible) };
}

// ─── Clientes: nuevos = primera atención en la sede dentro del período ────────

async function clientes(db: Database, base: Base, periodo: { gte: Date; lt: Date }, universo: Universo | null) {
  // Con universo: los atendidos con algún servicio suyo. «Nuevo» sigue siendo la primera atención en la
  // sede, de cualquier universo: quien ya vino a Manos y pies y prueba Tratamientos no es clienta nueva.
  const atendidas = await db.reserva.findMany({ where: { ...base, estado: "ATENDIDA", AND: [{ items: { some: { posicion: 0, inicio: periodo } } }, ...conServicioDe(universo)] }, select: { clienteId: true } });
  const ids = [...new Set(atendidas.flatMap(r => (r.clienteId ? [r.clienteId] : [])))];
  const previos = ids.length ? await db.reserva.findMany({
    where: { ...base, estado: "ATENDIDA", clienteId: { in: ids }, items: { some: { posicion: 0, inicio: { lt: periodo.gte } } } },
    select: { clienteId: true }, distinct: ["clienteId"],
  }) : [];
  return { atendidos: ids.length, recurrentes: previos.length, nuevos: ids.length - previos.length, atencionesSinCliente: atendidas.filter(r => !r.clienteId).length };
}

// ─── Recepción: lo que registra el tablero (doc 29) ───────────────────────────
// Presencia: minutos entre entrada y salida dentro del período (una abierta cuenta hasta ahora).
// Atención real: turnos terminados con «Terminó» en el período; cada servicio cuenta desde su inicio
// hasta que su profesional terminó. Estimado: lo que decía el catálogo. Espera: anotadas en el período.

/** Una atención «se pasó» si duró más que lo estimado más este margen. */
export const MARGEN_DEMORA_MINUTOS = 5;
const minutos = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 60_000;

// Con universo: presencia de sus profesionales; atenciones con algún servicio suyo (la duración real es de
// la atención completa, porque «Llegó» y «Terminó» son de la reserva); minutos atendiendo, solo de sus
// servicios; y la lista de espera por el universo del primer servicio pedido.

async function recepcion(db: Database, base: Base, periodo: { gte: Date; lt: Date }, ahora: Date, alcance: Alcance) {
  const { universo, fuera } = alcance;
  const ventana = { desde: periodo.gte.getTime(), hasta: periodo.lt.getTime() };
  const presencias = await db.presenciaProfesional.findMany({
    where: { ...base, entrada: { lt: periodo.lt }, OR: [{ salida: null }, { salida: { gt: periodo.gte } }] },
    select: { profesionalId: true, entrada: true, salida: true, profesional: { select: { nombre: true, apellido: true } } },
  });
  const atenciones = await db.reserva.findMany({
    where: { ...base, estado: "ATENDIDA", terminadaEn: periodo, iniciadaEn: { not: null }, AND: conServicioDe(universo) },
    select: { id: true, iniciadaEn: true, terminadaEn: true, items: { select: { profesionalId: true, inicio: true, fin: true, duracionMinutos: true, terminadoEn: true, profesional: { select: { nombre: true, apellido: true } }, servicio: { select: { categoria: { select: { universo: true } } } } } } },
  });
  // Doc 49: una espera cerrada como duplicada era la misma clienta anotada dos veces: no cuenta.
  const anotadas = await db.esperaRecepcion.findMany({ where: { ...base, llegada: periodo, estado: { not: "DUPLICADA" } }, select: { estado: true, llegada: true, cerradaEn: true, servicioIds: true } });
  // La espera es del universo de lo primero que pidió (como en el tablero). Se busca en todo el catálogo,
  // no solo en lo habilitado hoy; si el servicio ya no existe, cuenta en los dos.
  const universoDe = universo ? new Map((await db.servicio.findMany({
    where: { organizacionId: base.organizacionId, id: { in: [...new Set(anotadas.flatMap(e => e.servicioIds.slice(0, 1)))] } },
    select: { id: true, categoria: { select: { universo: true } } },
  })).map(s => [s.id, s.categoria.universo])) : null;
  const esperas = universoDe ? anotadas.filter(e => (universoDe.get(e.servicioIds[0]!) ?? universo) === universo) : anotadas;
  const delUniverso = enUniverso(universo);

  const porProfesional = new Map<string, { nombre: string; presenteMinutos: number; atendiendoMinutos: number; atenciones: Set<string> }>();
  const fila = (id: string, p: { nombre: string; apellido: string | null }) => porProfesional.get(id) ?? porProfesional.set(id, { nombre: nombre(p), presenteMinutos: 0, atendiendoMinutos: 0, atenciones: new Set() }).get(id)!;
  for (const p of presencias) if (!fuera.has(p.profesionalId)) fila(p.profesionalId, p.profesional).presenteMinutos += minutosEnVentana(p.entrada.getTime(), p.salida?.getTime() ?? null, ventana, ahora.getTime());
  const reales: number[] = [], estimadas: number[] = [];
  let demoradas = 0;
  for (const a of atenciones) {
    for (const i of a.items) {
      if (!delUniverso(i) || fuera.has(i.profesionalId)) continue;
      const f = fila(i.profesionalId, i.profesional);
      f.atendiendoMinutos += Math.max(0, minutos(i.inicio, i.terminadoEn ?? i.fin));
      f.atenciones.add(a.id);
    }
    const real = minutos(a.iniciadaEn!, a.terminadaEn!);
    const primero = Math.min(...a.items.map(i => i.inicio.getTime()));
    const estimada = (Math.max(...a.items.map(i => i.inicio.getTime() + i.duracionMinutos * 60_000)) - primero) / 60_000;
    reales.push(real); estimadas.push(estimada);
    if (real > estimada + MARGEN_DEMORA_MINUTOS) demoradas++;
  }
  const profesionales = [...porProfesional.values()]
    .map(p => ({ nombre: p.nombre, presenteMinutos: p.presenteMinutos, atendiendoMinutos: p.atendiendoMinutos, atenciones: p.atenciones.size, porcentaje: porcentaje(p.atendiendoMinutos, p.presenteMinutos) }))
    // Una presencia abierta de otro día aparece en la consulta pero no suma nada en este período.
    .filter(p => p.presenteMinutos > 0 || p.atenciones > 0)
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));

  const atendidas = esperas.filter(e => e.estado === "ATENDIDA"), seFueron = esperas.filter(e => e.estado === "SE_FUE").length;
  const tiempos = atendidas.map(e => minutos(e.llegada, e.cerradaEn!));
  return {
    profesionales,
    atenciones: { cantidad: atenciones.length, duracionReal: promedio(reales), duracionEstimada: promedio(estimadas), demoradas },
    espera: {
      anotadas: esperas.length, atendidas: atendidas.length, seFueron, sinCerrar: esperas.filter(e => e.estado === "ESPERANDO").length,
      promedioMinutos: promedio(tiempos), maximoMinutos: tiempos.length ? Math.round(Math.max(...tiempos)) : null,
      tasaAbandono: porcentaje(seFueron, atendidas.length + seFueron),
    },
  };
}

// ─── Base comisionable: servicios de ventas cobradas completas en el período ──
// Propuesta de D10 (doc 02): por servicio atendido y totalmente cobrado, después de descuento, sin
// productos. El porcentaje sigue pendiente, por eso se informa la base y no un importe a pagar.

async function comisiones(db: Database, base: Base, periodo: { gte: Date; lt: Date }, universo: Universo | null) {
  // Con universo: el descuento se prorratea sobre la venta completa y después se filtran sus servicios.
  const delUniverso = enUniverso(universo);
  const filas = await db.venta.findMany({ where: { ...base, estado: "COMPLETADA", completadaEn: periodo }, include: conItems });
  const porProfesional = new Map<string, { nombre: string; servicios: number; bruto: bigint; descuento: bigint; base: bigint }>();
  for (const v of filas) for (const { item, bruto, descuento, neto } of lineasNetas(v)) {
    if (item.tipo !== "SERVICIO" || !delUniverso(item)) continue;
    const quien = quienLoHizo(item);
    const p = porProfesional.get(quien.id) ?? { nombre: quien.nombre, servicios: 0, bruto: 0n, descuento: 0n, base: 0n };
    porProfesional.set(quien.id, { ...p, servicios: p.servicios + 1, bruto: p.bruto + bruto, descuento: p.descuento + descuento, base: p.base + neto });
  }
  const profesionales = [...porProfesional.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  return { profesionales, base: profesionales.reduce((m, p) => m + p.base, 0n), servicios: profesionales.reduce((m, p) => m + p.servicios, 0) };
}

// ─── Caja: cierres del período y movimientos de efectivo ──────────────────────
// Cierres por el momento en que se cerró la caja; movimientos por el momento en que se registraron.

async function caja(db: Database, base: Base, periodo: { gte: Date; lt: Date }, timezone: string) {
  const [cerradas, abiertas, movimientos] = await Promise.all([
    db.caja.findMany({ where: { ...base, estado: "CERRADA", cerradaEn: periodo }, orderBy: { cerradaEn: "asc" }, select: { abiertaEn: true, cerradaEn: true, montoInicial: true, esperado: true, contado: true, diferencia: true, observaciones: true } }),
    db.caja.count({ where: { ...base, estado: "ABIERTA" } }),
    db.movimientoCaja.groupBy({ by: ["tipo"], where: { ...base, createdAt: periodo }, _sum: { monto: true } }),
  ]);
  const local = (d: Date) => d.toLocaleString("es-AR", { timeZone: timezone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const cierres = cerradas.map(c => ({
    abierta: local(c.abiertaEn), cerrada: local(c.cerradaEn!), inicial: centavos(c.montoInicial),
    esperado: c.esperado ? centavos(c.esperado) : 0n, contado: c.contado ? centavos(c.contado) : 0n, diferencia: c.diferencia ? centavos(c.diferencia) : 0n, observaciones: c.observaciones,
  }));
  const porTipo = new Map(movimientos.map(m => [m.tipo as string, m._sum.monto ? centavos(m._sum.monto) : 0n]));
  return {
    cierres, abiertas,
    diferencia: cierres.reduce((s, c) => s + c.diferencia, 0n),
    faltantes: cierres.reduce((s, c) => s + (c.diferencia < 0n ? c.diferencia : 0n), 0n),
    sobrantes: cierres.reduce((s, c) => s + (c.diferencia > 0n ? c.diferencia : 0n), 0n),
    conDiferencia: cierres.filter(c => c.diferencia !== 0n).length,
    // Efectivo: cobros en efectivo, gastos pagados con la caja, entradas y salidas manuales y reversos.
    movimientos: { cobros: porTipo.get("INGRESO_COBRO") ?? 0n, gastos: porTipo.get("EGRESO_GASTO") ?? 0n, entradas: porTipo.get("ENTRADA") ?? 0n, salidas: porTipo.get("SALIDA") ?? 0n, reversos: porTipo.get("REVERSO") ?? 0n },
  };
}

// ─── Gastos: por categoría y por medio, por la fecha del gasto ────────────────
// Un gasto anulado tiene su reverso (monto negado, misma fecha): suman cero.

async function gastos(db: Database, base: Base, desde: string, hasta: string) {
  const fecha = { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) };
  const filas = await db.gasto.findMany({ where: { ...base, fecha }, select: { tipo: true, monto: true, medioPago: true, categoria: { select: { nombre: true } }, reverso: { select: { id: true } } } });
  const porCategoria = new Map<string, { gastos: number; total: bigint }>();
  const porMedio = new Map<string, bigint>();
  for (const g of filas) {
    const monto = centavos(g.monto);
    const c = porCategoria.get(g.categoria.nombre) ?? { gastos: 0, total: 0n };
    porCategoria.set(g.categoria.nombre, { gastos: c.gastos + (g.tipo === "GASTO" && !g.reverso ? 1 : 0), total: c.total + monto });
    sumar(porMedio, g.medioPago, monto);
  }
  const categorias = [...porCategoria].filter(([, c]) => c.total !== 0n || c.gastos).map(([nombre, c]) => ({ nombre, ...c })).sort((a, b) => (a.total === b.total ? a.nombre.localeCompare(b.nombre, "es") : a.total > b.total ? -1 : 1));
  return {
    total: categorias.reduce((s, c) => s + c.total, 0n),
    cantidad: filas.filter(g => g.tipo === "GASTO" && !g.reverso).length,
    anulados: filas.filter(g => g.tipo === "GASTO" && g.reverso).length,
    categorias,
    medios: [...porMedio].filter(([, v]) => v !== 0n).map(([medio, total]) => ({ medio, total })).sort((a, b) => (a.total > b.total ? -1 : 1)),
  };
}

// ─── Stock: movimientos por producto y compras ────────────────────────────────
// Movimientos por el momento en que se registraron; un reverso suma al tipo del movimiento que revierte
// (consumo anulado: menos consumo). Compras en pesos por la fecha de la compra, sin los ítems revertidos.

// Con signo: las salidas se guardan negativas (aMilesimas no acepta negativos; desdeDecimal sí).
const milesimas = (d: { toFixed(n: number): string }) => desdeDecimal(d.toFixed(3));

async function stock(db: Database, base: Base, desde: string, hasta: string, periodo: { gte: Date; lt: Date }) {
  const [movs, items, saldos] = await Promise.all([
    db.movimientoStock.findMany({ where: { ...base, createdAt: periodo }, select: { productoId: true, tipo: true, cantidad: true, revierte: { select: { tipo: true } } } }),
    db.compraItem.findMany({ where: { organizacionId: base.organizacionId, compra: { sedeId: base.sedeId, fecha: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) } }, OR: [{ movimiento: null }, { movimiento: { revertidoPor: null } }] }, select: { productoId: true, subtotal: true, compraId: true } }),
    db.stockSede.findMany({ where: base, select: { productoId: true, cantidad: true } }),
  ]);
  type Fila = { comprado: bigint; consumido: bigint; vendido: bigint; ajustes: bigint; transferencias: bigint; uniformes: bigint; costoCompras: bigint };
  const vacia = (): Fila => ({ comprado: 0n, consumido: 0n, vendido: 0n, ajustes: 0n, transferencias: 0n, uniformes: 0n, costoCompras: 0n });
  const porProducto = new Map<string, Fila>();
  const fila = (id: string) => porProducto.get(id) ?? porProducto.set(id, vacia()).get(id)!;
  for (const m of movs) {
    const tipo = m.tipo === "REVERSO" ? m.revierte?.tipo ?? "AJUSTE" : m.tipo;
    const q = milesimas(m.cantidad), f = fila(m.productoId);
    // Las salidas se informan en positivo (consumido, vendido); compras y transferencias con su signo.
    if (tipo === "COMPRA") f.comprado += q;
    else if (tipo === "CONSUMO_INTERNO") f.consumido -= q;
    else if (tipo === "VENTA") f.vendido -= q;
    else if (tipo === "TRANSFERENCIA_SALIDA" || tipo === "TRANSFERENCIA_ENTRADA") f.transferencias += q;
    // Entregados al staff, menos lo que volvió (doc 61).
    else if (tipo === "UNIFORME_ENTREGA" || tipo === "UNIFORME_DEVOLUCION") f.uniformes -= q;
    else f.ajustes += q;
  }
  for (const i of items) fila(i.productoId).costoCompras += centavos(i.subtotal);
  const productos = porProducto.size ? await db.producto.findMany({ where: { organizacionId: base.organizacionId, id: { in: [...porProducto.keys()] } }, select: { id: true, nombre: true, unidad: true } }) : [];
  const saldo = new Map(saldos.map(s => [s.productoId, milesimas(s.cantidad)]));
  return {
    productos: productos.map(p => ({ nombre: p.nombre, unidad: ABREVIATURAS[p.unidad], ...porProducto.get(p.id)!, saldo: saldo.get(p.id) ?? 0n })).sort((a, b) => a.nombre.localeCompare(b.nombre, "es")),
    compras: { cantidad: new Set(items.map(i => i.compraId)).size, total: items.reduce((s, i) => s + centavos(i.subtotal), 0n) },
  };
}

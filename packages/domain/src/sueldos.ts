// Sueldo mensual y por hora (doc 42, etapa 5; definido con el usuario el 2026-12-16): cada persona del staff
// cobra en cada sede según su modalidad de pago vigente ese día (comisión, sueldo mensual, por hora, o sueldo
// más comisión). El sueldo se prorratea por días del mes; las horas salen de las presencias del local.
// Modalidades semanales (doc 62, reunión del 2026-12-28): mínimo garantizado, sueldo semanal y hora + comisión, con
// tolerancia por llegada tarde. La semana va de lunes a domingo.
// Reglas puras: la base de datos y el cálculo con fechas viven en packages/database/src/sueldos.ts.
import { aCentavos } from "./catalogo.ts";
import { validarFecha } from "./agenda.ts";
import { normalizarTexto } from "./gastos.ts";
import { formatoPesos } from "./ventas.ts";

export const TIPOS_MODALIDAD = ["COMISION", "MINIMO_SEMANAL", "HORA_COMISION", "HORA", "SUELDO_SEMANAL", "SUELDO", "SUELDO_COMISION"] as const;
export type TipoModalidad = (typeof TIPOS_MODALIDAD)[number];
export const NOMBRE_MODALIDAD: Record<TipoModalidad, string> = {
  COMISION: "Comisión", SUELDO: "Sueldo mensual", HORA: "Por hora", SUELDO_COMISION: "Sueldo mensual + comisión",
  MINIMO_SEMANAL: "Comisión con mínimo garantizado por semana", HORA_COMISION: "Por hora + comisión", SUELDO_SEMANAL: "Sueldo semanal",
};
const CON_SUELDO_MENSUAL: readonly TipoModalidad[] = ["SUELDO", "SUELDO_COMISION"];
const CON_IMPORTE_SEMANAL: readonly TipoModalidad[] = ["MINIMO_SEMANAL", "SUELDO_SEMANAL"];
const POR_HORA: readonly TipoModalidad[] = ["HORA", "HORA_COMISION"];
/** Las que miran a qué hora llegó: pueden llevar tolerancia y necesitan todas las salidas marcadas. */
const CON_PRESENCIA: readonly TipoModalidad[] = [...POR_HORA, "MINIMO_SEMANAL"];
export const MAX_TOLERANCIA_MINUTOS = 240;

/**
 * Una modalidad desde una fecha (local, inclusive) hasta que empieza la siguiente. Con `hasta` (solo el mínimo
 * garantizado), rige hasta ese día inclusive y después sigue a comisión.
 */
export type Modalidad = {
  id: string; tipo: TipoModalidad; desde: string; hasta?: string | null;
  sueldoMensual: bigint | null; tarifaHora: bigint | null; importeSemanal?: bigint | null; toleranciaMinutos?: number | null;
};
export type DatosModalidad = { tipo: string; sueldoMensual?: string | null; tarifaHora?: string | null; importeSemanal?: string | null; toleranciaMinutos?: string | null; desde: string; hasta?: string | null };
export type ModalidadValida = Required<Omit<Modalidad, "id">>;

/** Valida el alta de una modalidad: el importe que corresponde al tipo, y la fecha. */
export function validarModalidad(d: DatosModalidad): { error: string } | ModalidadValida {
  if (!(TIPOS_MODALIDAD as readonly string[]).includes(d.tipo)) return { error: "Elegí la modalidad de pago" };
  const tipo = d.tipo as TipoModalidad;
  if (!validarFecha(d.desde)) return { error: "Indicá desde qué fecha rige" };
  const conSueldo = CON_SUELDO_MENSUAL.includes(tipo), conSemanal = CON_IMPORTE_SEMANAL.includes(tipo), porHora = POR_HORA.includes(tipo);
  const sueldo = conSueldo ? aCentavos(d.sueldoMensual ?? "") : null;
  if (conSueldo && !sueldo) return { error: "Indicá el sueldo mensual" };
  const tarifa = porHora ? aCentavos(d.tarifaHora ?? "") : null;
  if (porHora && !tarifa) return { error: "Indicá cuánto se paga la hora" };
  const semanal = conSemanal ? aCentavos(d.importeSemanal ?? "") : null;
  if (conSemanal && !semanal) return { error: tipo === "MINIMO_SEMANAL" ? "Indicá el mínimo por semana" : "Indicá el sueldo por semana" };
  const tol = CON_PRESENCIA.includes(tipo) ? (d.toleranciaMinutos ?? "").trim() : "";
  if (tol && (!/^\d{1,3}$/.test(tol) || Number(tol) > MAX_TOLERANCIA_MINUTOS)) return { error: `La tolerancia va de 0 a ${MAX_TOLERANCIA_MINUTOS} minutos` };
  const hasta = tipo === "MINIMO_SEMANAL" ? (d.hasta ?? "").trim() || null : null;
  if (hasta && !validarFecha(hasta)) return { error: "La fecha de fin no es válida" };
  if (hasta && hasta < d.desde) return { error: "La fecha de fin no puede ser anterior al inicio" };
  return { tipo, sueldoMensual: sueldo, tarifaHora: tarifa, importeSemanal: semanal, toleranciaMinutos: Number(tol) || null, desde: d.desde, hasta };
}

/** La modalidad que rige ese día: la última que empezó ese día o antes, si no terminó. null: ninguna (se paga por comisión, como siempre). */
export function modalidadDelDia(modalidades: readonly Modalidad[], fecha: string): Modalidad | null {
  let vigente: Modalidad | null = null;
  for (const m of modalidades) if (m.desde <= fecha && (!vigente || m.desde >= vigente.desde)) vigente = m;
  return vigente?.hasta && vigente.hasta < fecha ? null : vigente;
}

/** ¿Ese día sus servicios van a comisión? Sin modalidad cargada, sí. */
export const vaAComision = (m: Modalidad | null) => !m || ["COMISION", "SUELDO_COMISION", "MINIMO_SEMANAL", "HORA_COMISION"].includes(m.tipo);
/** ¿Ese día se paga según las horas en el local? */
export const vaPorHora = (m: Modalidad | null) => !!m && POR_HORA.includes(m.tipo);
/** ¿Ese día hace falta saber a qué hora entró y salió? Una presencia sin salida frena la carga. */
export const necesitaPresencia = (m: Modalidad | null) => !!m && CON_PRESENCIA.includes(m.tipo);

const diasDelMes = (fecha: string) => { const [a, m] = fecha.split("-").map(Number); return new Date(Date.UTC(a!, m!, 0)).getUTCDate(); };
const sumarDias = (fecha: string, n: number) => { const d = new Date(`${fecha}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const siguiente = (fecha: string) => sumarDias(fecha, 1);
/** El lunes de la semana de esa fecha. */
export const lunesDe = (fecha: string) => sumarDias(fecha, -((new Date(`${fecha}T00:00:00Z`).getUTCDay() + 6) % 7));
export const domingoDe = (fecha: string) => sumarDias(lunesDe(fecha), 6);
/** a × b / c redondeado al centavo (mitad hacia arriba), para importes positivos. */
const prorrata = (a: bigint, b: bigint, c: bigint) => (a * b * 2n + c) / (2n * c);

export type LineaSueldo = { modalidadId: string; desde: string; hasta: string; dias: number; diasMes: number; base: bigint; monto: bigint };

/**
 * El sueldo del período: un tramo por mes y por modalidad, con los días que rigió. Un mes completo paga el sueldo
 * entero; uno parcial, sueldo × días / días del mes.
 */
export function lineasSueldo(desde: string, hasta: string, modalidades: readonly Modalidad[]): LineaSueldo[] {
  const lineas: LineaSueldo[] = [];
  for (let f = desde; f <= hasta; f = siguiente(f)) {
    const m = modalidadDelDia(modalidades, f);
    if (!m?.sueldoMensual || (m.tipo !== "SUELDO" && m.tipo !== "SUELDO_COMISION")) continue;
    const ultima = lineas.at(-1);
    if (ultima && ultima.modalidadId === m.id && ultima.hasta.slice(0, 7) === f.slice(0, 7) && siguiente(ultima.hasta) === f) { ultima.hasta = f; ultima.dias++; }
    else lineas.push({ modalidadId: m.id, desde: f, hasta: f, dias: 1, diasMes: diasDelMes(f), base: m.sueldoMensual, monto: 0n });
  }
  for (const l of lineas) l.monto = prorrata(l.base, BigInt(l.dias), BigInt(l.diasMes));
  return lineas;
}

export type LineaSueldoSemanal = { modalidadId: string; desde: string; hasta: string; dias: number; base: bigint; monto: bigint };

/** El sueldo semanal: un renglón por semana. Una semana completa paga el sueldo entero; una parcial, sueldo × días / 7. */
export function lineasSueldoSemanal(desde: string, hasta: string, modalidades: readonly Modalidad[]): LineaSueldoSemanal[] {
  const lineas: LineaSueldoSemanal[] = [];
  for (let f = desde; f <= hasta; f = siguiente(f)) {
    const m = modalidadDelDia(modalidades, f);
    if (m?.tipo !== "SUELDO_SEMANAL" || !m.importeSemanal) continue;
    const ultima = lineas.at(-1);
    if (ultima && ultima.modalidadId === m.id && lunesDe(ultima.desde) === lunesDe(f)) { ultima.hasta = f; ultima.dias++; }
    else lineas.push({ modalidadId: m.id, desde: f, hasta: f, dias: 1, base: m.importeSemanal, monto: 0n });
  }
  for (const l of lineas) l.monto = prorrata(l.base, BigInt(l.dias), 7n);
  return lineas;
}

/** Un día en el local: los minutos marcados, a qué hora entró (minutos del día) y su jornada de ese día. */
export type DiaPresencia = { fecha: string; minutos: number; entrada?: number | null; inicioJornada?: number | null };

/**
 * Los minutos que se le reconocen con la tolerancia por llegada tarde. [SUPUESTO, doc 62] Es por día: si la demora no
 * la supera, se paga desde el inicio de su jornada; si la supera, se descuenta toda la demora (cuenta lo marcado).
 */
export function minutosReconocidos(d: DiaPresencia, tolerancia: number | null | undefined): { minutos: number; demora: number; perdonada: boolean } {
  const demora = d.minutos > 0 && d.entrada != null && d.inicioJornada != null ? Math.max(0, d.entrada - d.inicioJornada) : 0;
  const perdonada = demora > 0 && demora <= (tolerancia ?? 0);
  return { minutos: perdonada ? d.minutos + demora : d.minutos, demora, perdonada };
}

export type LineaHoras = { modalidadId: string; fecha: string; minutos: number; base: bigint; monto: bigint; nota: string | null };

/** Las horas del período: un renglón por día con presencia en que se paga por hora. Monto = tarifa × minutos / 60. */
export function lineasHoras(dias: readonly DiaPresencia[], modalidades: readonly Modalidad[]): LineaHoras[] {
  return dias.flatMap(d => {
    const m = modalidadDelDia(modalidades, d.fecha);
    if (!vaPorHora(m) || !m?.tarifaHora || d.minutos <= 0) return [];
    const r = minutosReconocidos(d, m.toleranciaMinutos);
    const nota = r.perdonada ? `Llegó ${textoMinutos(r.demora)} tarde: dentro de la tolerancia, no se descuenta`
      : r.demora && m.toleranciaMinutos ? `Llegó ${textoMinutos(r.demora)} tarde: supera la tolerancia de ${textoMinutos(m.toleranciaMinutos)}, se descuenta` : null;
    return [{ modalidadId: m.id, fecha: d.fecha, minutos: r.minutos, base: m.tarifaHora, monto: prorrata(m.tarifaHora, BigInt(r.minutos), 60n), nota }];
  });
}

// ─── Mínimo garantizado por semana (doc 62) ───────────────────────────────────

export type DatosMinimo = {
  desde: string; hasta: string;
  modalidades: readonly Modalidad[];
  /** Períodos ya liquidados (vigentes) de la persona en la sede. */
  previas: readonly { desde: string; hasta: string }[];
  /** Días con presencia cerrada, desde el lunes de la primera semana. */
  dias: readonly DiaPresencia[];
  /** Minutos de jornada de una fecha (0: no trabaja, o el local estuvo cerrado). */
  jornada: (fecha: string) => number;
  /** Comisiones y ajustes que entran ahora, y los ya liquidados, con la fecha de la venta. */
  nuevas: readonly { fecha: string; monto: bigint }[];
  liquidadas: readonly { fecha: string; monto: bigint }[];
  /** Líneas de mínimo ya liquidadas. */
  minimosPrevios: readonly { desde: string; hasta: string; base: bigint; monto: bigint }[];
};
export type LineaMinimo = {
  modalidadId: string; desde: string; hasta: string;
  /** El mínimo de esa semana, ya proporcional a lo que trabajó. */
  base: bigint;
  /** Comisiones de toda la semana: las de ahora y las ya liquidadas. */
  comisiones: bigint;
  /** Minutos de su jornada que no trabajó. */
  faltan: number;
  aplica: "MINIMO" | "COMISIONES";
  /** Lo que suma (o, si el mínimo ya había cubierto comisiones que entran ahora, resta) esta liquidación. */
  monto: bigint; nota: string;
};

/**
 * El mínimo reemplaza a las comisiones, no se suma: cada semana se paga lo mayor entre las dos. Las comisiones van en
 * sus líneas, así que acá sale solo la diferencia. Se calcula sobre la semana entera y se le resta lo ya liquidado: si
 * la semana se liquida en dos partes, o una clienta termina de pagar después, no se paga dos veces.
 *
 * [SUPUESTO, doc 62] Si no cumplió el horario, el mínimo baja en proporción a las horas de su jornada que no trabajó.
 * Sin jornada cargada no hay con qué comparar: cuenta por días corridos.
 */
export function lineasMinimo(d: DatosMinimo): LineaMinimo[] {
  const enPeriodo = (f: string) => d.desde <= f && f <= d.hasta;
  const cubierto = (f: string) => enPeriodo(f) || d.previas.some(p => p.desde <= f && f <= p.hasta);
  const lunes = new Set<string>();
  for (let f = lunesDe(d.desde); f <= d.hasta; f = sumarDias(f, 7)) lunes.add(f);
  for (const n of d.nuevas) lunes.add(lunesDe(n.fecha));
  const lineas: LineaMinimo[] = [];
  for (const l of [...lunes].sort()) {
    const semana = Array.from({ length: 7 }, (_, i) => sumarDias(l, i));
    const porModalidad = new Map<string, { m: Modalidad; fechas: string[] }>();
    for (const f of semana) {
      const m = modalidadDelDia(d.modalidades, f);
      if (m?.tipo !== "MINIMO_SEMANAL" || !m.importeSemanal || !cubierto(f)) continue;
      const g = porModalidad.get(m.id);
      if (g) g.fechas.push(f); else porModalidad.set(m.id, { m, fechas: [f] });
    }
    for (const { m, fechas } of porModalidad.values()) {
      const suma = (xs: readonly { fecha: string; monto: bigint }[]) => xs.filter(x => fechas.includes(x.fecha)).reduce((s, x) => s + x.monto, 0n);
      const nuevas = suma(d.nuevas), comisiones = nuevas + suma(d.liquidadas);
      const previos = d.minimosPrevios.filter(p => fechas.includes(p.desde)).sort((a, b) => a.hasta.localeCompare(b.hasta));
      const delPeriodo = fechas.some(enPeriodo);
      let base: bigint, faltan = 0;
      if (!delPeriodo) {
        // La semana ya se liquidó entera: su mínimo quedó fijo; solo se acomoda por las comisiones que entran ahora.
        if (!previos.length || !d.nuevas.some(n => fechas.includes(n.fecha))) continue;
        base = previos.at(-1)!.base;
      } else {
        const total = semana.reduce((s, f) => s + d.jornada(f), 0);
        let trabajo = 0;
        for (const f of fechas) {
          const j = d.jornada(f), dia = d.dias.find(x => x.fecha === f);
          const hechos = Math.min(j, dia ? minutosReconocidos(dia, m.toleranciaMinutos).minutos : 0);
          trabajo += hechos; faltan += j - hechos;
        }
        base = total > 0 ? prorrata(m.importeSemanal!, BigInt(trabajo), BigInt(total)) : prorrata(m.importeSemanal!, BigInt(fechas.length), 7n);
      }
      const objetivo = base > comisiones ? base - comisiones : 0n;
      const monto = objetivo - previos.reduce((s, p) => s + p.monto, 0n);
      if (!delPeriodo && monto === 0n) continue;
      const aplica = base > comisiones ? "MINIMO" as const : "COMISIONES" as const;
      const nota = `Comisiones ${formatoPesos(comisiones)} · mínimo ${formatoPesos(base)}${base < m.importeSemanal! && delPeriodo ? ` (de ${formatoPesos(m.importeSemanal!)}${faltan ? `, faltan ${textoMinutos(faltan)} de jornada` : ", semana incompleta"})` : ""} · se paga ${aplica === "MINIMO" ? "el mínimo" : "por comisiones"}`;
      lineas.push({ modalidadId: m.id, desde: fechas[0]!, hasta: fechas.at(-1)!, base, comisiones, faltan, aplica, monto, nota });
    }
  }
  return lineas;
}

// ─── Período de la liquidación (doc 62) ───────────────────────────────────────

export const FRECUENCIAS = ["SEMANAL", "MENSUAL"] as const;
export type Frecuencia = (typeof FRECUENCIAS)[number];
export const NOMBRE_FRECUENCIA: Record<Frecuencia, string> = { SEMANAL: "Por semana (lunes a domingo)", MENSUAL: "Por mes" };

/**
 * El período que propone la pantalla. Sigue a la última liquidación, hasta que termina esa semana (o ese mes). Sin
 * ninguna, la última semana (o mes) completa. Nunca antes del arranque ni después de hoy. null: no hay nada para liquidar.
 */
export function periodoSugerido(d: { frecuencia: Frecuencia; hoy: string; ultima: string | null; arranque: string | null }): { desde: string; hasta: string } | null {
  const semanal = d.frecuencia === "SEMANAL";
  const fin = (f: string) => semanal ? domingoDe(f) : `${f.slice(0, 8)}${String(diasDelMes(f)).padStart(2, "0")}`;
  const inicio = (f: string) => semanal ? lunesDe(f) : `${f.slice(0, 8)}01`;
  let desde = d.ultima ? siguiente(d.ultima) : inicio(sumarDias(inicio(d.hoy), -1));
  if (d.arranque && desde < d.arranque) desde = d.arranque;
  if (desde > d.hoy) return null;
  return { desde, hasta: fin(desde) < d.hoy ? fin(desde) : d.hoy };
}

/** «7 h 30 min» */
export function textoMinutos(minutos: number): string {
  const h = Math.floor(minutos / 60), m = minutos % 60;
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
}

/** Ajuste manual de una liquidación (premio o descuento): importe con signo, distinto de 0, y motivo de 3 a 200 caracteres. */
export function validarAjusteManual(monto: string | null | undefined, motivo: string | null | undefined): { error: string } | { monto: bigint; motivo: string } | null {
  const t = (monto ?? "").trim();
  if (!t && !normalizarTexto(motivo)) return null;
  const negativo = t.startsWith("-");
  const abs = aCentavos(negativo ? t.slice(1) : t.replace(/^\+/, ""));
  if (!abs) return { error: "El ajuste es un importe distinto de 0 (con «-» si es un descuento)" };
  const m = normalizarTexto(motivo);
  if (m.length < 3 || m.length > 200) return { error: "Indicá el motivo del ajuste (de 3 a 200 caracteres)" };
  return { monto: negativo ? -abs : abs, motivo: m };
}

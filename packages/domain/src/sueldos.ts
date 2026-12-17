// Sueldo mensual y por hora (doc 42, etapa 5; definido con el usuario el 2026-12-16): cada persona del staff
// cobra en cada sede según su modalidad de pago vigente ese día (comisión, sueldo mensual, por hora, o sueldo
// más comisión). El sueldo se prorratea por días del mes; las horas salen de las presencias del local.
// Reglas puras: la base de datos y el cálculo con fechas viven en packages/database/src/sueldos.ts.
import { aCentavos } from "./catalogo.ts";
import { validarFecha } from "./agenda.ts";
import { normalizarTexto } from "./gastos.ts";

export const TIPOS_MODALIDAD = ["COMISION", "SUELDO", "HORA", "SUELDO_COMISION"] as const;
export type TipoModalidad = (typeof TIPOS_MODALIDAD)[number];
export const NOMBRE_MODALIDAD: Record<TipoModalidad, string> = {
  COMISION: "Comisión", SUELDO: "Sueldo mensual", HORA: "Por hora", SUELDO_COMISION: "Sueldo + comisión",
};

/** Una modalidad desde una fecha (local, inclusive) hasta que empieza la siguiente. */
export type Modalidad = { id: string; tipo: TipoModalidad; desde: string; sueldoMensual: bigint | null; tarifaHora: bigint | null };

/** Valida el alta de una modalidad: el importe que corresponde al tipo, y la fecha. */
export function validarModalidad(d: { tipo: string; sueldoMensual?: string | null; tarifaHora?: string | null; desde: string }):
  { error: string } | { tipo: TipoModalidad; sueldoMensual: bigint | null; tarifaHora: bigint | null; desde: string } {
  if (!(TIPOS_MODALIDAD as readonly string[]).includes(d.tipo)) return { error: "Elegí la modalidad de pago" };
  const tipo = d.tipo as TipoModalidad;
  if (!validarFecha(d.desde)) return { error: "Indicá desde qué fecha rige" };
  const conSueldo = tipo === "SUELDO" || tipo === "SUELDO_COMISION";
  const sueldo = conSueldo ? aCentavos(d.sueldoMensual ?? "") : null;
  if (conSueldo && !sueldo) return { error: "Indicá el sueldo mensual" };
  const tarifa = tipo === "HORA" ? aCentavos(d.tarifaHora ?? "") : null;
  if (tipo === "HORA" && !tarifa) return { error: "Indicá cuánto se paga la hora" };
  return { tipo, sueldoMensual: sueldo, tarifaHora: tarifa, desde: d.desde };
}

/** La modalidad que rige ese día: la última que empezó ese día o antes. null: ninguna (se paga por comisión, como siempre). */
export function modalidadDelDia(modalidades: readonly Modalidad[], fecha: string): Modalidad | null {
  let vigente: Modalidad | null = null;
  for (const m of modalidades) if (m.desde <= fecha && (!vigente || m.desde >= vigente.desde)) vigente = m;
  return vigente;
}

/** ¿Ese día sus servicios van a comisión? Sin modalidad cargada, sí. */
export const vaAComision = (m: Modalidad | null) => !m || m.tipo === "COMISION" || m.tipo === "SUELDO_COMISION";

const diasDelMes = (fecha: string) => { const [a, m] = fecha.split("-").map(Number); return new Date(Date.UTC(a!, m!, 0)).getUTCDate(); };
const siguiente = (fecha: string) => { const d = new Date(`${fecha}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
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

export type LineaHoras = { modalidadId: string; fecha: string; minutos: number; base: bigint; monto: bigint };

/** Las horas del período: un renglón por día con presencia en que rige «por hora». Monto = tarifa × minutos / 60. */
export function lineasHoras(dias: readonly { fecha: string; minutos: number }[], modalidades: readonly Modalidad[]): LineaHoras[] {
  return dias.flatMap(d => {
    const m = modalidadDelDia(modalidades, d.fecha);
    if (m?.tipo !== "HORA" || !m.tarifaHora || d.minutos <= 0) return [];
    return [{ modalidadId: m.id, fecha: d.fecha, minutos: d.minutos, base: m.tarifaHora, monto: prorrata(m.tarifaHora, BigInt(d.minutos), 60n) }];
  });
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

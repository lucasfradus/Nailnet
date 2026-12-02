// L01 · Comisiones de las profesionales (D10, doc 33). Reglas puras: qué porcentaje rige para un servicio,
// cuánto cobra la profesional por él y el resumen del período. Importes en centavos (bigint) y porcentajes
// en centésimas de punto (3000n = 30 %), como el ajuste de los medios de pago. Nunca Number.
//
// Definido con el usuario el 2026-12-01:
// - Va a comisión la combinación profesional + servicio (o categoría): cada profesional tiene sus reglas.
// - La base es siempre el precio en efectivo del servicio en la sede al momento de la venta, aunque la
//   clienta haya pagado con tarjeta o con descuento. Queda congelada en el ítem de la venta.
// - Un servicio bonificado (trabajo mal hecho por otra profesional que se rehace sin cargo) no paga comisión.
// - Solo suma lo que está cobrado por completo; lo pendiente de cobro se muestra aparte.
import { normalizarTexto } from "./gastos.ts";

/** Porcentaje que se propone al agregar una regla: 30 %. */
export const PORCENTAJE_POR_DEFECTO = 3000n;
export const MAX_REGLAS_PROFESIONAL = 200;
export const MAX_DIAS_PERIODO = 93;

const PORCENTAJE = /^\d{1,3}([.,]\d{1,2})?$/;

/** «30», «27,5», «30 %» → centésimas de punto. Mayor a 0 y hasta 100. null si es inválido o está vacío. */
export function aPorcentajeComision(texto: string | null | undefined): bigint | null {
  const t = (texto ?? "").trim().replace(/\s|%/g, "");
  if (!PORCENTAJE.test(t)) return null;
  const [entero, dec = ""] = t.split(/[.,]/);
  const valor = BigInt(entero!) * 100n + BigInt(dec.padEnd(2, "0"));
  return valor > 0n && valor <= 10000n ? valor : null;
}

/** Para Prisma Decimal(5,2): 3000n → «30.00». */
export function porcentajeDecimal(p: bigint): string {
  return `${p / 100n}.${(p % 100n).toString().padStart(2, "0")}`;
}

/** Desde Decimal(5,2) («30.00» o «27.5»). */
export function desdePorcentajeDecimal(texto: string): bigint {
  const [entero, dec = ""] = texto.split(".");
  return BigInt(entero!) * 100n + BigInt(dec.padEnd(2, "0").slice(0, 2));
}

/** «30 %», «27,5 %». */
export function textoPorcentaje(p: bigint): string {
  const dec = p % 100n;
  return `${p / 100n}${dec ? `,${dec.toString().padStart(2, "0").replace(/0$/, "")}` : ""} %`;
}

/** Para un campo editable: «30» o «27,5». */
export function porcentajeEditable(p: bigint): string {
  return textoPorcentaje(p).replace(" %", "");
}

/** Regla de una profesional: por servicio o por categoría (exactamente uno de los dos). */
export type ReglaComision = { servicioId: string | null; categoriaId: string | null; porcentaje: bigint };

/**
 * Porcentaje que rige para un servicio: la regla del servicio y, si no hay, la de su categoría. null: ese
 * servicio no va a comisión para esa profesional.
 */
export function porcentajeAplicable(reglas: readonly ReglaComision[], servicioId: string, categoriaId: string | null): bigint | null {
  return reglas.find(r => r.servicioId === servicioId)?.porcentaje
    ?? (categoriaId ? reglas.find(r => r.categoriaId === categoriaId && !r.servicioId)?.porcentaje : undefined)
    ?? null;
}

/** Comisión al centavo, mitad hacia arriba: base × porcentaje. */
export function comisionDe(base: bigint, porcentaje: bigint): bigint {
  if (base <= 0n || porcentaje <= 0n) return 0n;
  const num = base * porcentaje;
  const q = num / 10000n, r = num % 10000n;
  return r * 2n >= 10000n ? q + 1n : q;
}

/**
 * Cómo queda un servicio para la profesional:
 * - A_COBRAR: va a comisión y la venta está cobrada por completo.
 * - PENDIENTE: va a comisión pero la clienta todavía debe parte (se cobra cuando se complete).
 * - BONIFICADO: no se le cobró a la clienta; no paga comisión.
 * - SIN_COMISION: ese servicio no va a comisión para ella.
 */
export type EstadoComision = "A_COBRAR" | "PENDIENTE" | "BONIFICADO" | "SIN_COMISION";

export type ServicioRealizado = {
  estadoVenta: "PENDIENTE" | "COMPLETADA";
  bonificado: boolean;
  /** Precio en efectivo congelado en la venta (null en ventas anteriores a las comisiones). */
  base: bigint | null;
  /** Porcentaje congelado en la venta (null: no va a comisión). */
  porcentaje: bigint | null;
};

export function estadoComision(s: ServicioRealizado): EstadoComision {
  if (s.bonificado) return "BONIFICADO";
  if (s.porcentaje === null || s.base === null) return "SIN_COMISION";
  return s.estadoVenta === "COMPLETADA" ? "A_COBRAR" : "PENDIENTE";
}

/** Lo que la profesional cobra por el servicio (0 si es bonificado o no va a comisión). */
export function comisionServicio(s: ServicioRealizado): bigint {
  const estado = estadoComision(s);
  return estado === "A_COBRAR" || estado === "PENDIENTE" ? comisionDe(s.base!, s.porcentaje!) : 0n;
}

export type ResumenComisiones = {
  /** Todos los servicios hechos en el período (sin las ventas anuladas). */
  realizados: number;
  aCobrar: { servicios: number; base: bigint; comision: bigint };
  pendientes: { servicios: number; comision: bigint };
  bonificados: number;
  sinComision: number;
};

export function resumirComisiones(servicios: readonly ServicioRealizado[]): ResumenComisiones {
  const r: ResumenComisiones = { realizados: servicios.length, aCobrar: { servicios: 0, base: 0n, comision: 0n }, pendientes: { servicios: 0, comision: 0n }, bonificados: 0, sinComision: 0 };
  for (const s of servicios) {
    const estado = estadoComision(s);
    if (estado === "A_COBRAR") { r.aCobrar.servicios++; r.aCobrar.base += s.base!; r.aCobrar.comision += comisionServicio(s); }
    else if (estado === "PENDIENTE") { r.pendientes.servicios++; r.pendientes.comision += comisionServicio(s); }
    else if (estado === "BONIFICADO") r.bonificados++;
    else r.sinComision++;
  }
  return r;
}

export const MOTIVOS_BONIFICACION = ["Trabajo mal realizado por otra profesional", "Retoque en garantía", "Cortesía del local"] as const;

/** Motivo de un servicio bonificado: de 3 a 200 caracteres. */
export function validarMotivoBonificacion(texto: string | null | undefined): { error: string } | { motivo: string } {
  const m = normalizarTexto(texto);
  return m.length >= 3 && m.length <= 200 ? { motivo: m } : { error: "Indicá el motivo de la bonificación (de 3 a 200 caracteres)" };
}

/** Período de consulta: fechas locales AAAA-MM-DD, desde ≤ hasta, hasta 93 días (un trimestre). */
export function validarPeriodo(desde: string, hasta: string): { error: string } | { desde: string; hasta: string } {
  const valida = (f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(Date.parse(`${f}T00:00:00Z`)) && new Date(`${f}T00:00:00Z`).toISOString().startsWith(f);
  if (!valida(desde) || !valida(hasta)) return { error: "Fechas inválidas" };
  if (desde > hasta) return { error: "La fecha «desde» es posterior a «hasta»" };
  const dias = (Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000 + 1;
  if (dias > MAX_DIAS_PERIODO) return { error: `El período es de hasta ${MAX_DIAS_PERIODO} días` };
  return { desde, hasta };
}

/** Atajos de período a partir de hoy (fecha local): esta semana (lunes a hoy), quincena, mes y mes anterior. */
export function periodosRapidos(hoy: string): { clave: string; etiqueta: string; desde: string; hasta: string }[] {
  const d = new Date(`${hoy}T00:00:00Z`);
  const f = (x: Date) => x.toISOString().slice(0, 10);
  const lunes = new Date(d); lunes.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const [a, m, dia] = hoy.split("-").map(Number) as [number, number, number];
  const mes = (n: number) => String(n).padStart(2, "0");
  const finMesAnterior = new Date(Date.UTC(a, m - 1, 0));
  const quincena = { desde: `${a}-${mes(m)}-${dia <= 15 ? "01" : "16"}`, hasta: hoy };
  return [
    { clave: "semana", etiqueta: "Esta semana", desde: f(lunes), hasta: hoy },
    { clave: "quincena", etiqueta: "Esta quincena", ...quincena },
    { clave: "mes", etiqueta: "Este mes", desde: `${a}-${mes(m)}-01`, hasta: hoy },
    { clave: "anterior", etiqueta: "Mes anterior", desde: f(new Date(Date.UTC(finMesAnterior.getUTCFullYear(), finMesAnterior.getUTCMonth(), 1))), hasta: f(finMesAnterior) },
  ];
}

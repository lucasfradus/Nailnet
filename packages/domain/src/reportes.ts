// L03 · Reportes. Funciones puras: prorrateo de descuentos, tasas y CSV. Ver docs/30-reportes.md.
import { importe } from "./catalogo.ts";

/**
 * Reparte el descuento de una venta entre sus líneas en proporción a su subtotal. La suma da exacta:
 * los centavos que sobran del redondeo van a las líneas con mayor resto (a igual resto, la primera).
 */
export function prorratearDescuento(subtotales: readonly bigint[], descuento: bigint): bigint[] {
  const total = subtotales.reduce((a, b) => a + b, 0n);
  if (total <= 0n || descuento === 0n) return subtotales.map(() => 0n);
  const partes = subtotales.map(s => (s * descuento) / total);
  let resto = descuento - partes.reduce((a, b) => a + b, 0n);
  const orden = subtotales.map((s, i) => ({ i, r: (s * descuento) % total })).sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of orden) {
    if (resto === 0n) break;
    partes[i]! += 1n;
    resto -= 1n;
  }
  return partes;
}

/** Porcentaje con un decimal; null si no hay denominador (se muestra «—», no 0 %). */
export function porcentaje(parte: number, total: number): number | null {
  return total > 0 ? Math.round((1000 * parte) / total) / 10 : null;
}

/** Promedio con un decimal; null sin datos (se muestra «—»). */
export function promedio(valores: readonly number[]): number | null {
  return valores.length ? Math.round((10 * valores.reduce((a, b) => a + b, 0)) / valores.length) / 10 : null;
}

/**
 * Minutos de un intervalo [desde, hasta) que caen dentro de la ventana del período. Un intervalo
 * abierto (una presencia sin salida) cuenta hasta `ahora`; nada cuenta después de `ahora`.
 */
export function minutosEnVentana(desde: number, hasta: number | null, ventana: { desde: number; hasta: number }, ahora: number): number {
  const fin = Math.min(hasta ?? ahora, ventana.hasta, ahora);
  return Math.max(0, fin - Math.max(desde, ventana.desde)) / 60_000;
}

// ─── Dashboard (doc 48): el mes en curso contra el mismo tramo del anterior ────

/**
 * El mismo tramo del mes anterior: del 1 al mismo número de día que `hoy`, sin pasar del último día de ese
 * mes (el 31 de marzo se compara con el 1 al 28 o 29 de febrero). Comparar contra el mes completo daría
 * siempre para abajo hasta el último día.
 */
export function mismoTramoMesAnterior(hoy: string): { desde: string; hasta: string } {
  const [y, m, d] = hoy.split("-").map(Number) as [number, number, number];
  const anio = m === 1 ? y - 1 : y, mes = m === 1 ? 12 : m - 1;
  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const mm = String(mes).padStart(2, "0");
  return { desde: `${anio}-${mm}-01`, hasta: `${anio}-${mm}-${String(Math.min(d, ultimo)).padStart(2, "0")}` };
}

/** Variación porcentual con un decimal; null si el anterior es cero o no hay dato (se muestra «—»). */
export function variacion(actual: number | bigint | null, anterior: number | bigint | null): number | null {
  if (actual === null || anterior === null) return null;
  const a = Number(actual), b = Number(anterior);
  return b === 0 ? null : Math.round((1000 * (a - b)) / Math.abs(b)) / 10;
}

/** Diferencia en puntos entre dos porcentajes, con un decimal; null si falta alguno. */
export function diferenciaPuntos(actual: number | null, anterior: number | null): number | null {
  return actual === null || anterior === null ? null : Math.round(10 * (actual - anterior)) / 10;
}

// ─── CSV ──────────────────────────────────────────────────────────────────────
// Pensado para abrirse con doble clic en Excel con configuración regional argentina: separador «;»,
// coma decimal y BOM UTF-8 para que respete los acentos.

export type Celda = string | number | bigint | null;

// Un texto que empieza así puede ejecutarse como fórmula al abrir el archivo (inyección CSV).
const FORMULA = /^[=+\-@\t\r]/;

/** Dinero en centavos → «1234,50». */
export const pesosCsv = (centavos: bigint) => importe(centavos).replace(".", ",");

export function celdaCsv(valor: Celda): string {
  let t = valor === null ? "" : typeof valor === "bigint" ? pesosCsv(valor) : typeof valor === "number" ? String(valor).replace(".", ",") : valor;
  if (typeof valor === "string" && FORMULA.test(t)) t = `'${t}`;
  return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export function aCsv(encabezados: readonly string[], filas: readonly (readonly Celda[])[]): string {
  return "﻿" + [encabezados, ...filas].map(f => f.map(celdaCsv).join(";")).join("\r\n") + "\r\n";
}

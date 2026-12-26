/**
 * Uniformes del staff (doc 61, D36, definido por el usuario el 2026-12-26): qué tiene cada persona, desde cuándo y qué
 * hay que comprar. Cada prenda y talle es un producto del Stock; estas son las reglas de las entregas y las bajas.
 */
import { validarFecha } from "./agenda.ts";

export const PRENDAS = ["AMBO", "PANTALON"] as const;
export type Prenda = (typeof PRENDAS)[number];
export const TALLES = ["XS", "S", "M", "L", "XL", "XXL"] as const;
export type Talle = (typeof TALLES)[number];
export const NOMBRE_PRENDA: Record<Prenda, string> = { AMBO: "Ambo", PANTALON: "Pantalón" };
export const nombrePrenda = (p: { prenda: Prenda; talle: Talle }) => `${NOMBRE_PRENDA[p.prenda]} ${p.talle}`;

/** Un juego completo: lo que propone la entrega. */
export const JUEGO: Record<Prenda, number> = { AMBO: 2, PANTALON: 2 };
const MAXIMO = 20;

export type LineaUniforme = { prenda: Prenda; talle: Talle; cantidad: number };
export const ordenPrenda = (a: { prenda: Prenda; talle: Talle }, b: { prenda: Prenda; talle: Talle }) =>
  PRENDAS.indexOf(a.prenda) - PRENDAS.indexOf(b.prenda) || TALLES.indexOf(a.talle) - TALLES.indexOf(b.talle);
/** «Ambo M × 2 · Pantalón L × 2». */
export const resumenPrendas = (ls: readonly LineaUniforme[]) => ls.map(l => `${nombrePrenda(l)} × ${l.cantidad}`).join(" · ");

/** Junta por prenda y talle, en orden. */
export function agruparPrendas(ls: readonly LineaUniforme[]): LineaUniforme[] {
  const m = new Map<string, LineaUniforme>();
  for (const l of ls) { const k = `${l.prenda}|${l.talle}`, x = m.get(k); if (x) x.cantidad += l.cantidad; else m.set(k, { prenda: l.prenda, talle: l.talle, cantidad: l.cantidad }); }
  return [...m.values()].filter(l => l.cantidad > 0).sort(ordenPrenda);
}

/** Lo que se entrega. Una fila en 0 no cuenta: sirve para entregar solo una de las dos prendas. */
export function validarPrendas(filas: readonly { prenda: string; talle: string; cantidad: string | number }[]): { lineas: LineaUniforme[] } | { error: string } {
  const lineas: LineaUniforme[] = [];
  for (const f of filas) {
    if (!(PRENDAS as readonly string[]).includes(f.prenda)) return { error: "Prenda inválida" };
    const prenda = f.prenda as Prenda, texto = String(f.cantidad).trim() || "0";
    if (!/^\d{1,3}$/.test(texto)) return { error: `Cantidad inválida en ${NOMBRE_PRENDA[prenda]}: va un número entero` };
    const cantidad = Number(texto);
    if (!cantidad) continue;
    if (cantidad > MAXIMO) return { error: `Hasta ${MAXIMO} por prenda y talle` };
    if (!(TALLES as readonly string[]).includes(f.talle)) return { error: `Elegí el talle de ${NOMBRE_PRENDA[prenda]}` };
    if (lineas.some(l => l.prenda === prenda && l.talle === f.talle)) return { error: `${NOMBRE_PRENDA[prenda]} ${f.talle} está dos veces: sumá las cantidades en una sola fila` };
    lineas.push({ prenda, talle: f.talle as Talle, cantidad });
  }
  return lineas.length ? { lineas: lineas.sort(ordenPrenda) } : { error: "Indicá al menos una prenda" };
}

/** Un juego con el último talle que recibió de cada prenda. Sin entregas, el talle queda para elegir. */
export function proponerJuego(ultimoTalle: Partial<Record<Prenda, Talle>>) {
  return PRENDAS.map(prenda => ({ prenda, talle: ultimoTalle[prenda] ?? null, cantidad: JUEGO[prenda] }));
}

/** Ni futura ni anterior a `desde` (en una devolución, el día de la entrega). */
export function validarFechaUniforme(fecha: string, hoy: string, desde = "2000-01-01"): string | null {
  if (!validarFecha(fecha)) return "Fecha inválida";
  if (fecha > hoy) return "La fecha no puede ser futura";
  if (fecha < desde) return desde === "2000-01-01" ? "Fecha inválida" : "La fecha no puede ser anterior a la entrega";
  return null;
}

// ─── Bajas: devolución, rotura y pérdida ──────────────────────────────────────

/** Solo DEVOLUCION vuelve al stock. DESCARTE: la devolvió, pero no sirve para otra persona. */
export const TIPOS_BAJA = ["DEVOLUCION", "DESCARTE", "ROTURA", "PERDIDA"] as const;
export type TipoBaja = (typeof TIPOS_BAJA)[number];

const limpiar = (t: string | null | undefined) => (t ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
export function validarNota(nota: string | null | undefined): { nota: string | null } | { error: string } {
  const n = limpiar(nota);
  return n.length > 300 ? { error: "La nota admite hasta 300 caracteres" } : { nota: n || null };
}
export function validarMotivoUniforme(motivo: string | null | undefined): { motivo: string } | { error: string } {
  const m = limpiar(motivo);
  return m.length < 3 || m.length > 300 ? { error: "Indicá el motivo (de 3 a 300 caracteres)" } : { motivo: m };
}
export function validarBaja(b: { tipo: string; cantidad: string; motivo?: string | null }, quedan: number): { tipo: TipoBaja; cantidad: number; motivo: string | null } | { error: string } {
  if (!(TIPOS_BAJA as readonly string[]).includes(b.tipo)) return { error: "Elegí qué pasó con la prenda" };
  const tipo = b.tipo as TipoBaja;
  if (!/^\d{1,3}$/.test(b.cantidad.trim()) || !Number(b.cantidad)) return { error: "Cantidad inválida" };
  const cantidad = Number(b.cantidad);
  if (cantidad > quedan) return { error: quedan ? `Solo tiene ${quedan} de esa entrega` : "Ya no tiene esa prenda" };
  if ((tipo === "ROTURA" || tipo === "PERDIDA") || limpiar(b.motivo)) {
    const m = validarMotivoUniforme(b.motivo);
    return "error" in m ? m : { tipo, cantidad, motivo: m.motivo };
  }
  return { tipo, cantidad, motivo: null };
}

// ─── Recibo ───────────────────────────────────────────────────────────────────

/** Lo que dice el recibo de una entrega, congelado al generarla (doc 60). */
export type ContenidoReciboUniforme = {
  organizacion: string; sede: string; nombre: string; fecha: string;
  /** Ya lo tenía: se cargó después, sin descontar stock. */
  anterior: boolean;
  prendas: LineaUniforme[]; nota: string | null;
};

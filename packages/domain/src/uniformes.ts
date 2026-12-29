/**
 * Uniformes del staff (doc 61, D36, definido por el usuario el 2026-12-26): qué tiene cada persona, desde cuándo y qué
 * hay que comprar. Cada prenda y talle es un producto del Stock; estas son las reglas de las entregas y las bajas.
 */
import { validarFecha } from "./agenda.ts";

/** `prenda` es el nombre: lo que se lee en pantalla y lo que queda escrito en el recibo. */
export type LineaUniforme = { prenda: string; talle: string; cantidad: number };
// Hasta el 2026-12-28 los recibos guardaban el código de la prenda. Son inmutables: se siguen leyendo como se firmaron.
const NOMBRE_VIEJO: Record<string, string> = { AMBO: "Ambo", PANTALON: "Pantalón" };
export const nombrePrenda = (p: { prenda: string; talle: string }) => `${NOMBRE_VIEJO[p.prenda] ?? p.prenda} ${p.talle}`;
/** «Chaqueta 42 × 2 · Pantalón 44 × 2». */
export const resumenPrendas = (ls: readonly LineaUniforme[]) => ls.map(l => `${nombrePrenda(l)} × ${l.cantidad}`).join(" · ");

// ─── Prendas y talles ─────────────────────────────────────────────────────────

/** Una prenda con los talles que se pueden comprar y entregar. Cada talle es un producto del Stock. */
export type PrendaCatalogo = { id: string; nombre: string; porJuego: number; talles: { productoId: string; talle: string }[] };
const MAXIMO = 20;

const LETRAS = ["XXXS", "XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL", "XXXXL"];
/** Primero las letras (de XS a XXL), después los números de menor a mayor y al final el resto. */
export function compararTalles(a: string, b: string) {
  const grupo = (t: string) => LETRAS.includes(t) ? 0 : /^\d/.test(t) ? 1 : 2;
  return grupo(a) - grupo(b) || LETRAS.indexOf(a) - LETRAS.indexOf(b) || a.localeCompare(b, "es", { numeric: true });
}
type ConOrden = { posicion: number; talle: string };
export const ordenPrenda = (a: ConOrden, b: ConOrden) => a.posicion - b.posicion || compararTalles(a.talle, b.talle);

/** Talles escritos separados por coma: «40, 42, 44» o «S, M, L». También con espacios, si son números o letras de talle. */
export function leerTalles(texto: string | null | undefined): { talles: string[] } | { error: string } {
  const partes = (texto ?? "").normalize("NFC").toUpperCase().split(/[,;\n]/).flatMap(p => {
    const palabras = p.trim().split(/\s+/).filter(Boolean);
    return palabras.every(x => /^\d+$/.test(x) || LETRAS.includes(x)) ? palabras : [palabras.join(" ")];
  });
  const talles = [...new Set(partes)];
  const mal = talles.find(t => t.length > 10 || !/^[\p{L}\d][\p{L}\d ./-]*$/u.test(t));
  if (mal) return { error: `Talle inválido: «${mal}». Hasta 10 letras o números, separados por coma` };
  return talles.length > 30 ? { error: "Hasta 30 talles por vez" } : { talles };
}

export function validarPrenda(p: { nombre: string; porJuego: string | number }): { nombre: string; porJuego: number } | { error: string } {
  const nombre = limpiar(p.nombre), texto = String(p.porJuego).trim() || "0";
  if (nombre.length < 2 || nombre.length > 40) return { error: "El nombre de la prenda va de 2 a 40 caracteres" };
  if (!/^\d{1,3}$/.test(texto) || Number(texto) > MAXIMO) return { error: `Cuántas lleva un juego: un número entero de 0 a ${MAXIMO}` };
  return { nombre, porJuego: Number(texto) };
}
/** Dos nombres que se leen igual: «Pantalón» y «pantalon». */
export const mismoNombre = (a: string, b: string) => { const n = (t: string) => limpiar(t).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase(); return n(a) === n(b); };

// ─── Entregas ─────────────────────────────────────────────────────────────────

/** Junta por prenda y talle, en orden. */
export function agruparPrendas(ls: readonly (LineaUniforme & ConOrden)[]): LineaUniforme[] {
  const m = new Map<string, LineaUniforme & ConOrden>();
  for (const l of ls) { const k = `${l.prenda}|${l.talle}`, x = m.get(k); if (x) x.cantidad += l.cantidad; else m.set(k, { ...l }); }
  return [...m.values()].filter(l => l.cantidad > 0).sort(ordenPrenda).map(({ prenda, talle, cantidad }) => ({ prenda, talle, cantidad }));
}

/** Lo que se entrega, contra las prendas en uso. `prenda` es su id. Una fila en 0 no cuenta: sirve para entregar solo una. */
export function validarPrendas(filas: readonly { prenda: string; talle: string; cantidad: string | number }[], catalogo: readonly PrendaCatalogo[]): { lineas: (LineaUniforme & { productoId: string })[] } | { error: string } {
  const lineas: (LineaUniforme & ConOrden & { productoId: string })[] = [];
  for (const f of filas) {
    const posicion = catalogo.findIndex(p => p.id === f.prenda), prenda = catalogo[posicion], texto = String(f.cantidad).trim() || "0";
    if (!prenda) return { error: "Prenda inválida. Recargá la página: puede haber cambiado" };
    if (!/^\d{1,3}$/.test(texto)) return { error: `Cantidad inválida en ${prenda.nombre}: va un número entero` };
    const cantidad = Number(texto);
    if (!cantidad) continue;
    if (cantidad > MAXIMO) return { error: `Hasta ${MAXIMO} por prenda y talle` };
    const talle = prenda.talles.find(t => t.talle === f.talle);
    if (!talle) return { error: `Elegí el talle de ${prenda.nombre}` };
    if (lineas.some(l => l.productoId === talle.productoId)) return { error: `${prenda.nombre} ${f.talle} está dos veces: sumá las cantidades en una sola fila` };
    lineas.push({ productoId: talle.productoId, prenda: prenda.nombre, talle: talle.talle, cantidad, posicion });
  }
  return lineas.length ? { lineas: lineas.sort(ordenPrenda).map(({ productoId, prenda, talle, cantidad }) => ({ productoId, prenda, talle, cantidad })) } : { error: "Indicá al menos una prenda" };
}

/** Un juego con el último talle que recibió de cada prenda. Si no recibió o ese talle ya no se usa, queda para elegir. */
export function proponerJuego(catalogo: readonly PrendaCatalogo[], ultimoTalle: ReadonlyMap<string, string>) {
  return catalogo.filter(p => p.porJuego > 0).map(p => ({ prenda: p.id, talle: p.talles.find(t => t.talle === ultimoTalle.get(p.id))?.talle ?? null, cantidad: p.porJuego }));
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

import { randomInt } from "node:crypto";

/**
 * Gift cards (reunión con Sicurella, 2026-12-02; doc 35). Reglas puras: código, vigencia, estado y los datos
 * que se cargan al venderla. Regala servicios (no un monto), vale solo en la sede que la vendió, vence a los
 * 6 meses y sus servicios se canjean de a uno.
 */

/** Sin I, L, O, 0 ni 1: el código se dicta y se tipea, y esos se confunden. */
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const VIGENCIA_GIFT_CARD_MESES = 6;
export const MAX_SERVICIOS_GIFT_CARD = 6;

/** «SIC-K7MQ-4XTB»: 31^8 combinaciones, al azar criptográfico. */
export function generarCodigoGiftCard(): string {
  const parte = () => Array.from({ length: 4 }, () => ALFABETO[randomInt(ALFABETO.length)]).join("");
  return `SIC-${parte()}-${parte()}`;
}

/**
 * Lo que tipea recepción, al formato guardado: sin importar mayúsculas, espacios ni guiones, con o sin el
 * «SIC». Devuelve null si no puede ser un código (largo distinto o letras fuera del alfabeto).
 */
export function normalizarCodigoGiftCard(texto: string): string | null {
  const limpio = texto.toUpperCase().replace(/[\s-]/g, "").replace(/^SIC/, "");
  if (limpio.length !== 8 || [...limpio].some(c => !ALFABETO.includes(c))) return null;
  return `SIC-${limpio.slice(0, 4)}-${limpio.slice(4)}`;
}

/** Vence a los 6 meses del mismo día (si ese día no existe, el último del mes). */
export function vencimientoGiftCard(emitida: Date, meses = VIGENCIA_GIFT_CARD_MESES): Date {
  const d = new Date(emitida);
  const dia = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + meses);
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dia, ultimo));
  return d;
}

export type EstadoGiftCard = "VIGENTE" | "USADA" | "VENCIDA" | "ANULADA";
export const ESTADOS_GIFT_CARD: Record<EstadoGiftCard, string> = { VIGENTE: "Vigente", USADA: "Usada", VENCIDA: "Vencida", ANULADA: "Anulada" };

/** Anulada pesa más que todo; usada (todos los servicios canjeados), más que vencida. */
export function estadoGiftCard(g: { anuladaEn: Date | null; venceEn: Date; items: readonly { canjeadoEn: Date | null }[] }, ahora = new Date()): EstadoGiftCard {
  if (g.anuladaEn) return "ANULADA";
  if (g.items.every(i => i.canjeadoEn)) return "USADA";
  if (g.venceEn <= ahora) return "VENCIDA";
  return "VIGENTE";
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const texto = (v: string | null | undefined, max: number) => { const t = (v ?? "").normalize("NFC").trim().replace(/\s+/g, " "); return t ? t.slice(0, max) : null; };

export type DatosGiftCard = { servicioIds: string[]; comprador: string; destinatario?: string | null; email?: string | null; mensaje?: string | null };
export type GiftCardValida = { servicioIds: string[]; comprador: string; destinatario: string | null; email: string | null; mensaje: string | null };

/** Quién la compra (obligatorio), para quién y a qué email se manda el código (opcionales), y un mensaje. */
export function validarGiftCard(d: DatosGiftCard): { error: string } | { datos: GiftCardValida } {
  if (!d.servicioIds.length) return { error: "Elegí al menos un servicio para la gift card" };
  if (d.servicioIds.length > MAX_SERVICIOS_GIFT_CARD) return { error: `Hasta ${MAX_SERVICIOS_GIFT_CARD} servicios por gift card` };
  const comprador = texto(d.comprador, 80);
  if (!comprador) return { error: "Indicá quién compra la gift card" };
  const email = texto(d.email, 254)?.toLowerCase() ?? null;
  if (email && !EMAIL.test(email)) return { error: "Email inválido" };
  const mensaje = d.mensaje ? d.mensaje.normalize("NFC").trim().slice(0, 300) || null : null;
  return { datos: { servicioIds: d.servicioIds, comprador, destinatario: texto(d.destinatario, 80), email, mensaje } };
}

// Origen de una reserva web (doc 67). Funciones puras: el servidor decide el origen, nunca el navegador.

export type OrigenWeb = "META_PAGO" | "ORGANICO" | "OTRO" | "SIN_IDENTIFICAR";
type Visita = { utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; utmContent: string | null; utmTerm: string | null; visitaEn: string };

const es = (v: string | null, esperado: string) => v?.trim().toLowerCase() === esperado;

/**
 * Un `fbclid` solo no alcanza para `META_PAGO`: Meta también lo agrega a los links orgánicos. Sin UTM es
 * `SIN_IDENTIFICAR`, nunca orgánico.
 */
export function clasificarVisita(v: Visita | null): OrigenWeb {
  if (!v) return "SIN_IDENTIFICAR";
  if (es(v.utmSource, "meta") && es(v.utmMedium, "paid")) return "META_PAGO";
  if (es(v.utmMedium, "organic")) return "ORGANICO";
  return v.utmSource || v.utmMedium || v.utmCampaign || v.utmContent || v.utmTerm ? "OTRO" : "SIN_IDENTIFICAR";
}

/**
 * Visita a la que se atribuye la reserva y su origen. Una visita vencida no cuenta aunque el navegador la mande (una
 * pestaña abierta hace días): se pasa a la última, y sin ninguna vigente la reserva queda sin identificar.
 */
export function atribuirReserva<V extends Visita>(o: { principal: V; ultima: V | null } | null | undefined, ahora: Date, vidaMs: number): { visita: V | null; ultima: V | null; origen: OrigenWeb } {
  const vigente = (v: V | null | undefined) => (v && ahora.getTime() - Date.parse(v.visitaEn) <= vidaMs ? v : null);
  const principal = vigente(o?.principal), ultima = vigente(o?.ultima);
  const visita = principal ?? ultima;
  return { visita, ultima: principal ? ultima : null, origen: clasificarVisita(visita) };
}

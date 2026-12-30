import { VIDA_VISITA_MS, tieneUtm, validarOrigen, validarVisita, type OrigenPortal, type VisitaPortal } from "@nailnet/contracts/publico";

/**
 * De dónde vino la visita (doc 67). Se lee al abrir el portal y queda 7 días en este navegador; viaja con la reserva y
 * el servidor decide el origen. Sin almacenamiento queda en memoria: sirve si se reserva en la misma visita.
 */
const CLAVE = "nailnet.origen";
let enMemoria: OrigenPortal | null = null;

type Almacen = Pick<Storage, "getItem" | "setItem">;
/** Con las cookies bloqueadas, el solo hecho de nombrar `localStorage` tira un error. */
const almacenPropio = (): Almacen | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

/** La visita actual. Null al volver de Mercado Pago: es la misma visita, no una nueva. */
export function leerVisita(url: URL, referrer: string, ahora: Date): VisitaPortal | null {
  const q = url.searchParams;
  if (q.get("pago") === "retorno" || q.get("giftcard") === "retorno") return null;
  let externo: string | null = null;
  // Sin la consulta: puede traer datos de la otra página.
  try { const r = new URL(referrer); if (r.host !== url.host) externo = r.origin + r.pathname; } catch { /* sin referrer */ }
  return validarVisita({
    utmSource: q.get("utm_source"), utmMedium: q.get("utm_medium"), utmCampaign: q.get("utm_campaign"), utmContent: q.get("utm_content"), utmTerm: q.get("utm_term"),
    campaignId: q.get("campaign_id"), adsetId: q.get("adset_id"), adId: q.get("ad_id"), fbclid: q.get("fbclid"), referrer: externo, visitaEn: ahora.toISOString(),
  });
}

const vigente = (v: VisitaPortal | null | undefined, ahora: Date) => (v && ahora.getTime() - Date.parse(v.visitaEn) <= VIDA_VISITA_MS ? v : null);
const esPaga = (v: VisitaPortal) => v.utmMedium?.toLowerCase() === "paid";
/** Recargar o reabrir una pestaña repite la dirección del anuncio: es el mismo clic y no renueva los 7 días. */
const mismoClic = (a: VisitaPortal, b: VisitaPortal) => !!a.fbclid && a.fbclid === b.fbclid && a.utmSource === b.utmSource && a.utmCampaign === b.utmCampaign;

/** Qué queda guardado después de una visita. Un anuncio solo lo reemplaza otro; una visita sin UTM no borra nada. */
export function combinar(previo: OrigenPortal | null, nueva: VisitaPortal, ahora: Date): OrigenPortal {
  if (previo && mismoClic(previo.principal, nueva)) return previo;
  const principal = vigente(previo?.principal, ahora), ultima = vigente(previo?.ultima, ahora);
  const actual = principal ? { principal, ultima } : ultima ? { principal: ultima, ultima: null } : null;
  if (!actual) return { principal: nueva, ultima: null };
  if (!tieneUtm(nueva)) return tieneUtm(actual.principal) || !(nueva.fbclid || nueva.referrer) ? actual : { principal: nueva, ultima: null };
  if (esPaga(actual.principal) && !esPaga(nueva)) return { principal: actual.principal, ultima: nueva };
  return { principal: nueva, ultima: null };
}

function leerGuardado(almacen: Almacen | undefined): OrigenPortal | null {
  try { return validarOrigen(JSON.parse(almacen?.getItem(CLAVE) ?? "null")) ?? null; } catch { return null; }
}

/** Se llama una vez al abrir el portal. Nunca tira: medir no puede impedir reservar. */
export function capturarOrigen(direccion = window.location.href, referrer = document.referrer, ahora = new Date(), almacen = almacenPropio()) {
  try {
    const nueva = leerVisita(new URL(direccion), referrer, ahora);
    const previo = leerGuardado(almacen);
    enMemoria = nueva ? combinar(previo, nueva, ahora) : previo;
    if (nueva) almacen?.setItem(CLAVE, JSON.stringify(enMemoria));
  } catch { /* sin almacenamiento: queda en memoria */ }
}

/** Lo que va con la reserva. Primero lo guardado, que otra pestaña pudo haber actualizado. */
export const origenGuardado = (almacen = almacenPropio()): OrigenPortal | undefined => leerGuardado(almacen) ?? enMemoria ?? undefined;

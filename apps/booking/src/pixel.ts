/**
 * Pixel de Meta (doc 46): mide el embudo del portal para las campañas de Facebook e Instagram. Solo se carga si
 * el build tiene `VITE_META_PIXEL_ID`; sin él (desarrollo, demo) todas las funciones no hacen nada.
 *
 * Desde el navegador nunca se manda un dato personal (email, teléfono, nombre) ni el token de la reserva: solo qué servicios,
 * cuánto, en qué moneda y en qué sede. Eventos estándar, para que Ads Manager los reconozca sin configurar nada:
 * PageView (abre el portal) → AddToCart (suma un servicio) → InitiateCheckout (eligió horario) → Schedule (reservó)
 * → AddPaymentInfo (va a pagar la seña) → Purchase (la pagó). La gift card: InitiateCheckout → Purchase. Aparte,
 * Contact (tocó WhatsApp). `content_category` dice de qué es cada uno: Reserva, Seña o Gift card.
 */

import { cookieMeta, type MedicionMeta, type ReservaPublicaRespuesta } from "@nailnet/contracts/publico";

type Fbq = ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue: unknown[]; push: Fbq; loaded: boolean; version: string; disablePushState?: boolean };
declare global { interface Window { fbq?: Fbq; _fbq?: Fbq } }

/** Solo dígitos: el id del pixel es un número. Cualquier otra cosa se ignora (mejor sin medir que con un script roto). */
export const idPixel = (valor: string | undefined) => (valor && /^\d{5,20}$/.test(valor.trim()) ? valor.trim() : null);
const ID = idPixel(import.meta.env?.VITE_META_PIXEL_ID);
const MONEDA = "ARS";

/** Inserta el script oficial de Meta (el mismo que da Events Manager, sin minificar) y registra el PageView. */
export function iniciarPixel() {
  if (!ID || typeof window === "undefined" || window.fbq) return;
  const fbq = function (...args: unknown[]) { if (fbq.callMethod) fbq.callMethod(...args); else fbq.queue.push(args); } as Fbq;
  fbq.push = fbq; fbq.loaded = true; fbq.version = "2.0"; fbq.queue = [];
  // Meta suma otro PageView cada vez que el portal cambia la dirección (al fijar la sede, «/» pasa a «/verdi»):
  // sin esto, esa visita cuenta doble. Tiene que quedar puesto antes de que cargue el script.
  fbq.disablePushState = true;
  window.fbq = fbq; window._fbq ??= fbq;
  const script = document.createElement("script");
  script.async = true; script.src = "https://connect.facebook.net/en_US/fbevents.js";
  document.head.appendChild(script);
  fbq("init", ID);
  fbq("track", "PageView");
}

/**
 * Lo que el servidor necesita para avisarle a Meta la reserva, la asistencia y la venta (doc 46): las cookies que dejó el
 * pixel. Sin pixel configurado no se manda nada, y el servidor solo lo usa si la clienta aceptó el aviso.
 */
export function medicionMeta(cookies = document.cookie): MedicionMeta | undefined {
  if (!ID) return undefined;
  return leerCookiesMeta(cookies);
}
export function leerCookiesMeta(cookies: string): MedicionMeta {
  const leer = (nombre: string) => cookieMeta(cookies.split("; ").find(c => c.startsWith(`${nombre}=`))?.slice(nombre.length + 1));
  return { fbp: leer("_fbp"), fbc: leer("_fbc") };
}

type Evento = "AddToCart" | "InitiateCheckout" | "Schedule" | "AddPaymentInfo" | "Purchase" | "Contact";
type Categoria = "Reserva" | "Seña" | "Gift card";
type ServicioMedido = { id: string; nombre: string; precio: string; categoria: string };

/**
 * Parámetros de un conjunto de servicios: ids, nombres, cantidad y el total de lista. `sede` y `categoria_servicio`
 * («Nails, Masajes») son propios: sirven para armar conversiones personalizadas y públicos en Meta.
 */
export function datosServicios(servicios: ServicioMedido[], sede: string, categoria: Categoria) {
  return {
    content_type: "product", content_ids: servicios.map(s => s.id), content_name: servicios.map(s => s.nombre).join(" + "),
    contents: servicios.map(s => ({ id: s.id, quantity: 1, item_price: Number(s.precio) })),
    num_items: servicios.length, value: servicios.reduce((t, s) => t + Number(s.precio), 0), currency: MONEDA,
    content_category: categoria, categoria_servicio: [...new Set(servicios.map(s => s.categoria))].join(", "), sede,
  };
}

/** `eventoId`: identifica la conversión, para que Meta descarte la repetida que también manda el servidor. */
function medir(evento: Evento, datos: Record<string, unknown>, eventoId?: string) {
  if (!ID) return;
  try { if (eventoId) window.fbq?.("track", evento, datos, { eventID: eventoId }); else window.fbq?.("track", evento, datos); } catch { /* un bloqueador o un error de Meta no rompe la reserva */ }
}

/**
 * Para eventos que se ven más de una vez (la pantalla de la reserva se recarga, se vuelve a abrir el link): el
 * primero se mide y los demás no. La marca queda solo en este navegador.
 */
export function primeraVez(clave: string, almacen?: Pick<Storage, "getItem" | "setItem">): boolean {
  try {
    // Acá adentro: con las cookies bloqueadas, leer `localStorage` tira un error y cortaría el final de la reserva.
    almacen ??= globalThis.localStorage;
    const k = `nailnet.pixel.${clave}`;
    if (almacen?.getItem(k)) return false;
    almacen?.setItem(k, "1");
    return true;
  } catch { return true; }
}

export const pixel = {
  sumoServicio: (s: ServicioMedido, sede: string) => medir("AddToCart", datosServicios([s], sede, "Reserva")),
  eligioHorario: (servicios: ServicioMedido[], sede: string) => medir("InitiateCheckout", datosServicios(servicios, sede, "Reserva")),
  /** `tipo_cliente` lo calcula el servidor (doc 67). Se mide toda reserva web, venga de donde venga. */
  reservo: (r: Pick<ReservaPublicaRespuesta, "token" | "reservaId" | "tipoCliente">, servicios: ServicioMedido[], sede: string) => {
    if (ID && primeraVez(`reserva.${r.token}`)) medir("Schedule", { ...datosServicios(servicios, sede, "Reserva"), ...(r.tipoCliente ? { tipo_cliente: r.tipoCliente } : {}) }, `reserva-${r.reservaId}`);
  },
  /** Tocó WhatsApp. No lleva el mensaje ni el teléfono. */
  escribioWhatsapp: (sede: string | undefined) => medir("Contact", { content_category: "WhatsApp", ...(sede ? { sede } : {}) }),
  /** Va a Mercado Pago a pagar la seña. */
  vaAPagarSena: (servicios: string[], sena: string, sede: string) => medir("AddPaymentInfo", compra(servicios, sena, "Seña", sede)),
  /** Va a Mercado Pago a pagar una gift card. */
  vaAPagarGiftCard: (servicios: ServicioMedido[], sede: string) => medir("InitiateCheckout", datosServicios(servicios, sede, "Gift card")),
  /**
   * Seña acreditada: el valor es lo que se pagó, no el precio del turno. Una reserva sin seña no es Purchase
   * (ya quedó medida como Schedule).
   */
  pagoSena: (token: string, servicios: string[], sena: string, sede: string) => { if (ID && Number(sena) > 0 && primeraVez(`sena.${token}`)) medir("Purchase", compra(servicios, sena, "Seña", sede)); },
  comproGiftCard: (token: string, servicios: string[], total: string, sede: string) => { if (ID && primeraVez(`giftcard.${token}`)) medir("Purchase", compra(servicios, total, "Gift card", sede)); },
};

/** Pago por nombre de servicio: el estado de la reserva y el de la gift card no traen los ids. */
export const compra = (servicios: string[], valor: string, categoria: Categoria, sede: string) =>
  ({ content_type: "product", content_name: servicios.join(" + "), num_items: servicios.length, value: Number(valor), currency: MONEDA, content_category: categoria, sede });

/**
 * Pixel de Meta (doc 46): mide el embudo del portal para las campañas de Facebook e Instagram. Solo se carga si
 * el build tiene `VITE_META_PIXEL_ID`; sin él (desarrollo, demo) todas las funciones no hacen nada.
 *
 * Nunca se manda a Meta un dato personal (email, teléfono, nombre) ni el token de la reserva: solo qué servicios,
 * cuánto y en qué moneda. Eventos estándar, para que Ads Manager los reconozca sin configurar nada:
 * PageView (abre el portal) → AddToCart (suma un servicio) → InitiateCheckout (eligió horario) → Schedule (reservó)
 * → Purchase (pagó la seña o compró una gift card).
 */

type Fbq = ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue: unknown[]; push: Fbq; loaded: boolean; version: string };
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
  window.fbq = fbq; window._fbq ??= fbq;
  const script = document.createElement("script");
  script.async = true; script.src = "https://connect.facebook.net/en_US/fbevents.js";
  document.head.appendChild(script);
  fbq("init", ID);
  fbq("track", "PageView");
}

type Evento = "AddToCart" | "InitiateCheckout" | "Schedule" | "Purchase";
type ServicioMedido = { id: string; nombre: string; precio: string };

/** Parámetros estándar de un conjunto de servicios: ids, nombres, cantidad y el total de lista. */
export function datosServicios(servicios: ServicioMedido[], valor?: string) {
  return {
    content_type: "product", content_ids: servicios.map(s => s.id), content_name: servicios.map(s => s.nombre).join(" + "),
    num_items: servicios.length, value: Number(valor ?? servicios.reduce((t, s) => t + Number(s.precio), 0)), currency: MONEDA,
  };
}

function medir(evento: Evento, datos: Record<string, unknown>) {
  if (!ID) return;
  try { window.fbq?.("track", evento, datos); } catch { /* un bloqueador o un error de Meta no rompe la reserva */ }
}

/**
 * Para eventos que se ven más de una vez (la pantalla de la reserva se recarga, se vuelve a abrir el link): el
 * primero se mide y los demás no. La marca queda solo en este navegador.
 */
export function primeraVez(clave: string, almacen: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage): boolean {
  try {
    const k = `nailnet.pixel.${clave}`;
    if (almacen?.getItem(k)) return false;
    almacen?.setItem(k, "1");
    return true;
  } catch { return true; }
}

export const pixel = {
  sumoServicio: (s: ServicioMedido) => medir("AddToCart", datosServicios([s])),
  eligioHorario: (servicios: ServicioMedido[]) => medir("InitiateCheckout", datosServicios(servicios)),
  reservo: (token: string, servicios: ServicioMedido[]) => { if (ID && primeraVez(`reserva.${token}`)) medir("Schedule", datosServicios(servicios)); },
  /**
   * Seña acreditada: el valor es lo que se pagó, no el precio del turno. Una reserva sin seña no es Purchase
   * (ya quedó medida como Schedule).
   */
  pagoSena: (token: string, servicios: string[], sena: string) => { if (ID && Number(sena) > 0 && primeraVez(`sena.${token}`)) medir("Purchase", compra(servicios, sena, "Seña")); },
  comproGiftCard: (token: string, servicios: string[], total: string) => { if (ID && primeraVez(`giftcard.${token}`)) medir("Purchase", compra(servicios, total, "Gift card")); },
};

/** Purchase por nombre de servicio: el estado de la reserva y el de la gift card no traen los ids. */
export const compra = (servicios: string[], valor: string, categoria: string) =>
  ({ content_type: "product", content_name: servicios.join(" + "), num_items: servicios.length, value: Number(valor), currency: MONEDA, content_category: categoria });

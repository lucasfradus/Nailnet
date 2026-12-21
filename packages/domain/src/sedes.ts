/**
 * Dirección de la sede en el portal de reservas (`/lomada`): se comparte con las clientas, así que se
 * genera una vez desde el nombre y no cambia sola al renombrar la sede (rompería los links ya enviados).
 */
export const LARGO_MAXIMO_SLUG = 60;

/**
 * Rutas que el portal usa o va a usar para otra cosa. Las rutas con extensión (archivos) nunca chocan:
 * el servidor del portal las resuelve antes.
 */
const RESERVADAS = new Set(["assets", "api", "mis-turnos", "turnos", "reserva", "reservas", "sedes"]);

/** «Lomada Sur» → «lomada-sur»; «Nuñez» → «nunez». Puede devolver vacío si el nombre no tiene letras ni números. */
export function slugDesdeNombre(nombre: string): string {
  return nombre.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, LARGO_MAXIMO_SLUG).replace(/-+$/, "");
}

/** Motivo por el que no sirve, o null si es válido. */
export function problemaSlug(slug: string): string | null {
  if (!slug) return "La dirección no puede quedar vacía";
  if (slug.length > LARGO_MAXIMO_SLUG) return `La dirección admite hasta ${LARGO_MAXIMO_SLUG} caracteres`;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return "La dirección solo admite minúsculas sin acentos, números y guiones entre palabras";
  if (RESERVADAS.has(slug)) return "Esa dirección está reservada por el portal";
  return null;
}

/**
 * Primer slug libre para el nombre: el propio, o con sufijo numérico (`lomada-2`) si ya lo usa otra sede
 * de la organización o es una ruta reservada.
 */
export function slugLibre(nombre: string, ocupados: ReadonlySet<string>): string {
  const base = slugDesdeNombre(nombre) || "sede";
  const libre = (s: string) => !ocupados.has(s) && problemaSlug(s) === null;
  if (libre(base)) return base;
  for (let n = 2; ; n++) {
    const sufijo = `-${n}`;
    const candidato = base.slice(0, LARGO_MAXIMO_SLUG - sufijo.length).replace(/-+$/, "") + sufijo;
    if (libre(candidato)) return candidato;
  }
}

/** Largo máximo de la dirección del local (texto libre, una línea). */
export const LARGO_MAXIMO_DIRECCION = 200;

/** Largo máximo del enlace a Google Maps (los de «Compartir» rondan los 40 caracteres; los largos, unos cientos). */
export const LARGO_MAXIMO_MAPS_URL = 500;

/**
 * Enlace a la ficha del local en Google Maps, como lo copia alguien desde «Compartir» (maps.app.goo.gl/…)
 * o desde la barra del navegador (google.com/maps/…). Va en el email a las clientas, así que solo se aceptan
 * enlaces https de Google Maps: nada de otro dominio detrás de un texto que dice «Dirección».
 * Devuelve el enlace normalizado, o un mensaje de error.
 */
export function normalizarMapsUrl(url: string): { url: string } | { error: string } {
  const texto = url.trim();
  if (texto.length > LARGO_MAXIMO_MAPS_URL) return { error: `El enlace de Google Maps admite hasta ${LARGO_MAXIMO_MAPS_URL} caracteres` };
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(texto) ? texto : `https://${texto}`); } catch { return { error: "El enlace de Google Maps no es válido" }; }
  const host = u.hostname.toLowerCase();
  const esGoogle = /^(www\.)?google\.com(\.[a-z]{2})?$/.test(host);
  const deMaps = host === "maps.app.goo.gl" || host === "g.page"
    || ((host === "goo.gl" || esGoogle) && /^\/maps(\/|$)/.test(u.pathname))
    || /^maps\.google\.com(\.[a-z]{2})?$/.test(host);
  if (!deMaps || u.username || u.password || u.port) return { error: "Pegá el enlace que da Google Maps en «Compartir» (maps.app.goo.gl/…)" };
  u.protocol = "https:";
  return { url: u.toString() };
}

/**
 * Adónde lleva la dirección de la sede: su ficha en Google Maps si la cargó, o si no una búsqueda de la
 * dirección. `lugar` («Sicurella Distrito 57») va delante en la búsqueda para que Maps caiga en el local y
 * no en un punto aproximado de la calle. null si la sede no cargó ni dirección ni enlace.
 */
export function enlaceMaps(sede: { mapsUrl?: string | null; direccion?: string | null; lugar?: string }): string | null {
  if (sede.mapsUrl) return sede.mapsUrl;
  if (!sede.direccion) return null;
  const consulta = sede.lugar ? `${sede.lugar}, ${sede.direccion}` : sede.direccion;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(consulta)}`;
}

/**
 * WhatsApp de la sede en formato internacional, solo dígitos (lo que pide wa.me). Acepta el número como
 * lo escribe alguien en Argentina: con +54 / 54 adelante, o los 10 dígitos de área + número (se completa
 * a 549…). Rechaza el 0 de larga distancia y el 15 del celular: no se puede saber dónde cortar.
 * Devuelve el número normalizado, o un mensaje de error.
 */
export function normalizarWhatsapp(numero: string): { numero: string } | { error: string } {
  const digitos = numero.trim().replace(/[\s().+-]/g, "");
  if (!/^\d+$/.test(digitos)) return { error: "El WhatsApp solo admite números" };
  if (digitos.startsWith("0")) return { error: "Cargá el WhatsApp con código de país, sin el 0 ni el 15 (ej.: 54 9 11 1234-5678)" };
  const completo = digitos.length === 10 ? `549${digitos}` : digitos;
  if (completo.length < 11 || completo.length > 15) return { error: "El WhatsApp no tiene la cantidad de dígitos de un número válido" };
  return { numero: completo };
}

/** Enlace para abrir un chat con ese número (wa.me), con un mensaje ya escrito si se pasa `texto`. */
export const enlaceWhatsapp = (numero: string, texto?: string) => `https://wa.me/${numero}${texto ? `?text=${encodeURIComponent(texto)}` : ""}`;

/**
 * El teléfono de una clienta, como lo cargó ella o recepción (texto libre), en el formato de wa.me. Más
 * tolerante que `normalizarWhatsapp`: acá no se le puede pedir que lo corrija, así que se intenta entender el
 * 0 de larga distancia y el 15 del celular (011 15 1234-5678, 0351 15 123-4567). null si no se puede saber
 * a qué número corresponde (por ejemplo, 8 dígitos sin característica): mejor sin enlace que a otra persona.
 */
export function whatsappDeTelefono(telefono: string | null | undefined): string | null {
  let d = (telefono ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("54")) {
    const resto = d.slice(2).replace(/^9/, "").replace(/^0/, "");
    return resto.length === 10 ? `549${resto}` : null;
  }
  if (d.startsWith("0")) d = d.slice(1);
  if (d.length === 12) {
    // Característica de 2 (solo 11, AMBA), 3 o 4 dígitos, y el 15 detrás: se lo saca.
    const corte = d.startsWith("11") ? [2] : [3, 4];
    const area = corte.find(n => d.slice(n, n + 2) === "15");
    if (area === undefined) return null;
    d = d.slice(0, area) + d.slice(area + 2);
  }
  return d.length === 10 ? `549${d}` : null;
}

/** «5491112345678» → «+54 9 11 1234-5678» para mostrar. Otros números: con + y sin separar (el corte del área varía). */
export function whatsappLegible(numero: string): string {
  const caba = /^54911(\d{4})(\d{4})$/.exec(numero);
  return caba ? `+54 9 11 ${caba[1]}-${caba[2]}` : `+${numero}`;
}

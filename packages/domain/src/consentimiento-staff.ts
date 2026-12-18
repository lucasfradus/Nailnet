/**
 * Consentimiento del staff (doc 47, D29, definido por el usuario el 2026-12-18). Quien tiene el rol Staff firma con
 * el dedo un texto que publica el master, la primera vez que entra al backoffice y cada vez que se publica una
 * versión nueva. Acá viven las reglas puras: qué es una firma válida y qué es un texto publicable.
 */

/** La firma viaja como PNG en data URL desde el lienzo del navegador. */
export const PREFIJO_FIRMA = "data:image/png;base64,";
/** Un trazo a mano en un lienzo de ~600×200 pesa entre 5 y 40 KB; el tope deja margen sin aceptar cualquier archivo. */
export const MAX_BYTES_FIRMA = 200_000;
/** Por debajo de esto el PNG es un lienzo vacío o casi: no cuenta como firma. */
export const MIN_BYTES_FIRMA = 1_000;
const CABECERA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Valida la firma dibujada. Devuelve los bytes del PNG o un error para mostrar. */
export function validarFirmaDibujada(dataUrl: string): { png: Uint8Array } | { error: string } {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(PREFIJO_FIRMA)) return { error: "Falta la firma" };
  const base64 = dataUrl.slice(PREFIJO_FIRMA.length);
  // Se mira el largo antes de decodificar: un envío enorme no llega a ocupar memoria.
  if (base64.length > Math.ceil(MAX_BYTES_FIRMA / 3) * 4) return { error: "La firma es demasiado grande" };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) return { error: "La firma no es una imagen válida" };
  const png = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  if (!CABECERA_PNG.every((b, i) => png[i] === b)) return { error: "La firma no es una imagen válida" };
  if (png.length < MIN_BYTES_FIRMA) return { error: "Firmá en el recuadro antes de aceptar" };
  return { png };
}

/** Título y texto del consentimiento del staff, normalizados. */
export function validarTextoConsentimientoStaff(datos: { titulo: string; texto: string }): { titulo: string; texto: string } | { error: string } {
  const titulo = (datos.titulo ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
  const texto = (datos.texto ?? "").normalize("NFC").replace(/\r\n/g, "\n").trim();
  if (!titulo || titulo.length > 120) return { error: "El título debe tener entre 1 y 120 caracteres" };
  if (texto.length < 20 || texto.length > 20000) return { error: "El texto debe tener entre 20 y 20.000 caracteres" };
  return { titulo, texto };
}

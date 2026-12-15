import { LIMITES_IMAGEN } from "@nailnet/database/imagenes";
import { subirFotoReferencia } from "@nailnet/database/referencias";
import { db } from "@/lib/db";
import { bearer, invalido, json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;

/**
 * Foto de referencia de un servicio del turno (doc 40), después de reservar. Token de la reserva en
 * `Authorization: Bearer`; el cuerpo es la imagen tal cual (`Content-Type: image/*`). `posicion` es la del
 * servicio en el pedido (0 a 3). Reemplaza la anterior. 200 guardada; 422 si no es una imagen válida, si el
 * servicio no pide foto o si el turno ya no admite cambios; 404 con un token inválido.
 */
export async function POST(request: Request, { params }: { params: Promise<{ posicion: string }> }) {
  try {
    const posicion = Number((await params).posicion);
    if (!(request.headers.get("content-type") ?? "").startsWith("image/")) return invalido(request, "Mandá la foto como imagen (JPG, PNG, WebP o AVIF)");
    const largo = Number(request.headers.get("content-length") ?? 0);
    if (largo > LIMITES_IMAGEN.bytesEntrada) return invalido(request, "La imagen supera los 8 MB");
    const archivo = new Uint8Array(await request.arrayBuffer());
    if (archivo.byteLength > LIMITES_IMAGEN.bytesEntrada) return invalido(request, "La imagen supera los 8 MB");
    await subirFotoReferencia(db(), bearer(request), posicion, archivo);
    return json(request, { ok: true });
  } catch (e) { return responderError(request, e); }
}

import { NextResponse } from "next/server";
import { anchoImagen, imagenPublica, reducirImagen } from "@nailnet/database/imagenes";
import { db } from "@/lib/db";
import { responderError } from "@/lib/publico";

/**
 * Imagen de servicio, profesional o portada de sede para el portal. Inmutable: reemplazar una imagen crea otro id,
 * así que se puede cachear un año. Solo se sirve mientras está en uso (si no, 404 `no-store`).
 * `?w=96|320|640|1080` devuelve una versión reducida; sin `w`, la guardada (1200 px; 1600 la portada).
 */
export async function GET(request: Request, { params }: { params: Promise<{ imagenId: string }> }) {
  try {
    const imagenId = (await params).imagenId;
    const imagen = await imagenPublica(db(), imagenId);
    const ancho = anchoImagen(new URL(request.url).searchParams.get("w"));
    const etag = `"${imagen.sha256}${ancho ? `-w${ancho}` : ""}"`;
    const cabeceras = {
      "Content-Type": imagen.mime,
      "Cache-Control": "public, max-age=31536000, immutable",
      "ETag": etag,
      // El portal vive en otro origen; la imagen nunca se interpreta como documento.
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    if (request.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers: cabeceras });
    return new NextResponse(ancho ? await reducirImagen(imagenId, imagen.datos, ancho) : imagen.datos, { headers: cabeceras });
  } catch (e) { return responderError(request, e); }
}

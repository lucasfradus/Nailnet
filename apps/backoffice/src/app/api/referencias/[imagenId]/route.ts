import { NextResponse } from "next/server";
import { AccesoDenegado } from "@nailnet/domain";
import { anchoImagen, reducirImagen } from "@nailnet/database/imagenes";
import { fotoReferencia } from "@nailnet/database/referencias";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { sesionActual } from "@/lib/sesion";

/**
 * Foto de referencia que subió la clienta (doc 40), para el personal: exige sesión y que gestione turnos de
 * la sede del turno. Privada: no se cachea fuera del navegador de quien la pidió. `?w=320` da una miniatura.
 */
export async function GET(request: Request, { params }: { params: Promise<{ imagenId: string }> }) {
  const noEncontrada = () => new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  try {
    if (!await sesionActual()) return noEncontrada();
    const { sesion, organizacion } = await requerirOrganizacion();
    const imagenId = (await params).imagenId;
    const imagen = await fotoReferencia(db(), sesion.usuario.id, organizacion.id, imagenId);
    const ancho = anchoImagen(new URL(request.url).searchParams.get("w"));
    return new NextResponse(ancho ? await reducirImagen(imagenId, imagen.datos, ancho) : imagen.datos, { headers: {
      "Content-Type": imagen.mime,
      "Cache-Control": "private, max-age=3600",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (e) {
    if (e instanceof AccesoDenegado) return noEncontrada();
    throw e;
  }
}

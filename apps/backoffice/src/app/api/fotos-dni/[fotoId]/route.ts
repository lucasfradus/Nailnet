import { NextResponse } from "next/server";
import { AccesoDenegado } from "@nailnet/domain";
import { fotoDni } from "@nailnet/database/fotos-dni";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { sesionActual } from "@/lib/sesion";

/** Foto del DNI de una persona del staff (doc 56): solo ella y quien administra su ficha. No se guarda en ningún caché. */
export async function GET(_: Request, { params }: { params: Promise<{ fotoId: string }> }) {
  const noEncontrada = () => new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  try {
    if (!await sesionActual()) return noEncontrada();
    const { sesion, organizacion } = await requerirOrganizacion();
    const datos = await fotoDni(db(), sesion.usuario.id, organizacion.id, (await params).fotoId);
    return new NextResponse(datos, { headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (e) {
    if (e instanceof AccesoDenegado) return noEncontrada();
    throw e;
  }
}

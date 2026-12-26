import { NextResponse } from "next/server";
import { AccesoDenegado } from "@nailnet/domain";
import { fotoRecibo } from "@nailnet/database/recibos-staff";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { sesionActual } from "@/lib/sesion";

/** Foto de un recibo firmado en papel (doc 60): la ven los mismos que ven el recibo. No se guarda en ningún caché. */
export async function GET(_: Request, { params }: { params: Promise<{ reciboId: string }> }) {
  const noEncontrada = () => new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  try {
    if (!await sesionActual()) return noEncontrada();
    const { sesion, organizacion } = await requerirOrganizacion();
    const datos = await fotoRecibo(db(), sesion.usuario.id, organizacion.id, (await params).reciboId);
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

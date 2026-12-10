import { NextResponse } from "next/server";
import { AccesoDenegado } from "@nailnet/domain";
import { aCsv } from "@nailnet/domain/reportes";
import { DatosInvalidos } from "@nailnet/database/access";
import { resumenComisionesSede } from "@nailnet/database/comisiones";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { nombreArchivo } from "./archivo";

/**
 * Resumen de comisiones de la sede elegida arriba en CSV (doc 33): por profesional, servicios, a pagar, pendiente
 * y bonificados. Mismo alcance que la pantalla (comision:leer en la sede) y mismo formato que Reportes.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verComisiones || !sede) return new NextResponse("No encontrado", { status: 404 });
  try {
    const r = await resumenComisionesSede(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, desde: q.get("desde") ?? "", hasta: q.get("hasta") ?? "" });
    const csv = aCsv(
      ["Profesional", "Servicios realizados", "Servicios cobrados", "Base (precio en efectivo)", "A pagar", "Servicios pendientes", "Pendiente de cobro", "Bonificados", "Sin comisión"],
      r.profesionales.map(p => [p.nombre, p.resumen.realizados, p.resumen.aCobrar.servicios, p.resumen.aCobrar.base, p.resumen.aCobrar.comision, p.resumen.pendientes.servicios, p.resumen.pendientes.comision, p.resumen.bonificados, p.resumen.sinComision]),
    );
    return new NextResponse(csv, { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nombreArchivo(`comisiones ${sede.nombre} ${r.desde} ${r.hasta}`)}.csv"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (e) {
    if (e instanceof AccesoDenegado) return new NextResponse("No encontrado", { status: 404 });
    if (e instanceof DatosInvalidos) return new NextResponse(e.message, { status: 400 });
    throw e;
  }
}

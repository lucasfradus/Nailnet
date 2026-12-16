import { NextResponse } from "next/server";
import { AccesoDenegado } from "@nailnet/domain";
import { porcentajeDecimal } from "@nailnet/domain/comisiones";
import { aCsv } from "@nailnet/domain/reportes";
import { obtenerLiquidacion } from "@nailnet/database/liquidaciones";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { nombreArchivo } from "../../../csv/archivo";

const ESTADO: Record<string, string> = { PENDIENTE: "Para aprobar", APROBADA: "A pagar", PAGADA: "Pagada", RECHAZADA: "Rechazada" };

/**
 * Detalle de una liquidación en CSV (doc 33): una fila por servicio y por ajuste, y el total. La ve quien ve la
 * liquidación (la administración de su sede o la propia profesional), con el mismo recorte que la pantalla.
 */
export async function GET(_: Request, { params }: { params: Promise<{ liquidacionId: string }> }) {
  const { liquidacionId } = await params;
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  if (!puede.verComisiones && !puede.misComisiones) return new NextResponse("No encontrado", { status: 404 });
  try {
    const l = await obtenerLiquidacion(db(), sesion.usuario.id, organizacion.id, liquidacionId);
    const filas = l.lineas.map(x => [x.fecha, x.servicio, x.clienta, { COMISION: "Comisión", AJUSTE: "Ajuste por venta anulada", ADELANTO: "Adelanto descontado" }[x.tipo], x.base, x.porcentaje === null ? null : Number(porcentajeDecimal(x.porcentaje)), x.monto]);
    const csv = aCsv(
      ["Fecha", "Servicio", "Clienta", "Concepto", "Base (precio en efectivo)", "Porcentaje", "Importe"],
      [...filas, [`Total · ${l.profesional.nombre} · ${l.sede} · del ${l.desde} al ${l.hasta} · ${ESTADO[l.estado] ?? l.estado}`, null, null, null, null, null, l.total]],
    );
    return new NextResponse(csv, { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nombreArchivo(`liquidacion ${l.profesional.nombre} ${l.desde} ${l.hasta}`)}.csv"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (e) {
    if (e instanceof AccesoDenegado) return new NextResponse("No encontrado", { status: 404 });
    throw e;
  }
}

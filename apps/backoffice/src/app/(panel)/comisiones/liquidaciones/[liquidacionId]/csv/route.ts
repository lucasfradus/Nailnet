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
    const CONCEPTO = { COMISION: "Comisión", AJUSTE: "Ajuste por venta anulada", ADELANTO: "Adelanto descontado", SUELDO: "Sueldo", SUELDO_SEMANAL: "Sueldo semanal", MINIMO: "Mínimo garantizado de la semana", HORAS: "Horas en el local", AJUSTE_MANUAL: "Ajuste manual" } as const;
    // Cantidad: días del tramo (sueldo) u horas (las del día o, en el mínimo, las de jornada que faltaron), con decimales.
    const cantidad = (x: (typeof l.lineas)[number]) => x.cantidad === null ? null : x.tipo === "HORAS" || x.tipo === "MINIMO" ? Math.round(x.cantidad / 60 * 100) / 100 : x.cantidad;
    const filas = l.lineas.map(x => [x.hasta && x.hasta !== x.fecha ? `${x.fecha} a ${x.hasta}` : x.fecha, x.servicio, x.clienta, x.tipo === "AJUSTE" && x.reemplazo ? `Ajuste: lo hizo ${x.reemplazo.a}` : x.tipo === "COMISION" && x.recibido ? `Comisión (figuraba ${x.recibido.de})` : CONCEPTO[x.tipo], x.base, x.porcentaje === null ? null : Number(porcentajeDecimal(x.porcentaje)), cantidad(x), x.monto]);
    const csv = aCsv(
      ["Fecha", "Servicio", "Clienta o motivo", "Concepto", "Base (precio en efectivo, sueldo, mínimo o tarifa por hora)", "Porcentaje", "Cantidad (días u horas)", "Importe"],
      [...filas, [`Total · ${l.profesional.nombre} · ${l.sede} · del ${l.desde} al ${l.hasta} · ${ESTADO[l.estado] ?? l.estado}`, null, null, null, null, null, null, l.total]],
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

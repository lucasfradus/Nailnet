import { NextResponse } from "next/server";
import { resumenAvisosWeb } from "@nailnet/database/avisos-web";
import { contextoPanel } from "@/lib/contexto";
import { db } from "@/lib/db";
import { sesionActual } from "@/lib/sesion";

export const dynamic = "force-dynamic";

/**
 * Avisos de reservas web (doc 41) de la sede elegida: lo consulta el panel cada pocos segundos para el
 * contador del lateral y el cartel de "nueva reserva". Solo lo mínimo para el cartel; la bandeja tiene el resto.
 */
export async function GET() {
  const sinCache = { headers: { "Cache-Control": "no-store" } };
  if (!await sesionActual()) return NextResponse.json(null, { status: 401, ...sinCache });
  const { sesion, organizacion, sede } = await contextoPanel();
  if (!organizacion || !sede) return NextResponse.json(null, sinCache);
  const r = await resumenAvisosWeb(db(), sesion.usuario.id, organizacion.id, sede.id);
  if (!r) return NextResponse.json(null, sinCache);
  return NextResponse.json({
    sedeId: sede.id,
    pendientes: r.pendientes,
    recientes: r.recientes.map(a => ({ id: a.id, tipo: a.tipo, conSena: a.conSena, creado: a.creado, cliente: a.cliente, inicio: a.inicio, servicios: a.servicios })),
  }, sinCache);
}

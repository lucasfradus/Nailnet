import { NextResponse } from "next/server";
import { AccesoDenegado } from "@nailnet/domain";
import { aCsv } from "@nailnet/domain/reportes";
import { DatosInvalidos } from "@nailnet/database/access";
import { cashflow, detalleEgresos, detalleIngresos, estadoResultados, posicionCajas } from "@nailnet/database/finanzas";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { tablaCajas, tablaEgresos, tablaFlujo, tablaIngresos, tablaResultado } from "../tablas";

const archivo = (texto: string) => texto.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();

/** Una tabla de Finanzas en CSV, con los filtros de la pantalla. Solo el dueño: para los demás no existe. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams, v = (k: string) => q.get(k) ?? "";
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  const noExiste = () => new NextResponse("No encontrado", { status: 404 });
  if (!puede.verFinanzas || !sede) return noExiste();
  const seccion = v("seccion"), p = { sedeId: sede.id, desde: v("desde"), hasta: v("hasta") }, a = [db(), sesion.usuario.id, organizacion.id] as const;
  try {
    const tabla = seccion === "resultado" ? tablaResultado(await estadoResultados(...a, p))
      : seccion === "cashflow" ? tablaFlujo(await cashflow(...a, p))
      : seccion === "cajas" ? tablaCajas(await posicionCajas(...a, { sedeId: sede.id, fecha: v("fecha") }))
      : seccion === "ingresos" ? tablaIngresos(await detalleIngresos(...a, { ...p, tipo: v("tipo"), medio: v("medio"), cajaId: v("caja") }))
      : seccion === "egresos" ? tablaEgresos(await detalleEgresos(...a, { ...p, rubro: v("rubro"), categoriaId: v("categoria"), medio: v("medio"), cajaId: v("caja") })) : null;
    if (!tabla) return noExiste();
    return new NextResponse(aCsv(tabla.encabezados, tabla.filas.map(f => f.celdas)), { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${archivo(`${seccion} ${sede.nombre} ${seccion === "cajas" ? v("fecha") : `${p.desde} ${p.hasta}`}`)}.csv"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (e) {
    if (e instanceof AccesoDenegado) return noExiste();
    if (e instanceof DatosInvalidos) return new NextResponse(e.message, { status: 400 });
    throw e;
  }
}

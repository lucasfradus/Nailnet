import { verificarPagoCompra } from "@nailnet/database/gift-cards-online";
import { db } from "@/lib/db";
import { bearer, invalido, json, leerJson, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/** Volvió de Mercado Pago con `payment_id`: encola la consulta del pago de la compra (no confirma nada sola). 202. */
export async function POST(request: Request) {
  try {
    const cuerpo = await leerJson(request, 1_000) as { pagoId?: unknown } | null;
    if (typeof cuerpo?.pagoId !== "string") return invalido(request, "Falta pagoId");
    await verificarPagoCompra(db(), bearer(request), cuerpo.pagoId);
    return json(request, { ok: true }, 202);
  } catch (e) { return responderError(request, e); }
}

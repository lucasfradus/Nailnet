import { consultarCompraGiftCard } from "@nailnet/database/gift-cards-online";
import { db } from "@/lib/db";
import { bearer, json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/** Estado de la compra online de una gift card (doc 35). Token en `Authorization: Bearer`; pagada, con el código. */
export async function GET(request: Request) {
  try { return json(request, await consultarCompraGiftCard(db(), bearer(request))); }
  catch (e) { return responderError(request, e); }
}

import { validarCompraGiftCard } from "@nailnet/contracts/publico";
import { iniciarCompraGiftCard } from "@nailnet/database/gift-cards-online";
import { db } from "@/lib/db";
import { pasarela } from "@/lib/mercadopago";
import { invalido, ipDe, json, leerJson, opciones, responderError, urlPortal } from "@/lib/publico";
import { urlBackoffice } from "@/lib/red";

export const OPTIONS = opciones;
/**
 * Compra online de una gift card (doc 35, etapa 2): congela el precio, crea el link de Checkout Pro y devuelve
 * el token de consulta (una sola vez). 201; 422 si algo no valida o la sede no vende online; 429 por IP.
 */
export async function POST(request: Request, { params }: { params: Promise<{ sedeId: string }> }) {
  try {
    const v = validarCompraGiftCard(await leerJson(request, 4_000));
    if (!v.ok) return invalido(request, v.mensaje);
    const r = await iniciarCompraGiftCard(db(), pasarela, { sedeId: (await params).sedeId, ...v.valor, ip: ipDe(request), urlApi: urlBackoffice(), urlPortal: urlPortal() });
    return json(request, r, 201);
  } catch (e) { return responderError(request, e); }
}

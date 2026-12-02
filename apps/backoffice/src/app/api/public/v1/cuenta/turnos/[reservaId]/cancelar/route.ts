import { cancelarTurnoCliente } from "@nailnet/database/cuenta-cliente";
import { db } from "@/lib/db";
import { bearer, json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/**
 * Cancela un turno propio (doc 33). 404 si no es de la clienta; 422 fuera de plazo o si ya no se puede
 * cancelar. Sin reembolso automático de la seña (D5): la devolución la gestiona la sede.
 */
export async function POST(request: Request, { params }: { params: Promise<{ reservaId: string }> }) {
  try {
    await cancelarTurnoCliente(db(), bearer(request), (await params).reservaId);
    return json(request, { ok: true });
  } catch (e) { return responderError(request, e); }
}

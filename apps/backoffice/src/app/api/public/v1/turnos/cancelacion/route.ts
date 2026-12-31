import { cancelarTurnoConEnlace, verTurnoACancelar } from "@nailnet/database/cancelar-turno";
import { db } from "@/lib/db";
import { bearer, json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/**
 * El turno del enlace «Cancelar turno» del email (doc 68), sin sesión: el enlace viaja como Bearer. GET solo lo
 * muestra; POST lo cancela, cuando la clienta confirma. 404 si el enlace no sirve o el turno ya empezó; 422 fuera de plazo.
 */
export async function GET(request: Request) {
  try { return json(request, await verTurnoACancelar(db(), bearer(request))); }
  catch (e) { return responderError(request, e); }
}
export async function POST(request: Request) {
  try { return json(request, await cancelarTurnoConEnlace(db(), bearer(request))); }
  catch (e) { return responderError(request, e); }
}

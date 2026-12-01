import { turnosCliente } from "@nailnet/database/cuenta-cliente";
import { db } from "@/lib/db";
import { bearer, json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/** Turnos de la clienta en todas las sedes (doc 33): próximos y anteriores, con lo que puede hacer con cada uno. */
export async function GET(request: Request) {
  try { return json(request, await turnosCliente(db(), bearer(request))); }
  catch (e) { return responderError(request, e); }
}

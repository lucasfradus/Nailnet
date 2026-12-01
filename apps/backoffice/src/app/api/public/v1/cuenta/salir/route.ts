import { cerrarSesionCliente } from "@nailnet/database/cuenta-cliente";
import { db } from "@/lib/db";
import { bearer, json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/** Cierra la sesión de la clienta (doc 33). Siempre 200: una sesión ya cerrada o inexistente no es un error. */
export async function POST(request: Request) {
  try {
    await cerrarSesionCliente(db(), bearer(request));
    return json(request, { ok: true });
  } catch (e) { return responderError(request, e); }
}

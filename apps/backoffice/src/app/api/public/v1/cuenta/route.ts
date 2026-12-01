import { validarPerfilCliente } from "@nailnet/contracts/publico";
import { actualizarPerfilCliente, perfilCliente } from "@nailnet/database/cuenta-cliente";
import { db } from "@/lib/db";
import { bearer, invalido, json, leerJson, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/** Datos de la clienta logueada (doc 33). Sesión en `Authorization: Bearer`; 404 si venció o se cerró. */
export async function GET(request: Request) {
  try { return json(request, await perfilCliente(db(), bearer(request))); }
  catch (e) { return responderError(request, e); }
}

/** Guarda nombre, apellido y teléfono. El email no se cambia: es la identidad de la cuenta. */
export async function POST(request: Request) {
  try {
    const validacion = validarPerfilCliente(await leerJson(request, 2_000));
    if (!validacion.ok) return invalido(request, validacion.mensaje);
    return json(request, await actualizarPerfilCliente(db(), bearer(request), validacion.valor));
  } catch (e) { return responderError(request, e); }
}

import { DemasiadosIntentos } from "@nailnet/database/auth";
import { ErrorOAuth, registrarCliente } from "@nailnet/database/oauth";
import { db } from "@/lib/db";
import { errorOAuth, leerJson, preflight, respuestaJson } from "@/lib/oauth";
import { ipDesdeCabeceras } from "@/lib/red";

// Registro dinámico (RFC 7591), solo para las redirect URIs de Claude y de ChatGPT.
export async function POST(req: Request) {
  const metadatos = await leerJson(req);
  if (!metadatos) return errorOAuth("invalid_client_metadata", "Se espera un objeto JSON");
  try {
    return respuestaJson(await registrarCliente(db(), { metadatos, ip: ipDesdeCabeceras(req.headers) }), 201);
  } catch (e) {
    if (e instanceof ErrorOAuth) return errorOAuth(e.codigo, e.message);
    if (e instanceof DemasiadosIntentos) return errorOAuth("invalid_request", e.message, 429, { "Retry-After": "3600" });
    throw e;
  }
}
export const OPTIONS = preflight;

import { DemasiadosIntentos } from "@nailnet/database/auth";
import { ErrorOAuth, canjearCodigo, renovarToken } from "@nailnet/database/oauth";
import { db } from "@/lib/db";
import { clienteDeSolicitud, errorOAuth, leerFormulario, preflight, respuestaJson } from "@/lib/oauth";
import { ipDesdeCabeceras } from "@/lib/red";

// Canje del código (PKCE S256 obligatorio) y renovación con rotación. RFC 6749 §4.1.3 y §6.
export async function POST(req: Request) {
  const form = await leerFormulario(req);
  if (!form) return errorOAuth("invalid_request", "Se espera application/x-www-form-urlencoded");
  const clientId = clienteDeSolicitud(req, form);
  if (!clientId) return errorOAuth("invalid_client", "Falta client_id", 401);
  const ip = ipDesdeCabeceras(req.headers);
  try {
    switch (form.get("grant_type")) {
      case "authorization_code":
        return respuestaJson(await canjearCodigo(db(), { clientId, ip, code: form.get("code") ?? "", codeVerifier: form.get("code_verifier") ?? "", redirectUri: form.get("redirect_uri") ?? undefined }));
      case "refresh_token":
        return respuestaJson(await renovarToken(db(), { clientId, ip, refreshToken: form.get("refresh_token") ?? "" }));
      default:
        return errorOAuth("unsupported_grant_type", "Solo authorization_code y refresh_token");
    }
  } catch (e) {
    if (e instanceof ErrorOAuth) return errorOAuth(e.codigo, e.message, e.codigo === "invalid_client" ? 401 : 400);
    if (e instanceof DemasiadosIntentos) return errorOAuth("invalid_request", e.message, 429, { "Retry-After": "900" });
    throw e;
  }
}
export const OPTIONS = preflight;

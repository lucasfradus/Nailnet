import { revocarToken } from "@nailnet/database/oauth";
import { db } from "@/lib/db";
import { clienteDeSolicitud, errorOAuth, leerFormulario, preflight } from "@/lib/oauth";

// RFC 7009: responde 200 aunque el token no exista o ya esté revocado. Revoca la conexión entera.
export async function POST(req: Request) {
  const form = await leerFormulario(req);
  if (!form) return errorOAuth("invalid_request", "Se espera application/x-www-form-urlencoded");
  const clientId = clienteDeSolicitud(req, form);
  await revocarToken(db(), { token: form.get("token") ?? "", clientId: clientId || undefined });
  return new Response(null, { status: 200, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
}
export const OPTIONS = preflight;

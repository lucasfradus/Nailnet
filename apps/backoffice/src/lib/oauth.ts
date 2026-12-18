import { urlBackoffice } from "./red";

// Conector MCP (D24, doc 38): helpers HTTP del servidor de autorización. La lógica de
// códigos, tokens y límites vive en @nailnet/database/oauth.

export const urlMcp = () => `${urlBackoffice()}/api/mcp`;
/**
 * `issuer` del servidor de autorización. Tiene que ser idéntico en la metadata, en `authorization_servers`
 * del recurso y en el `iss` de cada respuesta de autorización (RFC 9207): ChatGPT compara sin normalizar.
 */
export const emisorOAuth = () => urlBackoffice();
/** RFC 9728 §3.1: la metadata del recurso va en la ruta well-known seguida del path del recurso. */
export const urlMetadataRecurso = () => `${urlBackoffice()}/.well-known/oauth-protected-resource/api/mcp`;

export function metadataRecurso() {
  return { resource: urlMcp(), authorization_servers: [emisorOAuth()], bearer_methods_supported: ["header"], resource_name: "NailNet" };
}

export function metadataServidor() {
  const base = emisorOAuth();
  return {
    issuer: base,
    authorization_response_iss_parameter_supported: true,
    authorization_endpoint: `${base}/conectar`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/registro`,
    revocation_endpoint: `${base}/oauth/revocar`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
  };
}

// Los endpoints OAuth no usan cookies: CORS abierto no expone nada y deja descubrir el servidor desde el navegador.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version" };
const SIN_CACHE = { "Cache-Control": "no-store", Pragma: "no-cache" };

export const respuestaJson = (cuerpo: unknown, estado = 200, cache = false) =>
  Response.json(cuerpo, { status: estado, headers: { ...CORS, ...(cache ? { "Cache-Control": "public, max-age=300" } : SIN_CACHE) } });

export const errorOAuth = (error: string, descripcion: string, estado = 400, extra: Record<string, string> = {}) =>
  Response.json({ error, error_description: descripcion }, { status: estado, headers: { ...CORS, ...SIN_CACHE, ...extra } });

export const preflight = () => new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Max-Age": "86400" } });

const MAX_CUERPO = 16 * 1024;

/** Cuerpo application/x-www-form-urlencoded (RFC 6749 §3.2), acotado. null si no corresponde. */
export async function leerFormulario(req: Request): Promise<URLSearchParams | null> {
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded")) return null;
  const texto = await req.text();
  return texto.length > MAX_CUERPO ? null : new URLSearchParams(texto);
}

/** JSON acotado para el registro (RFC 7591). null si no es un objeto. */
export async function leerJson(req: Request): Promise<Record<string, unknown> | null> {
  const texto = await req.text();
  if (texto.length > MAX_CUERPO) return null;
  try {
    const valor: unknown = JSON.parse(texto);
    return valor && typeof valor === "object" && !Array.isArray(valor) ? valor as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * client_id del cuerpo o, si el cliente usa HTTP Basic, del usuario de la cabecera. Los clientes son
 * públicos: un secreto, si viene, se ignora.
 */
export function clienteDeSolicitud(req: Request, form: URLSearchParams): string {
  const basic = req.headers.get("authorization")?.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i)?.[1];
  if (basic) {
    const usuario = Buffer.from(basic, "base64").toString("utf8").split(":")[0];
    if (usuario) {
      try { return decodeURIComponent(usuario); } catch { return ""; }
    }
  }
  return form.get("client_id") ?? "";
}

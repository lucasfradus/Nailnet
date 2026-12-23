import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { validarTokenAcceso } from "@nailnet/database/oauth";
import { conOrigen } from "@nailnet/database/origen";
import { db } from "@/lib/db";
import { ingresoStaffPendiente } from "@nailnet/database/consentimiento-staff";
import { servidorMcp, servidorMcpConsentimientoPendiente } from "@/lib/mcp";
import { urlMetadataRecurso } from "@/lib/oauth";

// Conector MCP para Claude y ChatGPT (D24, doc 38): Streamable HTTP sin estado. Cada request se autentica sola
// contra la base (token, usuario y membresía vigentes) y se resuelve sin sesión de transporte.
export const dynamic = "force-dynamic";

/** RFC 9728 §5.1: el 401 indica dónde está la metadata para que el cliente (Claude o ChatGPT) inicie el OAuth. */
function noAutorizado(error?: "invalid_token") {
  const desafio = `Bearer resource_metadata="${urlMetadataRecurso()}"${error ? `, error="${error}"` : ""}`;
  return Response.json({ error: error ?? "invalid_request", error_description: "Falta un token de acceso válido" }, { status: 401, headers: { "WWW-Authenticate": desafio, "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const acceso = await validarTokenAcceso(db(), token);
  if (!token || !acceso) return noAutorizado(token ? "invalid_token" : undefined);

  // Doc 47: el staff con el consentimiento sin firmar (o sin las fotos del DNI, doc 56) no opera desde el asistente.
  const pendiente = await ingresoStaffPendiente(db(), acceso.usuarioId, acceso.organizacionId);
  const server = pendiente ? servidorMcpConsentimientoPendiente() : await servidorMcp(acceso);
  const transporte = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transporte);
  try {
    // Todo lo que se audite dentro de esta request queda con origen MCP.
    return await conOrigen("MCP", () => transporte.handleRequest(req, { authInfo: { token, clientId: acceso.clienteId, scopes: [], extra: { ...acceso } } }));
  } finally {
    // Con respuesta JSON el cuerpo ya está completo: el servidor de esta request no se vuelve a usar.
    await server.close();
  }
}

// Sin estado no hay stream de notificaciones (GET) ni sesión que cerrar (DELETE): 405 según la spec.
const soloPost = () => new Response(null, { status: 405, headers: { Allow: "POST" } });
export const GET = soloPost;
export const DELETE = soloPost;

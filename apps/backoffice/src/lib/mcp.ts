import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AccesoDenegado } from "@nailnet/domain";
import { misPermisos } from "@nailnet/database/mcp";
import type { AccesoMcp } from "@nailnet/database/oauth";
import { conOrigen } from "@nailnet/database/origen";
import { db } from "./db";

// Conector MCP para Claude (D24, doc 38). Un servidor por request (transporte sin estado), armado con el
// usuario y la organización de la conexión. Las tools llaman a @nailnet/database con ese actor: los
// permisos los decide el repositorio, igual que desde el panel.

const texto = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });

/** Corre la tool con origen MCP en la auditoría y traduce la falta de permiso a un error legible. */
async function ejecutar(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try { return await conOrigen("MCP", fn); }
  catch (e) {
    if (e instanceof AccesoDenegado) return { ...texto("No tenés acceso a esto. Si creés que deberías, consultalo con quien administra tu sede."), isError: true };
    throw e;
  }
}

const lista = (items: string[]) => items.length ? items.map(i => `- ${i}`).join("\n") : "- (nada)";

export function servidorMcp(acceso: AccesoMcp) {
  const server = new McpServer({ name: "nailnet", title: "NailNet", version: "0.1.0" });

  server.registerTool("mis_permisos", {
    title: "Mis permisos",
    description: "Rol, sedes y qué puede hacer en NailNet la persona conectada. Consultalo antes de explicar cómo hacer algo, para no explicar algo que no puede hacer.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, () => ejecutar(async () => {
    const p = await misPermisos(db(), acceso.usuarioId, acceso.organizacionId);
    return texto([
      `Organización: ${p.organizacion}`,
      `Rol: ${p.roles.map(r => `${r.rol} (${r.alcance})`).join("; ") || "sin rol asignado"}`,
      `Sedes: ${p.sedes.join(", ") || "ninguna"}`,
      "", "Puede:", lista(p.puede),
      "", "No puede:", lista(p.noPuede),
    ].join("\n"));
  }));

  return server;
}

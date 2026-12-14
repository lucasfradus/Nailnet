import { metadataRecurso, preflight, respuestaJson } from "@/lib/oauth";

// RFC 9728. Responde en la raíz y en la ruta con el path del recurso (/api/mcp), que es la que se anuncia.
export const dynamic = "force-dynamic";
export const GET = () => respuestaJson(metadataRecurso(), 200, true);
export const OPTIONS = preflight;

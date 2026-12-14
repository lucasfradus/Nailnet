import { metadataServidor, preflight, respuestaJson } from "@/lib/oauth";

// RFC 8414. El issuer no tiene path, pero algunos clientes le agregan el del recurso: se responde igual.
export const dynamic = "force-dynamic";
export const GET = () => respuestaJson(metadataServidor(), 200, true);
export const OPTIONS = preflight;

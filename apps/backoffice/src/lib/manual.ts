import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parsearManual, type Manual } from "@nailnet/domain/manual";

// El manual de uso para el conector MCP (doc 38, etapa 2). El backoffice arranca desde el repo completo
// (`npm run start -w`, cwd = apps/backoffice), así que el archivo está en disco. Se lee y se parte una vez
// por proceso: un cambio en el manual redespliega el backoffice (watchPatterns en .railway/railway.ts).

const CANDIDATOS = ["../../docs/manual/manual-usuario.md", "docs/manual/manual-usuario.md"];
let cache: Manual | null = null;

export function manual(): Manual {
  if (cache) return cache;
  const ruta = CANDIDATOS.map(c => resolve(process.cwd(), c)).find(existsSync);
  if (!ruta) throw new Error(`No se encontró el manual de uso (buscado desde ${process.cwd()})`);
  cache = parsearManual(readFileSync(ruta, "utf8"));
  return cache;
}

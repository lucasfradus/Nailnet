import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";

/**
 * Pares de servicios simultáneos de la organización (doc 34), como mapa servicio → servicios con los que
 * combina. Vive aparte de `catalogo.ts` a propósito: lo usan la disponibilidad y el portal, que corren en el
 * worker, y `catalogo.ts` arrastra el procesamiento de imágenes (sharp), que rompe el bundle del worker.
 */
export async function paresSimultaneos(db: Database | Prisma.TransactionClient, organizacionId: string): Promise<Map<string, Set<string>>> {
  const pares = await db.servicioSimultaneo.findMany({ where: { organizacionId }, select: { servicioAId: true, servicioBId: true } });
  const mapa = new Map<string, Set<string>>();
  const sumar = (a: string, b: string) => { if (!mapa.has(a)) mapa.set(a, new Set()); mapa.get(a)!.add(b); };
  for (const p of pares) { sumar(p.servicioAId, p.servicioBId); sumar(p.servicioBId, p.servicioAId); }
  return mapa;
}

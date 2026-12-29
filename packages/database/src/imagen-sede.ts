import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";

/** Borra una imagen que dejó de estar referenciada (después de actualizar la referencia). */
export async function borrarImagenHuerfana(tx: Prisma.TransactionClient, imagenId: string | null) {
  if (!imagenId) return;
  await tx.imagen.deleteMany({ where: { id: imagenId, servicios: { none: {} }, serviciosSede: { none: {} }, profesionales: { none: {} }, reservaItems: { none: {} }, sedesPortada: { none: {} } } });
}

/**
 * Imagen propia de la sede para un servicio global (D23, doc 37, etapa 3). Para lecturas que ya tienen el
 * servicio con su `imagenId` y la sede por otro lado (reservas): devuelve las propias por `sedeId:servicioId`,
 * y `imagenEnSede` elige la propia o, si no hay, la del servicio. Módulo aparte para que el portal no cargue
 * el catálogo ni sharp.
 */
export async function imagenesPropias(db: Database, pares: { sedeId: string; servicioId: string }[]) {
  if (!pares.length) return new Map<string, string>();
  const filas = await db.servicioSede.findMany({
    where: { sedeId: { in: [...new Set(pares.map(p => p.sedeId))] }, servicioId: { in: [...new Set(pares.map(p => p.servicioId))] }, imagenId: { not: null } },
    select: { sedeId: true, servicioId: true, imagenId: true },
  });
  return new Map(filas.map(f => [`${f.sedeId}:${f.servicioId}`, f.imagenId!]));
}

export const imagenEnSede = (propias: Map<string, string>, sedeId: string, servicio: { id: string; imagenId: string | null }) =>
  propias.get(`${sedeId}:${servicio.id}`) ?? servicio.imagenId;

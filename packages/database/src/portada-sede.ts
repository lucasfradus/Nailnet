import { AccesoDenegado } from "@nailnet/domain";
import type { Database } from "./client.ts";
import { auditar, exigirIds, sedesConPermiso } from "./access.ts";
import { borrarImagenHuerfana, insertarImagen, procesarImagen } from "./imagenes.ts";

/**
 * Reemplaza (o quita, con null) la foto de portada de la sede en el portal. Exige `sede:administrar` sobre una
 * sede activa, igual que el resto de «Datos de la sede». Sin portada propia, el portal muestra la general.
 * Módulo aparte de `access.ts` para que lo que solo autoriza no cargue sharp (el worker no lo tiene).
 */
export async function guardarPortadaSede(db: Database, actorId: string, organizacionId: string, sedeId: string, archivo: Uint8Array | null) {
  exigirIds(sedeId);
  const exigir = async (c: Parameters<typeof sedesConPermiso>[0]) => {
    if (!(await sedesConPermiso(c, actorId, organizacionId, "sede:administrar")).ids.has(sedeId)) throw new AccesoDenegado();
  };
  // Antes de procesar: comprimir una portada cuesta CPU y no se gasta en quien no puede guardarla.
  await exigir(db);
  const imagen = archivo ? await procesarImagen(archivo, "PORTADA") : null;
  await db.$transaction(async tx => {
    await exigir(tx);
    // Bloquea la sede: dos cambios a la vez no dejan una imagen sin dueño.
    await tx.$queryRaw`SELECT id FROM "Sede" WHERE id = ${sedeId}::uuid FOR UPDATE`;
    const { portadaId: anterior } = await tx.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { portadaId: true } });
    if (!imagen && !anterior) return;
    const portadaId = imagen ? await insertarImagen(tx, organizacionId, actorId, imagen) : null;
    await tx.sede.update({ where: { id: sedeId }, data: { portadaId } });
    await borrarImagenHuerfana(tx, anterior);
    await auditar(tx, organizacionId, actorId, imagen ? "sede.portada" : "sede.portada.quitar", "Sede", sedeId, portadaId ? { portadaId } : undefined);
  });
}

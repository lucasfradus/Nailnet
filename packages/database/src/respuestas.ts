import type { ItemSolicitado } from "@nailnet/contracts/publico";
import type { Database } from "./client.ts";
import { borrarImagenHuerfana } from "./imagen-sede.ts";
import type { Tx } from "./reservas.ts";

/** Días después del turno en que se borran las fotos de referencia (no hace falta guardar fotos de clientas). */
export const DIAS_FOTO_REFERENCIA = 30;

/**
 * Guarda en cada ítem del turno las respuestas a las preguntas de su servicio (doc 40). Solo las que el
 * servicio pregunta: un portal viejo o un pedido armado a mano no cargan presión en una manicura. La
 * posición del ítem es la del pedido (el motor asigna en ese orden). Sin dependencias de imágenes (sharp).
 */
export async function guardarRespuestas(tx: Tx, organizacionId: string, reservaId: string, items: readonly ItemSolicitado[]) {
  if (!items.some(i => i.respuestas)) return;
  const servicios = await tx.servicio.findMany({ where: { organizacionId, id: { in: items.map(i => i.servicioId) } }, select: { id: true, preguntas: true } });
  const preguntas = new Map(servicios.map(s => [s.id, s.preguntas]));
  for (const [posicion, item] of items.entries()) {
    const r = item.respuestas, p = preguntas.get(item.servicioId) ?? [];
    if (!r) continue;
    const presion = p.includes("PRESION") ? r.presion : null;
    const ocasion = p.includes("OCASION") ? r.ocasion : null;
    if (!presion && !ocasion) continue;
    await tx.reservaItem.updateMany({ where: { organizacionId, reservaId, posicion }, data: { presion, ocasion, ocasionDetalle: ocasion === "OTRO" ? r.ocasionDetalle : null } });
  }
}

/**
 * Limpieza periódica (worker): borra las fotos de referencia de turnos que terminaron hace más de
 * DIAS_FOTO_REFERENCIA días. Una reprogramación comparte la foto entre el turno viejo y el nuevo: la imagen
 * se borra cuando ningún ítem la usa. Acá y no en referencias.ts porque el worker no carga sharp.
 */
export async function borrarFotosReferenciaViejas(db: Database, ahora = new Date(), limite = 200) {
  const corte = new Date(ahora.getTime() - DIAS_FOTO_REFERENCIA * 86_400_000);
  const viejas = await db.reservaItem.findMany({ where: { fotoReferenciaId: { not: null }, fin: { lt: corte } }, select: { id: true, fotoReferenciaId: true }, take: limite });
  for (const v of viejas) await db.$transaction(async tx => {
    await tx.reservaItem.updateMany({ where: { id: v.id, fotoReferenciaId: v.fotoReferenciaId }, data: { fotoReferenciaId: null } });
    await borrarImagenHuerfana(tx, v.fotoReferenciaId);
  });
  return viejas.length;
}

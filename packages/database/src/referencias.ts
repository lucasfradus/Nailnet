import { AccesoDenegado, tienePermiso } from "@nailnet/domain";
import { hashToken } from "@nailnet/domain/credenciales";
import type { Database } from "./client.ts";
import { DatosInvalidos, asignacionesActor, exigirIds, sedesConPermiso } from "./access.ts";
import { borrarImagenHuerfana, insertarImagen, procesarImagen } from "./imagenes.ts";
import { tokenConFormato } from "./publico.ts";

/**
 * Foto de referencia de un peinado o maquillaje (doc 40). La clienta la sube después de reservar, con el
 * token que le dio la reserva: no hay subida anónima y la reserva no depende de la foto. Se procesa como
 * cualquier imagen (se valida que lo sea, se endereza, se le quitan los metadatos como el GPS y se achica a
 * 1200 px en WebP) y es privada: el endpoint público de imágenes no la sirve; el personal la ve con sesión.
 */

/** Sumar o cambiar la foto: mientras el turno está pendiente o confirmado y todavía no empezó. */
const ABIERTOS = new Set(["PENDIENTE_PAGO", "PAGO_EN_REVISION", "CONFIRMADA"]);

export async function subirFotoReferencia(db: Database, token: string | null, posicion: number, archivo: Uint8Array, ahora = new Date()) {
  if (!tokenConFormato(token)) throw new AccesoDenegado();
  if (!Number.isInteger(posicion) || posicion < 0 || posicion > 3) throw new DatosInvalidos("Servicio inválido");
  const t = await db.tokenReserva.findFirst({
    where: { tokenHash: hashToken(token), revocadoEn: null, expiraEn: { gt: ahora } },
    select: { organizacionId: true, reserva: { select: { estado: true, expiraEn: true, iniciadaEn: true, items: { where: { posicion }, select: { id: true, servicio: { select: { preguntas: true } } } } } } },
  });
  if (!t) throw new AccesoDenegado();
  const r = t.reserva, item = r.items[0];
  if (!item || !item.servicio.preguntas.includes("FOTO_REFERENCIA")) throw new DatosInvalidos("Este servicio no pide foto de referencia");
  const vencida = r.estado !== "CONFIRMADA" && r.expiraEn !== null && r.expiraEn <= ahora;
  if (!ABIERTOS.has(r.estado) || vencida || r.iniciadaEn) throw new DatosInvalidos("El turno ya no admite cambios");
  const imagen = await procesarImagen(archivo, "REFERENCIA");
  await db.$transaction(async tx => {
    const previa = await tx.reservaItem.findUniqueOrThrow({ where: { id: item.id }, select: { fotoReferenciaId: true } });
    const id = await insertarImagen(tx, t.organizacionId, null, imagen);
    await tx.reservaItem.update({ where: { id: item.id }, data: { fotoReferenciaId: id } });
    await borrarImagenHuerfana(tx, previa.fotoReferenciaId);
  });
}

/**
 * La foto para el personal: quien gestiona turnos de la sede del turno, o el staff del servicio que la tiene
 * (Mis turnos, doc 42). Si no, 404 sin distinguir.
 */
export async function fotoReferencia(db: Database, actorId: string, organizacionId: string, imagenId: string) {
  exigirIds(imagenId);
  const item = await db.reservaItem.findFirst({ where: { organizacionId, fotoReferenciaId: imagenId }, select: { profesionalId: true, reserva: { select: { sedeId: true } }, fotoReferencia: { select: { datos: true, mime: true, sha256: true } } } });
  if (!item?.fotoReferencia) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (ids.has(item.reserva.sedeId)) return item.fotoReferencia;
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const propia = actor.some(a => tienePermiso(a, "agenda:propia"))
    && await db.profesional.count({ where: { organizacionId, usuarioId: actorId, id: item.profesionalId } }) > 0;
  if (!propia) throw new AccesoDenegado();
  return item.fotoReferencia;
}


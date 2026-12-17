import { AccesoDenegado } from "@nailnet/domain";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { exigirIds, sedesConPermiso } from "./access.ts";

/**
 * Avisos de reservas web (doc 41). El aviso no es una tabla que sincronizar: es el propio ReservaEvento
 * que hizo la clienta en el portal (sin operador: actorId NULL) sobre una reserva ONLINE. Cuenta:
 * - turno nuevo que quedó confirmado al reservar (sin seña) → NUEVA;
 * - seña acreditada por Mercado Pago (el turno pasa a confirmado) → NUEVA;
 * - cancelación de un turno confirmado desde el portal → CANCELADA.
 * Una reserva con seña que nunca se paga no avisa: vence sola y no ocupa a nadie.
 * "Visto" es compartido por sede (AvisoReservaVisto): lo marca una recepcionista y deja de figurar para todas.
 */

/** Solo se miran los últimos días: lo más viejo ya no es "nuevo" para recepción. */
export const VENTANA_AVISOS_DIAS = 7;
const LIMITE = 200;

export type TipoAvisoWeb = "NUEVA" | "CANCELADA";
export type AvisoWeb = {
  /** Id del ReservaEvento. */
  id: string;
  tipo: TipoAvisoWeb;
  /** La clienta pagó la seña (la confirmación llegó por Mercado Pago). */
  conSena: boolean;
  creado: Date;
  reservaId: string;
  estadoReserva: string;
  cliente: string;
  telefono: string | null;
  inicio: Date | null;
  servicios: string[];
  profesionales: string[];
  /** Doc 43: cada servicio con su profesional y si la clienta eligió «cualquier profesional». */
  items: { itemId: string; servicio: string; profesional: string; eligioCualquiera: boolean }[];
  /** Algún servicio se reservó con «cualquier profesional». */
  eligioCualquiera: boolean;
  visto: { por: string; en: Date } | null;
};

const nombre = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");

async function exigirSede(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  exigirIds(sedeId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(sedeId)) throw new AccesoDenegado();
}

/** Los eventos que son aviso web de esta sede, dentro de la ventana. */
function dondeAvisos(organizacionId: string, sedeId: string, ahora: Date): Prisma.ReservaEventoWhereInput {
  return {
    organizacionId, actorId: null,
    createdAt: { gte: new Date(ahora.getTime() - VENTANA_AVISOS_DIAS * 86_400_000) },
    reserva: { sedeId, canal: "ONLINE" },
    OR: [
      { tipo: "CREADA", estadoNuevo: "CONFIRMADA" },
      { tipo: "CONFIRMADA", estadoNuevo: "CONFIRMADA" },
      { tipo: "CANCELADA", estadoAnterior: "CONFIRMADA" },
    ],
  };
}

/** Avisos de la sede, los más nuevos primero. `soloPendientes`: solo los que nadie marcó como vistos. */
export async function listarAvisosWeb(db: Database, actorId: string, organizacionId: string, sedeId: string, opciones: { soloPendientes?: boolean; limite?: number } = {}, ahora = new Date()): Promise<AvisoWeb[]> {
  await exigirSede(db, actorId, organizacionId, sedeId);
  const eventos = await db.reservaEvento.findMany({
    where: { ...dondeAvisos(organizacionId, sedeId, ahora), ...(opciones.soloPendientes ? { visto: null } : {}) },
    orderBy: [{ createdAt: "desc" }, { orden: "desc" }],
    take: Math.min(opciones.limite ?? LIMITE, LIMITE),
    select: {
      id: true, tipo: true, createdAt: true,
      visto: { select: { vistoPor: true, vistoEn: true } },
      reserva: { select: {
        id: true, estado: true, clienteProvisional: true,
        cliente: { select: { nombre: true, apellido: true, telefono: true } },
        items: { orderBy: { posicion: "asc" }, select: { id: true, inicio: true, eligioCualquiera: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } } } },
      } },
    },
  });
  const usuarios = [...new Set(eventos.map(e => e.visto?.vistoPor).filter((x): x is string => !!x))];
  const nombres = new Map(usuarios.length
    ? (await db.usuario.findMany({ where: { id: { in: usuarios } }, select: { id: true, nombre: true } })).map(u => [u.id, u.nombre])
    : []);
  return eventos.map(e => {
    const r = e.reserva;
    return {
      id: e.id,
      tipo: e.tipo === "CANCELADA" ? "CANCELADA" : "NUEVA",
      conSena: e.tipo === "CONFIRMADA",
      creado: e.createdAt,
      reservaId: r.id, estadoReserva: r.estado,
      cliente: r.cliente ? nombre(r.cliente) : r.clienteProvisional ?? "Sin nombre",
      telefono: r.cliente?.telefono ?? null,
      inicio: r.items[0]?.inicio ?? null,
      servicios: r.items.map(i => i.servicio.nombre),
      profesionales: [...new Set(r.items.map(i => nombre(i.profesional)))],
      items: r.items.map(i => ({ itemId: i.id, servicio: i.servicio.nombre, profesional: nombre(i.profesional), eligioCualquiera: i.eligioCualquiera })),
      eligioCualquiera: r.items.some(i => i.eligioCualquiera),
      visto: e.visto ? { por: nombres.get(e.visto.vistoPor) ?? "Otra persona", en: e.visto.vistoEn } : null,
    };
  });
}

/**
 * Para el contador del lateral y el aviso en vivo: cuántos hay sin ver y los últimos. null si el actor no
 * gestiona turnos en esa sede (no ve el aviso; no es un error).
 */
export async function resumenAvisosWeb(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()) {
  try {
    const recientes = await listarAvisosWeb(db, actorId, organizacionId, sedeId, { soloPendientes: true, limite: 5 }, ahora);
    const pendientes = recientes.length < 5 ? recientes.length
      : await db.reservaEvento.count({ where: { ...dondeAvisos(organizacionId, sedeId, ahora), visto: null } });
    return { pendientes, recientes };
  } catch (e) {
    if (e instanceof AccesoDenegado) return null;
    throw e;
  }
}

/**
 * Marca avisos como vistos para toda la sede. `ids`: los elegidos; "todos": los pendientes de la ventana.
 * Solo toma ids que sean avisos de esta sede; los ya vistos conservan quién los vio primero.
 */
export async function marcarAvisosWebVistos(db: Database, actorId: string, organizacionId: string, sedeId: string, ids: string[] | "todos", ahora = new Date()): Promise<number> {
  await exigirSede(db, actorId, organizacionId, sedeId);
  if (ids !== "todos") { if (!ids.length) return 0; exigirIds(...ids); }
  const eventos = await db.reservaEvento.findMany({
    where: { ...dondeAvisos(organizacionId, sedeId, ahora), visto: null, ...(ids === "todos" ? {} : { id: { in: ids } }) },
    select: { id: true },
  });
  if (!eventos.length) return 0;
  const { count } = await db.avisoReservaVisto.createMany({
    data: eventos.map(e => ({ reservaEventoId: e.id, organizacionId, vistoPor: actorId, vistoEn: ahora })),
    skipDuplicates: true,
  });
  return count;
}

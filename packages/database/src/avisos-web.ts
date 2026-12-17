import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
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
  /** Ficha de la clienta (en el portal sale del email); null si la reserva no tiene ficha. */
  clienteId: string | null;
  cliente: string;
  telefono: string | null;
  inicio: Date | null;
  servicios: string[];
  profesionales: string[];
  /** Doc 43: cada servicio con su profesional y si la clienta eligió «cualquier profesional». */
  items: { itemId: string; servicio: string; profesional: string; eligioCualquiera: boolean; inicio: Date; fin: Date }[];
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
        id: true, estado: true, clienteId: true, clienteProvisional: true,
        cliente: { select: { nombre: true, apellido: true, telefono: true } },
        items: { orderBy: { posicion: "asc" }, select: { id: true, inicio: true, fin: true, eligioCualquiera: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } } } },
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
      reservaId: r.id, estadoReserva: r.estado, clienteId: r.clienteId,
      cliente: r.cliente ? nombre(r.cliente) : r.clienteProvisional ?? "Sin nombre",
      telefono: r.cliente?.telefono ?? null,
      inicio: r.items[0]?.inicio ?? null,
      servicios: r.items.map(i => i.servicio.nombre),
      profesionales: [...new Set(r.items.map(i => nombre(i.profesional)))],
      items: r.items.map(i => ({ itemId: i.id, servicio: i.servicio.nombre, profesional: nombre(i.profesional), eligioCualquiera: i.eligioCualquiera, inicio: i.inicio, fin: i.fin })),
      eligioCualquiera: r.items.some(i => i.eligioCualquiera),
      visto: e.visto ? { por: nombres.get(e.visto.vistoPor) ?? "Otra persona", en: e.visto.vistoEn } : null,
    };
  });
}

/**
 * Para el contador del lateral y el aviso en vivo: cuántas reservas tienen algo sin ver (doc 45: el contador
 * cuenta filas de Reservas web, no avisos sueltos) y los últimos avisos sin ver, para los carteles. null si el
 * actor no gestiona turnos en esa sede (no ve el aviso; no es un error).
 */
export async function resumenAvisosWeb(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()) {
  try {
    const recientes = await listarAvisosWeb(db, actorId, organizacionId, sedeId, { soloPendientes: true, limite: 5 }, ahora);
    const pendientes = recientes.length <= 1 ? recientes.length
      : (await db.reservaEvento.groupBy({ by: ["reservaId"], where: { ...dondeAvisos(organizacionId, sedeId, ahora), visto: null } })).length;
    return { pendientes, recientes };
  } catch (e) {
    if (e instanceof AccesoDenegado) return null;
    throw e;
  }
}

// ─── Reservas web agrupadas (doc 45) ─────────────────────────────────────────

/** Una fila de Reservas web: la reserva con todos sus avisos (nueva, seña, cancelación). */
export type ReservaWeb = {
  reservaId: string;
  estadoReserva: string;
  /** El último aviso de la reserva es la cancelación desde el portal. */
  cancelada: boolean;
  /** La seña se acreditó por Mercado Pago. */
  conSena: boolean;
  inicio: Date | null;
  /** Fin del último servicio (con servicios a la vez, el más largo). */
  fin: Date | null;
  items: AvisoWeb["items"];
  eligioCualquiera: boolean;
  /** Cuándo entró el primer aviso de la reserva y cuándo el último. */
  creado: Date;
  ultimo: Date;
  /** Ids de los avisos que nadie vio todavía: «Marcar visto» los marca todos. */
  pendientes: string[];
  /** Quién vio el último aviso, cuando ya no queda nada pendiente. */
  visto: { por: string; en: Date } | null;
};

/** Reservas de una misma clienta para el mismo día (el del turno, en la hora de la sede). */
export type GrupoReservasWeb = {
  clave: string;
  cliente: string;
  telefono: string | null;
  /** AAAA-MM-DD en la zona de la sede; null si la reserva no tiene horario. */
  dia: string | null;
  reservas: ReservaWeb[];
  pendientes: string[];
  ultimo: Date;
};

/**
 * Arma las filas de Reservas web: una por reserva (con todos sus avisos), agrupadas por clienta y día del turno.
 * Los grupos van del aviso más nuevo al más viejo; dentro de cada grupo, las reservas por horario. Función pura.
 */
export function agruparReservasWeb(avisos: AvisoWeb[], timezone: string): GrupoReservasWeb[] {
  const porReserva = new Map<string, AvisoWeb[]>();
  for (const a of avisos) porReserva.set(a.reservaId, [...(porReserva.get(a.reservaId) ?? []), a]);
  const grupos = new Map<string, GrupoReservasWeb>();
  for (const [reservaId, deReserva] of porReserva) {
    const orden = [...deReserva].sort((x, y) => y.creado.getTime() - x.creado.getTime());
    const ultimo = orden[0]!, primero = orden.at(-1)!;
    const pendientes = orden.filter(a => !a.visto).map(a => a.id);
    const reserva: ReservaWeb = {
      reservaId, estadoReserva: ultimo.estadoReserva,
      cancelada: ultimo.tipo === "CANCELADA",
      conSena: orden.some(a => a.conSena),
      inicio: ultimo.inicio,
      fin: ultimo.items.length ? new Date(Math.max(...ultimo.items.map(i => i.fin.getTime()))) : null,
      items: ultimo.items, eligioCualquiera: ultimo.eligioCualquiera,
      creado: primero.creado, ultimo: ultimo.creado,
      pendientes, visto: pendientes.length ? null : ultimo.visto,
    };
    const dia = reserva.inicio ? aLocal(reserva.inicio, timezone).fecha : null;
    const clave = `${ultimo.clienteId ?? `reserva:${reservaId}`}|${dia ?? ""}`;
    const grupo = grupos.get(clave);
    if (!grupo) {
      grupos.set(clave, { clave, cliente: ultimo.cliente, telefono: ultimo.telefono, dia, reservas: [reserva], pendientes: [...pendientes], ultimo: reserva.ultimo });
      continue;
    }
    grupo.reservas.push(reserva);
    grupo.pendientes.push(...pendientes);
    if (reserva.ultimo > grupo.ultimo) grupo.ultimo = reserva.ultimo;
  }
  const lista = [...grupos.values()];
  for (const g of lista) g.reservas.sort((x, y) => (x.inicio?.getTime() ?? 0) - (y.inicio?.getTime() ?? 0));
  return lista.sort((x, y) => y.ultimo.getTime() - x.ultimo.getTime());
}

/**
 * Reservas web de la sede, agrupadas por clienta y día (doc 45). `soloPendientes`: los grupos con algo sin ver,
 * enteros (con las reservas ya vistas de esa clienta ese día, para tener el contexto).
 */
export async function listarReservasWeb(db: Database, actorId: string, organizacionId: string, sedeId: string, opciones: { soloPendientes?: boolean } = {}, ahora = new Date()): Promise<GrupoReservasWeb[]> {
  const avisos = await listarAvisosWeb(db, actorId, organizacionId, sedeId, {}, ahora);
  const { timezone } = await db.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  const grupos = agruparReservasWeb(avisos, timezone);
  return opciones.soloPendientes ? grupos.filter(g => g.pendientes.length) : grupos;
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

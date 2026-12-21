import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { avisosTurno, type Conversacion } from "@nailnet/contracts/publico";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { exigirIds, sedesConPermiso } from "./access.ts";

/**
 * Avisos de reservas web (doc 41). El aviso no es una tabla que sincronizar: es el propio ReservaEvento
 * que hizo la clienta en el portal (sin operador: actorId NULL) sobre una reserva ONLINE. Cuenta:
 * - turno nuevo que quedó confirmado al reservar (sin seña) → NUEVA;
 * - seña acreditada por Mercado Pago (el turno pasa a confirmado) → NUEVA;
 * - cancelación de un turno confirmado desde el portal → CANCELADA.
 * Una reserva con seña que nunca se paga no avisa: vence sola y no ocupa a nadie (doc 48: igual se lista
 * aparte, sin sonar, en «Señas sin pagar»).
 * "Visto" es compartido por sede (AvisoReservaVisto): lo marca una recepcionista y deja de figurar para todas.
 */

/** Solo se miran los últimos días: lo más viejo ya no es "nuevo" para recepción. */
export const VENTANA_AVISOS_DIAS = 7;
const LIMITE = 200;

/** Un servicio de la reserva. Doc 43: con su profesional y si la clienta eligió «cualquier profesional». */
export type ItemReservaWeb = {
  itemId: string; servicioId: string; servicio: string; profesionalId: string; profesional: string;
  eligioCualquiera: boolean; inicio: Date; fin: Date;
};

/** Lo que muestra la bandeja de una reserva, salga de un aviso o de la lista de señas sin pagar (doc 48). */
type DatosReserva = {
  reservaId: string;
  estadoReserva: string;
  /** Doc 54: recepción la reprogramó (la reserva quedó cancelada y la reemplaza otra). Para no mostrarla como cancelada. */
  reprogramada?: boolean;
  /** Ficha de la clienta (en el portal sale del email); null si la reserva no tiene ficha. */
  clienteId: string | null;
  cliente: string;
  /** Solo el nombre de pila, para saludarla en el WhatsApp. */
  nombreCliente: string;
  telefono: string | null;
  inicio: Date | null;
  items: ItemReservaWeb[];
  /** Algún servicio se reservó con «cualquier profesional». */
  eligioCualquiera: boolean;
  /** Doc 48: precio pactado al reservar y seña, en centavos (números: viajan en el JSON del aviso en vivo). */
  total: number;
  sena: number | null;
  /** Doc 48: alergias de la ficha, conversación y respuestas a las preguntas del servicio; y la nota del turno. */
  avisos: string[];
  notas: string | null;
};

export type TipoAvisoWeb = "NUEVA" | "CANCELADA";
export type AvisoWeb = DatosReserva & {
  /** Id del ReservaEvento. */
  id: string;
  tipo: TipoAvisoWeb;
  /** La clienta pagó la seña (la confirmación llegó por Mercado Pago). */
  conSena: boolean;
  creado: Date;
  servicios: string[];
  profesionales: string[];
  visto: { por: string; en: Date } | null;
};

const nombre = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");
const centavos = (d: Prisma.Decimal | null) => (d === null ? null : Math.round(Number(d) * 100));

const SELECT_RESERVA = {
  id: true, estado: true, clienteId: true, clienteProvisional: true, notas: true, conversacion: true, reemplazadaPor: { select: { id: true } },
  cliente: { select: { nombre: true, apellido: true, telefono: true, alergias: true, alergiasDetalle: true } },
  items: { orderBy: { posicion: "asc" }, select: {
    id: true, inicio: true, fin: true, eligioCualquiera: true, precio: true, sena: true, presion: true, ocasion: true, ocasionDetalle: true,
    servicio: { select: { id: true, nombre: true } }, profesional: { select: { id: true, nombre: true, apellido: true } },
  } },
} satisfies Prisma.ReservaSelect;
type FilaReserva = Prisma.ReservaGetPayload<{ select: typeof SELECT_RESERVA }>;

function datosReserva(r: FilaReserva): DatosReserva {
  // Un servicio sin seña la guarda en 0 (o null en reservas viejas): las dos cosas son «sin seña».
  const senas = r.items.map(i => centavos(i.sena)).filter((s): s is number => !!s);
  const cliente = r.cliente ? nombre(r.cliente) : r.clienteProvisional ?? "Sin nombre";
  return {
    reservaId: r.id, estadoReserva: r.estado, reprogramada: !!r.reemplazadaPor, clienteId: r.clienteId,
    cliente, nombreCliente: r.cliente?.nombre ?? cliente.split(" ")[0]!,
    telefono: r.cliente?.telefono ?? null,
    inicio: r.items[0]?.inicio ?? null,
    items: r.items.map(i => ({ itemId: i.id, servicioId: i.servicio.id, servicio: i.servicio.nombre, profesionalId: i.profesional.id, profesional: nombre(i.profesional), eligioCualquiera: i.eligioCualquiera, inicio: i.inicio, fin: i.fin })),
    eligioCualquiera: r.items.some(i => i.eligioCualquiera),
    total: r.items.reduce((t, i) => t + (centavos(i.precio) ?? 0), 0),
    sena: senas.length ? senas.reduce((t, s) => t + s, 0) : null,
    avisos: avisosTurno(r.cliente, r.conversacion as Conversacion | null, r.items),
    notas: r.notas?.trim() || null,
  };
}

async function exigirSede(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  exigirIds(sedeId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(sedeId)) throw new AccesoDenegado();
}

/** Los eventos que son aviso web de esta sede (o de estas sedes), dentro de la ventana. */
function dondeAvisos(organizacionId: string, sedeId: string | { in: string[] }, ahora: Date): Prisma.ReservaEventoWhereInput {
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
    select: { id: true, tipo: true, createdAt: true, visto: { select: { vistoPor: true, vistoEn: true } }, reserva: { select: SELECT_RESERVA } },
  });
  const usuarios = [...new Set(eventos.map(e => e.visto?.vistoPor).filter((x): x is string => !!x))];
  const nombres = new Map(usuarios.length
    ? (await db.usuario.findMany({ where: { id: { in: usuarios } }, select: { id: true, nombre: true } })).map(u => [u.id, u.nombre])
    : []);
  return eventos.map(e => {
    const datos = datosReserva(e.reserva);
    return {
      ...datos,
      id: e.id,
      tipo: e.tipo === "CANCELADA" ? "CANCELADA" : "NUEVA",
      conSena: e.tipo === "CONFIRMADA",
      creado: e.createdAt,
      servicios: datos.items.map(i => i.servicio),
      profesionales: [...new Set(datos.items.map(i => i.profesional))],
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

/**
 * Doc 48: reservas con algo sin ver en las otras sedes donde el actor gestiona turnos (la bandeja muestra solo
 * la sede elegida). Solo las que tienen pendientes.
 */
export async function pendientesOtrasSedes(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()): Promise<{ sedeId: string; pendientes: number }[]> {
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  const otras = [...ids].filter(id => id !== sedeId);
  if (!otras.length) return [];
  const eventos = await db.reservaEvento.findMany({
    where: { ...dondeAvisos(organizacionId, { in: otras }, ahora), visto: null },
    select: { reservaId: true, reserva: { select: { sedeId: true } } },
  });
  const porSede = new Map<string, Set<string>>();
  for (const e of eventos) porSede.set(e.reserva.sedeId, (porSede.get(e.reserva.sedeId) ?? new Set()).add(e.reservaId));
  return [...porSede].map(([id, reservas]) => ({ sedeId: id, pendientes: reservas.size }));
}

// ─── Reservas web agrupadas (doc 45) ─────────────────────────────────────────

/** Una fila de Reservas web: la reserva con todos sus avisos (nueva, seña, cancelación). */
export type ReservaWeb = Omit<DatosReserva, "clienteId" | "cliente" | "nombreCliente" | "telefono"> & {
  /** El último aviso de la reserva es la cancelación desde el portal. */
  cancelada: boolean;
  /** La seña se acreditó por Mercado Pago. */
  conSena: boolean;
  /** Fin del último servicio (con servicios a la vez, el más largo). */
  fin: Date | null;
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
  clienteId: string | null;
  cliente: string;
  nombreCliente: string;
  telefono: string | null;
  /** Doc 48: la clienta no tiene ningún turno atendido en la organización. Sin ficha, false (no se sabe). */
  primeraVez: boolean;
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
      reservaId, estadoReserva: ultimo.estadoReserva, reprogramada: ultimo.reprogramada,
      cancelada: ultimo.tipo === "CANCELADA",
      conSena: orden.some(a => a.conSena),
      inicio: ultimo.inicio,
      fin: ultimo.items.length ? new Date(Math.max(...ultimo.items.map(i => i.fin.getTime()))) : null,
      items: ultimo.items, eligioCualquiera: ultimo.eligioCualquiera,
      total: ultimo.total, sena: ultimo.sena, avisos: ultimo.avisos, notas: ultimo.notas,
      creado: primero.creado, ultimo: ultimo.creado,
      pendientes, visto: pendientes.length ? null : ultimo.visto,
    };
    const dia = reserva.inicio ? aLocal(reserva.inicio, timezone).fecha : null;
    const clave = `${ultimo.clienteId ?? `reserva:${reservaId}`}|${dia ?? ""}`;
    const grupo = grupos.get(clave);
    if (!grupo) {
      grupos.set(clave, {
        clave, clienteId: ultimo.clienteId, cliente: ultimo.cliente, nombreCliente: ultimo.nombreCliente, telefono: ultimo.telefono,
        primeraVez: false, dia, reservas: [reserva], pendientes: [...pendientes], ultimo: reserva.ultimo,
      });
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

/** Doc 48: filtros de la bandeja, además de «Sin ver» / «Todas». */
export const FILTROS_RESERVAS_WEB = {
  proximas: "Para hoy y mañana",
  hoy: "Entraron hoy",
  canceladas: "Canceladas",
  cualquiera: "Asignar profesional",
} as const;
export type FiltroReservasWeb = keyof typeof FILTROS_RESERVAS_WEB;
export const esFiltroReservasWeb = (x: unknown): x is FiltroReservasWeb => typeof x === "string" && Object.hasOwn(FILTROS_RESERVAS_WEB, x);

/**
 * Aplica un filtro de la bandeja. «Para hoy y mañana» deja grupos enteros; los demás miran cada reserva y el grupo
 * queda solo con las que cumplen (y sus pendientes). `hoy` y `manana`: AAAA-MM-DD en la zona de la sede. Pura.
 * Doc 48: «Entraron hoy» mira cuándo llegó la última novedad de la reserva (no cuándo es el turno): la que se
 * sacó o se señó hoy, y también la reserva vieja que la clienta canceló hoy.
 */
export function filtrarReservasWeb(grupos: GrupoReservasWeb[], filtro: FiltroReservasWeb, hoy: string, manana: string, timezone: string): GrupoReservasWeb[] {
  if (filtro === "proximas") return grupos.filter(g => g.dia === hoy || g.dia === manana);
  const cumple = filtro === "hoy" ? (r: ReservaWeb) => aLocal(r.ultimo, timezone).fecha === hoy
    : filtro === "canceladas" ? (r: ReservaWeb) => r.cancelada
    : (r: ReservaWeb) => r.eligioCualquiera && !r.cancelada;
  return grupos.flatMap(g => {
    const reservas = g.reservas.filter(cumple);
    return reservas.length ? [{ ...g, reservas, pendientes: reservas.flatMap(r => r.pendientes) }] : [];
  });
}

/**
 * Doc 48: separa lo urgente (turnos de hoy y mañana, por horario) del resto (que conserva su orden: lo más nuevo
 * primero). Una cancelación para dentro de dos horas no puede quedar debajo de un turno de la semana que viene.
 */
export function separarProximas(grupos: GrupoReservasWeb[], hoy: string, manana: string) {
  const esProxima = (g: GrupoReservasWeb) => g.dia === hoy || g.dia === manana;
  const inicio = (g: GrupoReservasWeb) => g.reservas[0]?.inicio?.getTime() ?? 0;
  return { proximas: grupos.filter(esProxima).sort((x, y) => inicio(x) - inicio(y)), resto: grupos.filter(g => !esProxima(g)) };
}

/**
 * Reservas web de la sede, agrupadas por clienta y día (doc 45). `soloPendientes`: los grupos con algo sin ver,
 * enteros (con las reservas ya vistas de esa clienta ese día, para tener el contexto).
 */
export async function listarReservasWeb(db: Database, actorId: string, organizacionId: string, sedeId: string, opciones: { soloPendientes?: boolean } = {}, ahora = new Date()): Promise<GrupoReservasWeb[]> {
  const avisos = await listarAvisosWeb(db, actorId, organizacionId, sedeId, {}, ahora);
  const { timezone } = await db.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  const todos = agruparReservasWeb(avisos, timezone);
  const grupos = opciones.soloPendientes ? todos.filter(g => g.pendientes.length) : todos;
  // Doc 48: «Primera vez» = la ficha no tiene ningún turno atendido en la organización (en ninguna sede).
  const clientes = [...new Set(grupos.map(g => g.clienteId).filter((x): x is string => !!x))];
  if (clientes.length) {
    const atendidas = await db.reserva.groupBy({ by: ["clienteId"], where: { organizacionId, clienteId: { in: clientes }, estado: "ATENDIDA" } });
    const conHistoria = new Set(atendidas.map(a => a.clienteId));
    for (const g of grupos) g.primeraVez = !!g.clienteId && !conHistoria.has(g.clienteId);
  }
  return grupos;
}

// ─── Señas sin pagar (doc 48) ────────────────────────────────────────────────

export type SenaPendienteWeb = DatosReserva & {
  /** Hasta cuándo se puede pagar; null mientras Mercado Pago revisa el pago (PAGO_EN_REVISION). */
  expiraEn: Date | null;
  creado: Date;
};

/**
 * Doc 48: turnos que la clienta sacó en el portal y todavía no pagó (o cuyo pago está en revisión). No avisan
 * (doc 41: si no se paga, vence solo), pero recepción puede escribirle antes de que se pierda el turno. Las ya
 * vencidas no se muestran aunque el trabajo que las expira no haya pasado todavía.
 */
export async function listarSenasPendientesWeb(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()): Promise<SenaPendienteWeb[]> {
  await exigirSede(db, actorId, organizacionId, sedeId);
  const reservas = await db.reserva.findMany({
    where: {
      organizacionId, sedeId, canal: "ONLINE",
      OR: [{ estado: "PENDIENTE_PAGO", expiraEn: { gt: ahora } }, { estado: "PAGO_EN_REVISION" }],
    },
    orderBy: { createdAt: "desc" },
    take: LIMITE,
    select: { ...SELECT_RESERVA, expiraEn: true, createdAt: true },
  });
  return reservas.map(r => ({ ...datosReserva(r), expiraEn: r.estado === "PAGO_EN_REVISION" ? null : r.expiraEn, creado: r.createdAt }));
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

import { AccesoDenegado } from "@nailnet/domain";
import { aHora, aLocal, aUtc, validarFecha } from "@nailnet/domain/agenda";
import { aCentavos } from "@nailnet/domain/catalogo";
import { asignarEn, MAXIMO_SERVICIOS_RECEPCION, puedeOcupar } from "@nailnet/domain/disponibilidad";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import type { Conversacion, Ocasion, Presion } from "../generated/client/enums.ts";
import { avisosTurno, cancelableConfirmado } from "@nailnet/contracts/publico";
import { DatosInvalidos, auditar, exigirIds, sedesConPermiso } from "./access.ts";
import { agregadosAlCobrar, conAgregadoDe } from "./agregados-cobro.ts";
import { configuracionEfectiva } from "./configuracion.ts";
import { ConfiguracionIncompleta, TURNO_PISABLE, cargarConsulta, reservaActiva, type OpcionesConsulta, type Pedido } from "./disponibilidad.ts";
import { encolarEmailReserva } from "./emails.ts";
import { asignarSesion, crearPackCliente, sesionesTrasEvento } from "./packs.ts";
import { acreditarSena } from "./saldo-favor.ts";

type Tx = Prisma.TransactionClient;
type Estado = "PENDIENTE_PAGO" | "PAGO_EN_REVISION" | "CONFIRMADA" | "ATENDIDA" | "AUSENTE" | "CANCELADA" | "EXPIRADA";

/** El horario pedido ya no está libre (lo tomó otra persona o cambió la agenda). HTTP 409. */
export class TurnoNoDisponible extends Error {
  constructor() { super("Ese horario ya no está disponible. Elegí otro."); this.name = "TurnoNoDisponible"; }
}

const ordenar = (ids: Iterable<string>) => [...new Set(ids)].sort();

/**
 * Protocolo de exclusión (doc 16): bloquear FOR UPDATE las filas de los profesionales candidatos y
 * de los recursos de los tipos requeridos, siempre ordenados por ID (primero profesionales, luego
 * recursos). Jornadas, ausencias y otros turnos toman el mismo lock de fila del profesional.
 */
export type { Tx };
export async function bloquearAgenda(tx: Tx, profesionales: string[], recursos: string[]) {
  if (profesionales.length) await tx.$queryRaw`SELECT id FROM "Profesional" WHERE id IN (${Prisma.join(profesionales.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
  if (recursos.length) await tx.$queryRaw`SELECT id FROM "Recurso" WHERE id IN (${Prisma.join(recursos.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
}

const esDeadlock = (e: unknown) => /40P01|deadlock/i.test(String((e as { message?: string })?.message ?? "") + JSON.stringify((e as { meta?: unknown })?.meta ?? ""));
export async function conReintento<T>(fn: () => Promise<T>): Promise<T> {
  for (let intento = 1; ; intento++) {
    try { return await fn(); }
    catch (e) { if (intento < 3 && esDeadlock(e)) continue; throw e; }
  }
}

export async function registrarEvento(tx: Tx, organizacionId: string, reservaId: string, tipo: "CREADA" | "CONFIRMADA" | "EXPIRADA" | "CANCELADA" | "REPROGRAMADA" | "ATENDIDA" | "AUSENTE" | "SERVICIO_SUMADO" | "PROFESIONAL_CAMBIADA" | "SERVICIO_CAMBIADO" | "SERVICIO_QUITADO", estadoAnterior: Estado | null, estadoNuevo: Estado, actorId: string | null, detalle?: Prisma.InputJsonValue, ahora = new Date()) {
  await tx.reservaEvento.create({ data: { organizacionId, reservaId, tipo, estadoAnterior, estadoNuevo, actorId, detalle } });
  // Doc 69: las sesiones de un pack siguen a su turno por cualquier camino.
  const nuevaReservaId = tipo === "REPROGRAMADA" ? (detalle as { nuevaReservaId?: string } | undefined)?.nuevaReservaId ?? null : null;
  await sesionesTrasEvento(tx, organizacionId, reservaId, { estadoAnterior, estadoNuevo, nuevaReservaId }, ahora);
  // P03: confirmación, cancelación y reprogramación avisan al cliente por email, en esta misma transacción (outbox).
  await encolarEmailReserva(tx, { organizacionId, reservaId, tipo, estadoNuevo, detalle });
}

/** Retenciones vencidas de estos profesionales pasan a EXPIRADA. El motor ya las ignora; esto mantiene el estado coherente. */
export async function expirarVencidas(tx: Tx, organizacionId: string, profesionales: string[], ahora: Date) {
  const vencidas = await tx.reserva.findMany({ where: { organizacionId, estado: { in: ["PENDIENTE_PAGO", "PAGO_EN_REVISION"] }, expiraEn: { lte: ahora }, items: { some: { profesionalId: { in: profesionales } } } }, select: { id: true, estado: true } });
  for (const v of vencidas) {
    const { count } = await tx.reserva.updateMany({ where: { id: v.id, estado: v.estado }, data: { estado: "EXPIRADA" } });
    if (count) await registrarEvento(tx, organizacionId, v.id, "EXPIRADA", v.estado, "EXPIRADA", null);
  }
}

export type TurnoTomado = { reservaId: string; estado: Estado; expiraEn: Date | null; items: { servicioId: string; profesionalId: string; inicio: Date; fin: Date; recursoIds: string[]; precio: string; sena: string | null }[] };

/**
 * Toma un turno (uno o varios ítems encadenados), todo o nada, con exclusión garantizada.
 * Estado inicial según canal y política (D6): online con seña → PENDIENTE_PAGO por la retención
 * configurada (D4, 15 min por defecto); online sin seña → CONFIRMADA; recepción → CONFIRMADA salvo
 * que la sede exija seña. Recepción requiere cliente, que queda vinculado a la sede.
 */
/**
 * `antes` corre dentro de la transacción, después de los locks y antes de revalidar: lo usa el portal
 * para crear el cliente invitado y aplicar límites por contacto de forma atómica. Puede devolver el
 * cliente a asignar.
 */
export type AntesDeTomar = (tx: Tx) => Promise<{ clienteId?: string } | void>;
/** `despues` corre en la misma transacción con el turno ya escrito: si falla, el turno no se crea. */
export type DespuesDeTomar = (tx: Tx, turno: TurnoTomado) => Promise<void>;
/**
 * `consulta`: opciones del motor (doc 31, etapa 3a: `pisar` para «sentar igual»). Con `pisar`, el evento de
 * creación guarda en `pisadas` los turnos sin empezar que el nuevo pisa. Solo la pasa `sentarEspera`.
 */
export async function tomarTurno(db: Database, actorId: string | null, organizacionId: string, pedido: Pedido & { inicio: Date; clienteId?: string | null; clienteProvisional?: string | null; notas?: string | null; sinTurnoPrevio?: boolean; vieneConOtra?: boolean; esperaId?: string | null; conversacion?: Conversacion | null; packs?: (PackDelTurno | null)[] }, ahora = new Date(), opciones: { antes?: AntesDeTomar; despues?: DespuesDeTomar; evento?: Record<string, Prisma.InputJsonValue>; consulta?: OpcionesConsulta } = {}): Promise<TurnoTomado> {
  if (actorId) {
    exigirIds(pedido.sedeId);
    const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
    if (!ids.has(pedido.sedeId)) throw new AccesoDenegado();
  } else if (pedido.canal !== "ONLINE") throw new AccesoDenegado();
  exigirIds(pedido.clienteId, pedido.esperaId);
  // Doc 69: solo el portal reserva el primer turno de un pack sin pagar; un pack ya comprado lo usa recepción.
  if (pedido.packs?.some(p => p && ("packId" in p) !== (pedido.canal === "ONLINE"))) throw new AccesoDenegado();
  // Doc 31, etapa 2: solo recepción sienta a una clienta sin ficha, con su nombre (lo usa `sentarEspera`).
  // Quien no lo pide (la reserva manual, «Atender ahora») sigue necesitando el cliente.
  const provisional = pedido.clienteProvisional?.trim().slice(0, 80) || null;
  if (provisional && pedido.canal !== "RECEPCION") throw new AccesoDenegado();
  if (pedido.canal === "RECEPCION" && !pedido.clienteId && !provisional) throw new DatosInvalidos("Elegí el cliente del turno");
  if (Number.isNaN(pedido.inicio.getTime())) throw new DatosInvalidos("Horario inválido");
  const notas = pedido.notas?.trim().slice(0, 1000) || null;

  // Primera pasada sin locks: solo para saber qué filas bloquear.
  const previa = await cargarConsulta(db, organizacionId, pedido, ahora, undefined, opciones.consulta);
  const profesionales = ordenar(previa.consulta.items.flatMap(i => i.candidatos));
  const recursos = ordenar(previa.consulta.recursos.map(r => r.id));

  return conReintento(() => db.$transaction(async tx => {
    await bloquearAgenda(tx, profesionales, recursos);
    const config = await configuracionEfectiva(tx, organizacionId, pedido.sedeId);
    const clienteId = (await opciones.antes?.(tx))?.clienteId ?? pedido.clienteId ?? null;
    if (clienteId && !await tx.cliente.count({ where: { id: clienteId, organizacionId } })) throw new AccesoDenegado();
    await expirarVencidas(tx, organizacionId, profesionales, ahora);

    // Revalidación bajo lock con exactamente las mismas reglas que la consulta pública.
    const { consulta, efectivos } = await cargarConsulta(tx, organizacionId, pedido, ahora, { profesionales: new Set(profesionales), recursos: new Set(recursos) }, opciones.consulta);
    const turno = asignarEn(consulta, pedido.inicio.getTime());
    if (!turno) throw new TurnoNoDisponible();
    const pisadas = opciones.consulta?.pisar ? await reservasPisadas(tx, turno.items, ahora) : [];

    const senaTotal = turno.items.reduce((t, i, n) => t + (pedido.packs?.[n] ? 0n : aCentavos(efectivos.get(i.servicioId)!.sena ?? "0") ?? 0n), 0n);
    // Un cliente atendido en el momento (sin turno previo) no deja seña: ya está en la sede.
    const exigeSena = senaTotal > 0n && !pedido.sinTurnoPrevio && (pedido.canal === "ONLINE" || config.recepcionExigeSena);
    const estado: Estado = exigeSena ? "PENDIENTE_PAGO" : "CONFIRMADA";
    const expiraEn = exigeSena ? new Date(ahora.getTime() + config.retencionMinutos.valor! * 60_000) : null;

    const sinTurnoPrevio = !!pedido.sinTurnoPrevio;
    // Sin turno previo la clienta ya está en el local: la atención empieza con el turno (doc 29).
    // Doc 43: en el portal, un ítem sin profesional es «cualquier profesional» (la asignó el motor).
    const cualquiera = pedido.canal === "ONLINE" ? pedido.items.map(i => !i.profesionalId) : undefined;
    const r = await escribirTurno(tx, organizacionId, { sedeId: pedido.sedeId, clienteId, clienteProvisional: clienteId ? null : provisional, canal: pedido.canal, estado, expiraEn, notas, creadoPor: actorId, sinTurnoPrevio, vieneConOtra: pedido.canal === "RECEPCION" && !!pedido.vieneConOtra, iniciadaEn: sinTurnoPrevio ? pedido.inicio : null, esperaId: pedido.esperaId ?? null, conversacion: pedido.conversacion ?? null }, turno, efectivos, undefined, cualquiera);
    await registrarEvento(tx, organizacionId, r.reservaId, "CREADA", null, estado, actorId, { canal: pedido.canal, exigeSena, ...(sinTurnoPrevio ? { sinTurnoPrevio } : {}), ...opciones.evento, ...(pisadas.length ? { pisadas } : {}) });
    await ponerPacks(tx, organizacionId, pedido, clienteId, r.reservaId, actorId);
    const tomado = pedido.packs ? { ...r, items: r.items.map((i, n) => pedido.packs![n] ? { ...i, sena: null } : i) } : r;
    await opciones.despues?.(tx, tomado);
    return tomado;
  }, { maxWait: 10_000, timeout: 20_000 }));
}

/** Sesiones de pack de un turno recién tomado, por servicio (doc 69). El turno que usa un pack no pide seña. */
export type PackDelTurno = { packClienteId: string } | { packId: string };
async function ponerPacks(tx: Tx, organizacionId: string, pedido: { sedeId: string; packs?: (PackDelTurno | null)[] }, clienteId: string | null, reservaId: string, actorId: string | null) {
  if (!pedido.packs?.some(Boolean)) return;
  if (!clienteId) throw new DatosInvalidos("Para usar un pack elegí la ficha de la clienta");
  const items = await tx.reservaItem.findMany({ where: { organizacionId, reservaId }, orderBy: { posicion: "asc" }, select: { id: true, posicion: true, servicioId: true, inicio: true } });
  for (const it of items) {
    const pack = pedido.packs[it.posicion];
    if (!pack) continue;
    const nuevo = "packId" in pack;
    const packClienteId = nuevo ? (await crearPackCliente(tx, organizacionId, { packId: pack.packId, sedeId: pedido.sedeId, clienteId, ventaId: null, actorId })).id : pack.packClienteId;
    await tx.reservaItem.update({ where: { id: it.id }, data: { sena: null } });
    await asignarSesion(tx, organizacionId, { packClienteId, clienteId, sedeId: pedido.sedeId, servicioId: it.servicioId, reservaId, reservaItemId: it.id, inicio: it.inicio, estado: "RESERVADA", porCobrar: nuevo });
  }
}

/**
 * «Sentar igual» (doc 31, etapa 3a): los turnos vigentes sin empezar que una ocupación nueva pisa, de las
 * mismas profesionales. Corre bajo los locks de esas profesionales, después de asignar. Quedan en el evento
 * para que recepción sepa a quién avisar o reubicar.
 */
async function reservasPisadas(tx: Tx, items: { profesionalId: string; ocupaDesde: number | Date; ocupaHasta: number | Date }[], ahora: Date, excepto?: string) {
  const ids = new Set<string>();
  for (const it of items) {
    const pisados = await tx.reservaItem.findMany({
      where: { profesionalId: it.profesionalId, ocupaDesde: { lt: new Date(it.ocupaHasta) }, ocupaHasta: { gt: new Date(it.ocupaDesde) }, reserva: { AND: [reservaActiva(ahora), TURNO_PISABLE, ...(excepto ? [{ id: { not: excepto } }] : [])] } },
      select: { reservaId: true },
    });
    for (const p of pisados) ids.add(p.reservaId);
  }
  return [...ids].sort();
}

/** La profesional elegida no está libre ahora: otro turno, un bloqueo o fuera de su horario. */
/** Doc 52: la profesional puede, pero no hay libre la cabina (u otro recurso) que necesita el servicio. */
export const SIN_RECURSO_AHORA = "No hay libre ahora la cabina (o el recurso) que necesita ese servicio. Esperá a que se libere o reservale un turno para más tarde.";
export const PROFESIONAL_OCUPADA ="Esa persona del staff no está libre ahora (tiene otro turno o un bloqueo, o está fuera de su horario). Elegí a otra o reservá un turno para más tarde.";

/**
 * O01 · «Atender ahora» (confirmado por Sicurella el 2026-10-14): un cliente llega sin turno, recepción
 * elige profesional y servicios, y se crea un turno de recepción que arranca en este minuto y ocupa la
 * agenda de la profesional (el portal deja de ofrecer ese horario). Es el mismo camino que la reserva
 * manual (R01): mismos locks y el mismo motor, sin grilla porque el inicio es «ahora». Queda confirmado,
 * sin seña y marcado `sinTurnoPrevio` para reportes. No manda email de confirmación.
 */
export async function atenderAhora(db: Database, actorId: string, organizacionId: string, datos: { sedeId: string; clienteId: string; items: { servicioId: string; profesionalId: string; conAnterior?: boolean }[]; notas?: string | null; esperaId?: string | null; vieneConOtra?: boolean }, ahora = new Date()) {
  if (!datos.items.length) throw new DatosInvalidos("Elegí al menos un servicio");
  if (datos.items.some(i => !i.profesionalId)) throw new DatosInvalidos("Elegí quién hace cada servicio");
  if (!datos.clienteId) throw new DatosInvalidos("Elegí o creá el cliente");
  exigirIds(datos.sedeId, datos.clienteId, datos.esperaId, ...datos.items.flatMap(i => [i.servicioId, i.profesionalId]));
  // Etapa 3 (doc 29): si la clienta venía de la lista de espera, sale de la lista en la misma transacción
  // del turno. Si otra recepcionista ya la atendió (o se fue), el turno no se crea.
  const despues: DespuesDeTomar | undefined = datos.esperaId ? async (tx, turno) => {
    const { count } = await tx.esperaRecepcion.updateMany({
      where: { id: datos.esperaId!, organizacionId, sedeId: datos.sedeId, estado: "ESPERANDO" },
      data: { estado: "ATENDIDA", reservaId: turno.reservaId, cerradaEn: ahora, cerradaPorId: actorId },
    });
    if (count !== 1) throw new DatosInvalidos("Esa clienta ya no está en la lista de espera (la atendió otra recepcionista o se fue)");
  } : undefined;
  const sede = await db.sede.findFirst({ where: { id: datos.sedeId, organizacionId }, select: { timezone: true } });
  if (!sede) throw new AccesoDenegado();
  // Al minuto: el turno empieza ahora y el motor lo valida con «ahora» como límite inferior.
  const inicio = new Date(Math.floor(ahora.getTime() / 60_000) * 60_000);
  try {
    return await tomarTurno(db, actorId, organizacionId, {
      sedeId: datos.sedeId, fecha: aLocal(inicio, sede.timezone).fecha, canal: "RECEPCION", clienteId: datos.clienteId, notas: datos.notas,
      items: datos.items.map((i, n) => ({ servicioId: i.servicioId, profesionalId: i.profesionalId, conAnterior: n > 0 && !!i.conAnterior })), inicio, sinTurnoPrevio: true,
      // Doc 31, etapa 3b: el turno apunta a la espera de la que salió (el cobro la encuentra por acá).
      esperaId: datos.esperaId || null, vieneConOtra: datos.vieneConOtra,
    }, inicio, { despues });
  } catch (e) {
    if (e instanceof TurnoNoDisponible) throw new DatosInvalidos(PROFESIONAL_OCUPADA);
    if (e instanceof ConfiguracionIncompleta) throw new DatosInvalidos(`Falta definir en la sede: ${e.faltantes.join(", ")}`);
    throw e;
  }
}


type Asignado = NonNullable<ReturnType<typeof asignarEn>>;
type Efectivos = Awaited<ReturnType<typeof cargarConsulta>>["efectivos"];
/**
 * Lo que un ítem reprogramado conserva del anterior: precio, seña, las respuestas de la clienta (doc 40) y si
 * eligió «cualquier profesional» (doc 43).
 */
type Congelado = { precio: string; sena: string | null; eligioCualquiera?: boolean; respuestas?: { presion: Presion | null; ocasion: Ocasion | null; ocasionDetalle: string | null; fotoReferenciaId: string | null } };
const congelar = (it: { precio: Prisma.Decimal; sena: Prisma.Decimal | null; eligioCualquiera: boolean; presion: Presion | null; ocasion: Ocasion | null; ocasionDetalle: string | null; fotoReferenciaId: string | null }): Congelado => ({
  precio: it.precio.toFixed(2), sena: it.sena?.toFixed(2) ?? null, eligioCualquiera: it.eligioCualquiera,
  respuestas: { presion: it.presion, ocasion: it.ocasion, ocasionDetalle: it.ocasionDetalle, fotoReferenciaId: it.fotoReferenciaId },
});
/**
 * Escribe reserva, ítems y recursos. `congelados` (por posición) conserva precio, seña y respuestas de una
 * reserva anterior. `cualquiera` (por posición): la clienta no eligió profesional en el portal (doc 43).
 */
async function escribirTurno(tx: Tx, organizacionId: string, base: { sedeId: string; clienteId: string | null; clienteProvisional?: string | null; canal: "ONLINE" | "RECEPCION"; estado: Estado; expiraEn: Date | null; notas: string | null; creadoPor: string | null; reemplazaId?: string; sinTurnoPrevio?: boolean; vieneConOtra?: boolean; iniciadaEn?: Date | null; llegoEn?: Date | null; esperaId?: string | null; conversacion?: Conversacion | null }, turno: Asignado, efectivos: Efectivos, congelados?: Map<number, Congelado>, cualquiera?: readonly boolean[]): Promise<TurnoTomado> {
  const reserva = await tx.reserva.create({ data: { organizacionId, ...base }, select: { id: true } });
  if (base.clienteId) await tx.clienteSede.upsert({ where: { clienteId_sedeId: { clienteId: base.clienteId, sedeId: base.sedeId } }, create: { organizacionId, clienteId: base.clienteId, sedeId: base.sedeId }, update: {} });
  const items = await escribirItems(tx, organizacionId, reserva.id, turno.items, efectivos, 0, congelados, cualquiera);
  return { reservaId: reserva.id, estado: base.estado, expiraEn: base.expiraEn, items };
}

/** Ítems y recursos de un turno, desde la posición `desde` (sumar un servicio escribe después de los que ya tiene). */
async function escribirItems(tx: Tx, organizacionId: string, reservaId: string, asignados: Asignado["items"], efectivos: Efectivos, desde: number, congelados?: Map<number, Congelado>, cualquiera?: readonly boolean[]) {
  const items: TurnoTomado["items"] = [];
  for (const [n, it] of asignados.entries()) {
    const posicion = desde + n;
    const e = efectivos.get(it.servicioId)!;
    const precio = congelados?.get(posicion)?.precio ?? e.precio!, sena = congelados ? congelados.get(posicion)?.sena ?? null : e.sena;
    const item = await tx.reservaItem.create({ data: {
      organizacionId, reservaId, posicion, servicioId: it.servicioId, profesionalId: it.profesionalId,
      inicio: new Date(it.inicio), fin: new Date(it.fin), ocupaDesde: new Date(it.ocupaDesde), ocupaHasta: new Date(it.ocupaHasta),
      // Snapshots: cambios posteriores de precio, duración o seña no alteran este turno.
      duracionMinutos: e.duracionMinutos, bufferAntesMinutos: e.bufferAntesMinutos, bufferDespuesMinutos: e.bufferDespuesMinutos, precio, sena,
      eligioCualquiera: congelados?.get(posicion)?.eligioCualquiera ?? cualquiera?.[n] ?? false,
      ...congelados?.get(posicion)?.respuestas,
    }, select: { id: true } });
    if (it.recursoIds.length) await tx.reservaItemRecurso.createMany({ data: it.recursoIds.map(recursoId => ({ organizacionId, itemId: item.id, recursoId, ocupaDesde: new Date(it.ocupaDesde), ocupaHasta: new Date(it.ocupaHasta) })) });
    items.push({ servicioId: it.servicioId, profesionalId: it.profesionalId, inicio: new Date(it.inicio), fin: new Date(it.fin), recursoIds: it.recursoIds, precio, sena });
  }
  return items;
}

/** Doc 63: más servicios que los que entran en una comanda no se podrían cobrar juntos. */
const TURNO_COMPLETO = `El turno ya tiene ${MAXIMO_SERVICIOS_RECEPCION} servicios, el máximo que se cobra junto: cargá lo demás en otro turno`;

/** Compatibilidad con C05: retener = tomar turno. */
export const retenerTurno = tomarTurno;

const sumarDias = (f: string, n: number) => new Date(Date.parse(`${f}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Agenda de la sede (día o semana). Muestra turnos firmes y pendientes vigentes; cancelados y
 * vencidos se ven si se pide `incluirCerrados`. Los datos del cliente se limitan a lo operativo.
 * `agregados` (doc 64): los servicios que se sumaron al cobrar esos turnos, sin horario. Al filtrar por una
 * profesional también vienen, enteros, los turnos donde solo figura por un servicio agregado al cobrar.
 */
export async function agendaSede(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; desde: string; dias: number; profesionalId?: string | null; incluirCerrados?: boolean }, ahora = new Date()) {
  exigirIds(filtro.sedeId, filtro.profesionalId);
  if (!validarFecha(filtro.desde) || ![1, 7].includes(filtro.dias)) throw new DatosInvalidos("Rango de fechas inválido");
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(filtro.sedeId)) throw new AccesoDenegado();
  const sede = await db.sede.findUniqueOrThrow({ where: { id: filtro.sedeId }, select: { timezone: true } });
  const desde = aUtc(filtro.desde, 0, sede.timezone), hasta = aUtc(sumarDias(filtro.desde, filtro.dias), 0, sede.timezone);
  const items = await db.reservaItem.findMany({
    where: {
      organizacionId, inicio: { gte: desde, lt: hasta }, reserva: { sedeId: filtro.sedeId, ...(filtro.incluirCerrados ? {} : reservaActiva(ahora)) },
      ...(filtro.profesionalId ? { OR: [{ profesionalId: filtro.profesionalId }, { reserva: { AND: [conAgregadoDe(filtro.profesionalId), { items: { none: { profesionalId: filtro.profesionalId } } }] } }] } : {}),
    },
    include: {
      reserva: { select: { id: true, estado: true, canal: true, sinTurnoPrevio: true, vieneConOtra: true, expiraEn: true, notas: true, conversacion: true, clienteProvisional: true, iniciadaEn: true, cliente: { select: { id: true, nombre: true, apellido: true, telefono: true, alergias: true, alergiasDetalle: true } } } },
      servicio: { select: { nombre: true } }, profesional: { select: { id: true, nombre: true, apellido: true } },
      recursos: { select: { recurso: { select: { nombre: true } } } },
    },
    orderBy: [{ inicio: "asc" }, { posicion: "asc" }],
  });
  const agregados = await agregadosAlCobrar(db, organizacionId, items.map(i => i.reservaId));
  return { timezone: sede.timezone, agregados, items: items.map(i => ({
    itemId: i.id, reservaId: i.reservaId, posicion: i.posicion, inicio: i.inicio, fin: i.fin,
    estado: i.reserva.estado, canal: i.reserva.canal, sinTurnoPrevio: i.reserva.sinTurnoPrevio, vieneConOtra: i.reserva.vieneConOtra, expiraEn: i.reserva.expiraEn, notas: i.reserva.notas,
    // Alergias de la ficha, preferencia de conversación del turno y respuestas de este servicio, para quien atiende.
    avisos: avisosTurno(i.reserva.cliente, i.reserva.conversacion, [i]),
    // Foto de referencia que subió la clienta (doc 40); se ve en /api/referencias/{id} con sesión.
    fotoReferenciaId: i.fotoReferenciaId,
    cliente: i.reserva.cliente, clienteProvisional: i.reserva.clienteProvisional, servicio: i.servicio.nombre, profesional: i.profesional, recursos: i.recursos.map(r => r.recurso.nombre),
    // Doc 43: la clienta eligió «cualquier profesional»; recepción la puede cambiar sin moverle el horario.
    eligioCualquiera: i.eligioCualquiera, iniciadaEn: i.reserva.iniciadaEn,
    precio: i.precio.toFixed(2), sena: i.sena?.toFixed(2) ?? null,
  })) };
}

/**
 * Tarea periódica del worker (R02): pasa a EXPIRADA las retenciones vencidas aunque nadie vuelva a
 * reservar. El motor ya las ignora; esto libera el estado y deja el evento. La transición es
 * condicional (sigue pendiente y vencida), así que varias instancias del worker o una aprobación de
 * pago concurrente (R04, transición condicional inversa) nunca aplican dos cambios sobre la misma fila.
 */
export async function expirarRetenciones(db: Database, ahora = new Date(), limite = 200) {
  const vencidas = await db.reserva.findMany({
    where: { estado: { in: ["PENDIENTE_PAGO", "PAGO_EN_REVISION"] }, expiraEn: { lte: ahora } },
    select: { id: true, organizacionId: true, estado: true }, orderBy: { expiraEn: "asc" }, take: limite,
  });
  let expiradas = 0;
  for (const v of vencidas) {
    await db.$transaction(async tx => {
      const { count } = await tx.reserva.updateMany({ where: { id: v.id, estado: v.estado, expiraEn: { lte: ahora } }, data: { estado: "EXPIRADA" } });
      if (count) { expiradas++; await registrarEvento(tx, v.organizacionId, v.id, "EXPIRADA", v.estado, "EXPIRADA", null, { origen: "worker" }); }
    });
  }
  return { revisadas: vencidas.length, expiradas };
}

// ─── Operación del turno (R03) ────────────────────────────────────────────────

const PENDIENTES: Estado[] = ["PENDIENTE_PAGO", "PAGO_EN_REVISION"];
const ETIQUETA: Record<Estado, string> = { PENDIENTE_PAGO: "pendiente de seña", PAGO_EN_REVISION: "con pago en revisión", CONFIRMADA: "confirmado", ATENDIDA: "atendido", AUSENTE: "marcado ausente", CANCELADA: "cancelado", EXPIRADA: "vencido" };

/** Carga la reserva verificando que su sede esté en el alcance del actor, y bloquea sus profesionales. */
async function reservaParaOperar(tx: Tx, actorId: string, organizacionId: string, reservaId: string) {
  exigirIds(reservaId);
  const reserva = await tx.reserva.findFirst({ where: { id: reservaId, organizacionId }, include: { items: { include: { recursos: true }, orderBy: { posicion: "asc" } } } });
  if (!reserva) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(tx, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(reserva.sedeId)) throw new AccesoDenegado();
  await bloquearAgenda(tx, ordenar(reserva.items.map(i => i.profesionalId)), []);
  // Releer el estado después del lock: otra operación pudo cambiarlo mientras esperábamos.
  const actual = await tx.reserva.findUniqueOrThrow({ where: { id: reservaId }, select: { estado: true, expiraEn: true, iniciadaEn: true } });
  return { ...reserva, estado: actual.estado as Estado, expiraEn: actual.expiraEn, iniciadaEn: actual.iniciadaEn };
}

async function transicion(tx: Tx, organizacionId: string, reservaId: string, de: Estado, a: Estado, tipo: Parameters<typeof registrarEvento>[3], actorId: string | null, detalle?: Prisma.InputJsonValue, ahora = new Date()) {
  const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado: de }, data: { estado: a, ...(a === "CANCELADA" || a === "CONFIRMADA" ? { expiraEn: null } : {}) } });
  if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la agenda");
  await registrarEvento(tx, organizacionId, reservaId, tipo, de, a, actorId, detalle, ahora);
}

/**
 * Cancela y libera el horario en el acto. Si hubo seña cobrada, queda a favor de la clienta para su próxima visita
 * (doc 68). Devolverle la plata es desde Mercado Pago: al informarlo, se retira del saldo.
 */
export async function cancelarReserva(db: Database, actorId: string, organizacionId: string, reservaId: string, motivo: string, ahora = new Date()) {
  const texto = motivo.trim().slice(0, 300);
  if (!texto) throw new DatosInvalidos("Indicá el motivo de la cancelación");
  await db.$transaction(async tx => {
    const r = await reservaParaOperar(tx, actorId, organizacionId, reservaId);
    const vigentePendiente = PENDIENTES.includes(r.estado) && r.expiraEn !== null && r.expiraEn > ahora;
    if (r.estado !== "CONFIRMADA" && !vigentePendiente) throw new DatosInvalidos(`No se puede cancelar un turno ${ETIQUETA[r.estado]}`);
    await transicion(tx, organizacionId, reservaId, r.estado, "CANCELADA", "CANCELADA", actorId, { motivo: texto }, ahora);
    await acreditarSena(tx, organizacionId, reservaId, actorId);
  });
}

/**
 * Cancelación por la propia clienta, desde «Mis turnos» (doc 33) o el enlace del email (doc 68). Sin actor del
 * backoffice: la identidad la probó la sesión o la firma del enlace, y acá solo se verifica que la reserva sea suya.
 * Mismas reglas que `cancelarReserva`, seña a favor incluida, más el plazo (`minutos` antes del primer servicio).
 */
export async function cancelarReservaDeCliente(db: Database, organizacionId: string, clienteId: string, reservaId: string, desde: { minutos: number; canal: "PORTAL" | "EMAIL" }, ahora = new Date()) {
  exigirIds(reservaId);
  await db.$transaction(async tx => {
    const reserva = await tx.reserva.findFirst({ where: { id: reservaId, organizacionId, clienteId }, include: { items: { orderBy: { posicion: "asc" }, select: { profesionalId: true, inicio: true } } } });
    if (!reserva) throw new AccesoDenegado();
    await bloquearAgenda(tx, ordenar(reserva.items.map(i => i.profesionalId)), []);
    // Releer después del lock: recepción pudo cambiarla mientras tanto.
    const actual = await tx.reserva.findUniqueOrThrow({ where: { id: reservaId }, select: { estado: true, expiraEn: true, iniciadaEn: true, llegoEn: true } });
    const estado = actual.estado as Estado;
    const vigentePendiente = PENDIENTES.includes(estado) && actual.expiraEn !== null && actual.expiraEn > ahora;
    if ((estado !== "CONFIRMADA" && !vigentePendiente) || actual.iniciadaEn || actual.llegoEn) throw new DatosInvalidos(`No se puede cancelar un turno ${actual.iniciadaEn || actual.llegoEn ? "en curso" : ETIQUETA[estado]}`);
    // Una retención sin pagar se puede soltar siempre; un turno confirmado, solo dentro del plazo.
    if (estado === "CONFIRMADA" && !cancelableConfirmado(reserva.items[0]!.inicio, desde.minutos, ahora)) throw new DatosInvalidos("Ya pasó el plazo para cancelar online. Comunicate con la sede.");
    await transicion(tx, organizacionId, reservaId, estado, "CANCELADA", "CANCELADA", null, { motivo: `Cancelado por la clienta desde ${desde.canal === "EMAIL" ? "el email" : "el portal"}`, canal: desde.canal }, ahora);
    await acreditarSena(tx, organizacionId, reservaId, null);
  });
}

/** Los servicios del turno que exigen consentimiento lo tienen vigente y aceptado por el cliente. */
async function exigirConsentimientos(tx: Tx, organizacionId: string, r: { clienteId: string | null; items: { servicioId: string }[] }) {
  const exigidos = await tx.servicioConsentimiento.findMany({ where: { servicioId: { in: r.items.map(i => i.servicioId) } }, select: { clave: true } });
  if (!exigidos.length) return;
  if (!r.clienteId) throw new DatosInvalidos("El turno no tiene cliente para verificar los consentimientos");
  const faltan: string[] = [];
  for (const clave of new Set(exigidos.map(e => e.clave))) {
    const vigente = await tx.consentimientoVersion.findFirst({ where: { organizacionId, clave }, orderBy: { version: "desc" } });
    const ultimo = await tx.clienteConsentimiento.findFirst({ where: { clienteId: r.clienteId, version: { clave } }, orderBy: { orden: "desc" } });
    if (!vigente || !ultimo || ultimo.accion !== "ACEPTA" || ultimo.versionId !== vigente.id) faltan.push(vigente?.titulo ?? clave);
  }
  if (faltan.length) throw new DatosInvalidos(`Falta el consentimiento vigente: ${faltan.join(", ")}. Registralo en la ficha del cliente.`);
}

/** Atención registrada: solo turnos confirmados, desde una hora antes del inicio y con los consentimientos exigidos vigentes. */
export async function marcarAtendida(db: Database, actorId: string, organizacionId: string, reservaId: string, ahora = new Date()) {
  await db.$transaction(async tx => {
    const r = await reservaParaOperar(tx, actorId, organizacionId, reservaId);
    if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`No se puede marcar atendido un turno ${ETIQUETA[r.estado]}`);
    if (ahora.getTime() < r.items[0]!.inicio.getTime() - 3_600_000) throw new DatosInvalidos("Todavía falta más de una hora para el turno");
    await exigirConsentimientos(tx, organizacionId, r);
    await transicion(tx, organizacionId, reservaId, "CONFIRMADA", "ATENDIDA", "ATENDIDA", actorId);
  });
}

/**
 * Tablero de recepción (doc 29): la clienta con turno llegó y empieza la atención. Desde una hora antes
 * del turno, como «Atendido». No cambia la agenda: el turno sigue ocupando su horario.
 */
export async function marcarLlegada(db: Database, actorId: string, organizacionId: string, reservaId: string, ahora = new Date()) {
  await db.$transaction(async tx => {
    const r = await reservaParaOperar(tx, actorId, organizacionId, reservaId);
    if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`No se puede marcar la llegada de un turno ${ETIQUETA[r.estado]}`);
    if (r.iniciadaEn) throw new DatosInvalidos("La clienta ya está en atención");
    if (ahora.getTime() < r.items[0]!.inicio.getTime() - 3_600_000) throw new DatosInvalidos("Todavía falta más de una hora para el turno");
    const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado: "CONFIRMADA", iniciadaEn: null }, data: { iniciadaEn: ahora } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    await auditar(tx, organizacionId, actorId, "reserva.llegada", "Reserva", reservaId);
  });
}

/**
 * Doc 31 (etapa 4): «Empezó» en Tratamientos, donde no se marca la llegada sino cuándo empieza la sesión.
 * Turno confirmado, sin empezar y de hoy en la zona de la sede.
 *
 * - Ya es la hora o pasó: marca el comienzo, como «Llegó» (`marcarLlegada`, que sigue igual para el otro
 *   universo).
 * - Falta para el turno: la clienta llegó antes y la sesión empieza ya. Se adelanta a este minuto lo que
 *   empieza primero (el primer servicio y los que van a la vez con él), con sus recursos, solo si la
 *   profesional y esos recursos están libres desde ahora hasta la hora del turno: otros turnos vigentes,
 *   atenciones en curso, ausencias y bloqueos de recurso. Así «Terminó» vale en cualquier momento y el
 *   horario que queda libre al final vuelve a ofrecerse. Lo encadenado después no se mueve.
 *
 * La preparación previa no se adelanta: la sesión empieza ahora, así que la ocupación arranca en este minuto.
 */
export async function empezarSesion(db: Database, actorId: string, organizacionId: string, reservaId: string, ahora = new Date()): Promise<void> {
  const recursosTurno = await recursosParaEmpezar(db, organizacionId, reservaId);
  await conReintento(() => db.$transaction(async tx => {
    // Mismo orden que el resto (doc 16): profesionales y después recursos.
    const r = await reservaParaOperar(tx, actorId, organizacionId, reservaId);
    await bloquearAgenda(tx, [], recursosTurno);
    if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`No se puede empezar un turno ${ETIQUETA[r.estado]}`);
    if (r.iniciadaEn) throw new DatosInvalidos("La sesión ya empezó");
    const intento = await empezarBajoLock(tx, actorId, organizacionId, r.sedeId, reservaId, ahora, false);
    if (!intento.empezo) throw new DatosInvalidos(`No se puede empezar antes de las ${intento.hora}: ${intento.motivos.join("; ")}`);
  }, { maxWait: 10_000, timeout: 20_000 }));
}

/** Lectura previa sin locks, solo para saber qué recursos bloquear (los profesionales los bloquea reservaParaOperar). */
async function recursosParaEmpezar(db: Database, organizacionId: string, reservaId: string) {
  exigirIds(reservaId);
  const previa = await db.reserva.findFirst({ where: { id: reservaId, organizacionId }, select: { items: { select: { recursos: { select: { recursoId: true } } } } } });
  if (!previa) throw new AccesoDenegado();
  return ordenar(previa.items.flatMap(i => i.recursos.map(r => r.recursoId)));
}

/**
 * Núcleo de `empezarSesion` y `registrarLlegada`, bajo los locks de las profesionales del turno y sus
 * recursos, con el turno ya verificado confirmado y sin empezar. Empieza la atención (adelantando lo que
 * empieza primero si la clienta llegó antes) o devuelve por qué no. Con `soloSiLibres` (la llegada de Manos y
 * pies, doc 31 etapa 3b) tampoco empieza si una profesional de lo que empieza primero está atendiendo a otra
 * clienta, aunque ya sea la hora: la clienta queda esperando.
 */
async function empezarBajoLock(tx: Tx, actorId: string, organizacionId: string, sedeId: string, reservaId: string, ahora: Date, soloSiLibres: boolean, detalleExtra: Record<string, Prisma.InputJsonValue> = {}): Promise<{ empezo: true } | { empezo: false; motivos: string[]; hora: string; atendiendo: boolean }> {
  const { timezone: tz } = await tx.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  // Releídos bajo lock: lo que se adelanta tiene que ser lo que hay ahora.
  const items = await tx.reservaItem.findMany({ where: { reservaId }, include: { recursos: { include: { recurso: { select: { nombre: true } } } }, profesional: { select: { nombre: true, apellido: true } } }, orderBy: { posicion: "asc" } });
  const primero = items[0]!;
  if (aLocal(primero.inicio, tz).fecha !== aLocal(ahora, tz).fecha) throw new DatosInvalidos("Solo se empieza una sesión de hoy");
  const grupo = items.filter(i => i.inicio.getTime() === primero.inicio.getTime());
  const hora = (d: Date) => aHora(aLocal(d, tz).minutos);
  const otra = { not: reservaId };
  // Atención en curso: ya empezó y no tiene «Terminó»; ocupa aunque se haya pasado del fin estimado (doc 29).
  const enCurso: Prisma.ReservaItemWhereInput = { reservaId: otra, inicio: { lte: ahora }, terminadoEn: null, reserva: { estado: "CONFIRMADA", iniciadaEn: { not: null } } };
  const atendiendo = async (profesionalId: string) => tx.reservaItem.count({ where: { ...enCurso, profesionalId } });

  const empezar = async (detalle: Record<string, Prisma.InputJsonValue>) => {
    const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado: "CONFIRMADA", iniciadaEn: null }, data: { iniciadaEn: ahora } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    await auditar(tx, organizacionId, actorId, "reserva.sesion_empezada", "Reserva", reservaId, { ...detalle, ...detalleExtra });
    return { empezo: true } as const;
  };
  if (soloSiLibres) {
    const ocupadas: string[] = [];
    for (const profesionalId of new Set(grupo.map(i => i.profesionalId))) {
      if (await atendiendo(profesionalId)) ocupadas.push(`${nombreDe(grupo.find(i => i.profesionalId === profesionalId)!.profesional)} está atendiendo a otra clienta`);
    }
    if (ocupadas.length) return { empezo: false, motivos: ocupadas, hora: hora(primero.inicio), atendiendo: true };
  }
  if (ahora >= primero.inicio) return empezar({ adelantada: false });

  const minuto = new Date(Math.floor(ahora.getTime() / 60_000) * 60_000);
  const delta = primero.inicio.getTime() - minuto.getTime();
  const cruza = { lt: primero.inicio }, desde = { gt: minuto };
  const motivos: string[] = [];
  for (const profesionalId of new Set(grupo.map(i => i.profesionalId))) {
    const nombre = nombreDe(grupo.find(i => i.profesionalId === profesionalId)!.profesional);
    const turno = await tx.reservaItem.findFirst({ where: { profesionalId, reservaId: otra, ocupaDesde: cruza, ocupaHasta: desde, reserva: reservaActiva(ahora) }, orderBy: { ocupaHasta: "desc" }, select: { ocupaHasta: true } });
    const ausencia = await tx.bloqueoAgenda.findFirst({ where: { profesionalId, inicio: cruza, fin: desde }, orderBy: { fin: "desc" }, select: { fin: true } });
    if (await atendiendo(profesionalId)) motivos.push(`${nombre} está atendiendo a otra clienta`);
    else if (turno) motivos.push(`${nombre} tiene otro turno hasta las ${hora(turno.ocupaHasta)}`);
    if (ausencia) motivos.push(`${nombre} tiene una ausencia hasta las ${hora(ausencia.fin)}`);
  }
  for (const { recursoId, recurso } of grupo.flatMap(i => i.recursos)) {
    const enUso = await tx.reservaItemRecurso.count({ where: { recursoId, item: enCurso } });
    const turno = await tx.reservaItemRecurso.findFirst({ where: { recursoId, ocupaDesde: cruza, ocupaHasta: desde, item: { reservaId: otra, reserva: reservaActiva(ahora) } }, orderBy: { ocupaHasta: "desc" }, select: { ocupaHasta: true } });
    const bloqueo = await tx.bloqueoRecurso.findFirst({ where: { recursoId, inicio: cruza, fin: desde }, orderBy: { fin: "desc" }, select: { fin: true } });
    if (enUso) motivos.push(`${recurso.nombre} está en uso con otra clienta`);
    else if (turno) motivos.push(`${recurso.nombre} está ocupada hasta las ${hora(turno.ocupaHasta)}`);
    if (bloqueo) motivos.push(`${recurso.nombre} está bloqueada hasta las ${hora(bloqueo.fin)}`);
  }
  if (motivos.length) return { empezo: false, motivos, hora: hora(primero.inicio), atendiendo: false };

  for (const it of grupo) {
    const ocupaHasta = new Date(it.ocupaHasta.getTime() - delta);
    const { count } = await tx.reservaItem.updateMany({ where: { id: it.id, inicio: it.inicio, terminadoEn: null }, data: { inicio: minuto, fin: new Date(it.fin.getTime() - delta), ocupaDesde: minuto, ocupaHasta } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    await tx.reservaItemRecurso.updateMany({ where: { itemId: it.id }, data: { ocupaDesde: minuto, ocupaHasta } });
  }
  return empezar({ adelantada: true, inicioPrevisto: primero.inicio.toISOString(), inicio: minuto.toISOString() });
}

/**
 * Doc 31, etapa 3b: «Llegó» en Manos y pies. Turno confirmado, sin empezar y de hoy.
 * - Si ninguna profesional de lo que empieza primero está atendiendo a otra clienta, la atención empieza con
 *   la misma lógica que `empezarSesion` (que adelanta el turno si llegó antes).
 * - Si alguna está atendiendo, o adelantar no es posible por otro motivo (otro turno antes, una ausencia, el
 *   sillón), la clienta queda esperando: `llegoEn` (se conserva la primera llegada si se vuelve a marcar) y
 *   el tablero la muestra en `llegaron`, con su turno y su profesional. Recepción la sienta con `sentarTurno`
 *   o vuelve a marcar «Llegó» cuando su profesional se libera.
 * `marcarLlegada` y `empezarSesion` siguen igual para quienes ya las usan.
 */
export async function registrarLlegada(db: Database, actorId: string, organizacionId: string, reservaId: string, ahora = new Date()): Promise<{ empezo: boolean }> {
  const recursosTurno = await recursosParaEmpezar(db, organizacionId, reservaId);
  return conReintento(() => db.$transaction(async tx => {
    const r = await reservaParaOperar(tx, actorId, organizacionId, reservaId);
    await bloquearAgenda(tx, [], recursosTurno);
    if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`No se puede marcar la llegada de un turno ${ETIQUETA[r.estado]}`);
    if (r.iniciadaEn) throw new DatosInvalidos("La clienta ya está en atención");
    const llegoEn = (await tx.reserva.findUniqueOrThrow({ where: { id: reservaId }, select: { llegoEn: true } })).llegoEn;
    const intento = await empezarBajoLock(tx, actorId, organizacionId, r.sedeId, reservaId, ahora, true, { llegada: true, ...(llegoEn ? { llegoEn: llegoEn.toISOString() } : {}) });
    if (intento.empezo) return { empezo: true };
    const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado: "CONFIRMADA", iniciadaEn: null }, data: { llegoEn: llegoEn ?? ahora } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    await auditar(tx, organizacionId, actorId, "reserva.llegada", "Reserva", reservaId, { esperando: true, motivos: intento.motivos });
    return { empezo: false };
  }, { maxWait: 10_000, timeout: 20_000 }));
}

const ATENCION_NO_EN_CURSO = "La atención no está en curso";
const pisarSi = (pisar: boolean | undefined, profesionales: string[]): OpcionesConsulta => (pisar ? { pisar: profesionales } : {});
const comoDatosInvalidos = (e: unknown) => {
  if (e instanceof TurnoNoDisponible) return new DatosInvalidos(PROFESIONAL_OCUPADA);
  if (e instanceof ConfiguracionIncompleta) return new DatosInvalidos(`Falta definir en la sede: ${e.faltantes.join(", ")}`);
  return e;
};

/**
 * Doc 31, etapa 3b: sentar a una clienta con turno, haya marcado la llegada o no: con su profesional cuando
 * se libera, o con otra. Turno confirmado, sin empezar y de hoy. En una transacción, como
 * `reprogramarReserva`: cancela el turno y crea uno nuevo que empieza en este minuto con las profesionales
 * indicadas (por posición; sin indicar, las mismas), con la atención empezada. Conserva cliente o nombre
 * provisional, canal, notas, precio y seña pactados (la seña cobrada sigue la cadena de reprogramación), la
 * llegada y la espera de la que salió. Con `pisar`, «sentar igual» como en `sentarEspera`: los turnos sin
 * empezar de esas profesionales no cuentan y el evento de creación guarda cuáles pisó.
 *
 * Es un cambio de horario con la clienta en el local, así que no se le manda el aviso de reprogramación.
 */
export async function sentarTurno(db: Database, actorId: string, organizacionId: string, datos: { reservaId: string; profesionales?: (string | null)[]; pisar?: boolean }, ahora = new Date()): Promise<TurnoTomado> {
  exigirIds(datos.reservaId, ...(datos.profesionales ?? []));
  const original = await db.reserva.findFirst({ where: { id: datos.reservaId, organizacionId }, include: { sede: { select: { timezone: true } }, items: { include: { recursos: true }, orderBy: { posicion: "asc" } } } });
  if (!original) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(original.sedeId)) throw new AccesoDenegado();
  const tz = original.sede.timezone;
  const inicio = new Date(Math.floor(ahora.getTime() / 60_000) * 60_000);
  const fecha = aLocal(inicio, tz).fecha;
  if (!original.items.length || aLocal(original.items[0]!.inicio, tz).fecha !== fecha) throw new DatosInvalidos("Solo se sienta un turno de hoy");
  const elegidas = original.items.map((it, i) => datos.profesionales?.[i] || it.profesionalId);
  const pedido: Pedido = { sedeId: original.sedeId, fecha, canal: "RECEPCION", items: original.items.map((it, i) => ({
    servicioId: it.servicioId, profesionalId: elegidas[i]!, conAnterior: i > 0 && it.inicio.getTime() === original.items[i - 1]!.inicio.getTime(),
  })) };
  const opciones = pisarSi(datos.pisar, elegidas);
  try {
    // El motor valida con el minuto como «ahora», como «Atender ahora»: el turno empieza en este minuto.
    const previa = await cargarConsulta(db, organizacionId, pedido, inicio, undefined, opciones);
    if (previa.consulta.items.some(i => !i.candidatos.length)) throw new DatosInvalidos("Quien elegiste no hace ese servicio en esta sede");
    const profesionales = ordenar([...previa.consulta.items.flatMap(i => i.candidatos), ...original.items.map(i => i.profesionalId)]);
    const recursos = ordenar([...previa.consulta.recursos.map(r => r.id), ...original.items.flatMap(i => i.recursos.map(r => r.recursoId))]);

    return await conReintento(() => db.$transaction(async tx => {
      await bloquearAgenda(tx, profesionales, recursos);
      const actual = await tx.reserva.findUniqueOrThrow({ where: { id: original.id }, select: { estado: true, iniciadaEn: true, llegoEn: true, esperaId: true } });
      if (actual.estado !== "CONFIRMADA") throw new DatosInvalidos(`Solo se sienta un turno confirmado; este está ${ETIQUETA[actual.estado as Estado]}`);
      if (actual.iniciadaEn) throw new DatosInvalidos("La clienta ya está en atención");
      // Se libera primero dentro de la transacción para que el turno nuevo pueda solaparse con el viejo.
      const { count } = await tx.reserva.updateMany({ where: { id: original.id, estado: "CONFIRMADA", iniciadaEn: null }, data: { estado: "CANCELADA" } });
      if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
      const { consulta, efectivos } = await cargarConsulta(tx, organizacionId, pedido, inicio, { profesionales: new Set(profesionales), recursos: new Set(recursos) }, opciones);
      const turno = asignarEn(consulta, inicio.getTime());
      if (!turno) throw new TurnoNoDisponible();
      const pisadas = datos.pisar ? await reservasPisadas(tx, turno.items, ahora, original.id) : [];
      const congelados = new Map(original.items.map((it, i) => [i, congelar(it)]));
      const nueva = await escribirTurno(tx, organizacionId, {
        sedeId: original.sedeId, clienteId: original.clienteId, clienteProvisional: original.clienteProvisional, canal: original.canal, estado: "CONFIRMADA", expiraEn: null,
        notas: original.notas, creadoPor: actorId, reemplazaId: original.id, sinTurnoPrevio: original.sinTurnoPrevio, vieneConOtra: original.vieneConOtra, iniciadaEn: inicio, llegoEn: actual.llegoEn, esperaId: actual.esperaId, conversacion: original.conversacion,
      }, turno, efectivos, congelados);
      await registrarEvento(tx, organizacionId, original.id, "REPROGRAMADA", "CONFIRMADA", "CANCELADA", actorId, { nuevaReservaId: nueva.reservaId, sentada: true });
      await registrarEvento(tx, organizacionId, nueva.reservaId, "CREADA", null, "CONFIRMADA", actorId, { reprogramadaDesde: original.id, sentada: true, ...(pisadas.length ? { pisadas } : {}) });
      return nueva;
    }, { maxWait: 10_000, timeout: 20_000 }));
  } catch (e) { throw comoDatosInvalidos(e); }
}

/**
 * Doc 31, etapa 3b: suma a una atención en curso (turno confirmado y empezado, de hoy) un servicio que
 * empieza ahora, con otra profesional: una que no tenga ya un servicio sin terminar en ese turno. Así la visita
 * es una sola comanda («+ servicio» en la tarjeta, y `sentarEspera` para lo que faltaba de la espera).
 *
 * Mismo motor y mismos locks que una toma de turno (doc 16): las profesionales del turno y la nueva, y después
 * los recursos; el motor asigna los recursos. Precio y seña de lista de la sede, copiados como en
 * `escribirTurno`. Sin ficha no se suma un servicio que exige consentimiento (misma regla que `sentarEspera`:
 * «Terminó» lo verifica contra la ficha). Con `pisar`, como «sentar igual». Queda en el historial del turno
 * (evento `SERVICIO_SUMADO`). Después, «Terminó» por profesional y el cobro lo tratan como cualquier servicio
 * del turno.
 */
export async function sumarServicio(db: Database, actorId: string, organizacionId: string, datos: { reservaId: string; servicioId: string; profesionalId: string; pisar?: boolean }, ahora = new Date()): Promise<void> {
  if (!datos.servicioId || !datos.profesionalId) throw new DatosInvalidos("Elegí el servicio y quién lo hace");
  await sumarEnAtencion(db, actorId, organizacionId, datos.reservaId, [{ servicioId: datos.servicioId, profesionalId: datos.profesionalId }], ahora, { pisar: datos.pisar });
}

/**
 * Núcleo de `sumarServicio`, para uno o varios servicios a la vez (con profesionales distintas). `antes` y
 * `despues` corren en la transacción, como en `tomarTurno`: `sentarEspera` bloquea y cierra la espera ahí.
 * Devuelve el turno completo, con lo que ya tenía.
 */
export async function sumarEnAtencion(db: Database, actorId: string, organizacionId: string, reservaId: string, nuevos: { servicioId: string; profesionalId: string }[], ahora: Date, opciones: { pisar?: boolean; antes?: (tx: Tx) => Promise<void>; despues?: DespuesDeTomar; evento?: Record<string, Prisma.InputJsonValue> } = {}): Promise<TurnoTomado> {
  exigirIds(reservaId, ...nuevos.flatMap(i => [i.servicioId, i.profesionalId]));
  if (!nuevos.length) throw new DatosInvalidos("Elegí al menos un servicio");
  if (new Set(nuevos.map(i => i.profesionalId)).size !== nuevos.length) throw new DatosInvalidos("Los servicios a la vez van con distintas personas del staff");
  const previa = await db.reserva.findFirst({ where: { id: reservaId, organizacionId }, select: { sedeId: true, sede: { select: { timezone: true } }, items: { select: { profesionalId: true } } } });
  if (!previa) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(previa.sedeId)) throw new AccesoDenegado();
  const tz = previa.sede.timezone;
  const inicio = new Date(Math.floor(ahora.getTime() / 60_000) * 60_000);
  const pedido: Pedido = { sedeId: previa.sedeId, fecha: aLocal(inicio, tz).fecha, canal: "RECEPCION", items: nuevos.map((i, n) => ({ servicioId: i.servicioId, profesionalId: i.profesionalId, conAnterior: n > 0 })) };
  const consultaOpciones = pisarSi(opciones.pisar, nuevos.map(i => i.profesionalId));
  try {
    // El motor valida con el minuto como «ahora», como «Atender ahora»: el servicio empieza en este minuto.
    const primera = await cargarConsulta(db, organizacionId, pedido, inicio, undefined, consultaOpciones);
    // Las del turno también: así «Terminó» de cualquiera de ellas no se cruza con lo que se suma.
    const profesionales = ordenar([...primera.consulta.items.flatMap(i => i.candidatos), ...previa.items.map(i => i.profesionalId)]);
    const recursos = ordenar(primera.consulta.recursos.map(r => r.id));

    return await conReintento(() => db.$transaction(async tx => {
      await bloquearAgenda(tx, profesionales, recursos);
      await opciones.antes?.(tx);
      // Releído bajo lock: otra recepcionista pudo marcar «Terminó» o sumar algo mientras tanto.
      const r = await tx.reserva.findUniqueOrThrow({ where: { id: reservaId }, select: { estado: true, iniciadaEn: true, clienteId: true, items: { orderBy: { posicion: "asc" }, select: { posicion: true, servicioId: true, profesionalId: true, inicio: true, terminadoEn: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } } } } } });
      if (r.estado !== "CONFIRMADA" || !r.iniciadaEn) throw new DatosInvalidos(`${ATENCION_NO_EN_CURSO}: solo se suma un servicio a una clienta que se está atendiendo`);
      if (aLocal(r.items[0]!.inicio, tz).fecha !== pedido.fecha) throw new DatosInvalidos("Solo se suma a una atención de hoy");
      // Doc 50: un servicio que ya está en el turno sin terminar no se suma otra vez (quedaría dos veces en la
      // comanda); para que lo haga otra persona está «Pasar».
      const repetido = r.items.find(i => !i.terminadoEn && nuevos.some(n => n.servicioId === i.servicioId));
      if (r.items.length + nuevos.length > MAXIMO_SERVICIOS_RECEPCION) throw new DatosInvalidos(TURNO_COMPLETO);
      if (repetido) throw new DatosInvalidos(`${repetido.servicio.nombre} ya está en este turno con ${nombreDe(repetido.profesional)}, sin terminar: para que lo haga otra persona, usá «Pasar» en su tarjeta`);
      if (nuevos.some(n => r.items.some(i => i.profesionalId === n.profesionalId && !i.terminadoEn))) throw new DatosInvalidos("Esa persona ya tiene un servicio sin terminar en este turno: elegí a otra");
      if (!r.clienteId && await tx.servicioConsentimiento.count({ where: { organizacionId, servicioId: { in: nuevos.map(i => i.servicioId) } } }))
        throw new DatosInvalidos("Ese servicio exige un consentimiento firmado: elegí o cargá la ficha de la clienta antes de sumarlo");
      const { consulta, efectivos } = await cargarConsulta(tx, organizacionId, pedido, inicio, { profesionales: new Set(profesionales), recursos: new Set(recursos) }, consultaOpciones);
      const turno = asignarEn(consulta, inicio.getTime());
      if (!turno) {
        // Doc 52: un tratamiento sumado desde el salón puede necesitar cabina. Si sin recursos entraría, lo que
        // falta es la cabina, no la profesional: se dice eso y no «no está libre».
        const sinRecursos = { ...consulta, items: consulta.items.map(i => ({ ...i, requisitos: [] })) };
        if (consulta.items.some(i => i.requisitos.length) && asignarEn(sinRecursos, inicio.getTime())) throw new DatosInvalidos(SIN_RECURSO_AHORA);
        throw new TurnoNoDisponible();
      }
      const pisadas = opciones.pisar ? await reservasPisadas(tx, turno.items, ahora, reservaId) : [];
      // Transición condicional: la atención sigue en curso al escribir.
      const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado: "CONFIRMADA", iniciadaEn: { not: null } }, data: { updatedAt: new Date() } });
      if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
      await escribirItems(tx, organizacionId, reservaId, turno.items, efectivos, Math.max(...r.items.map(i => i.posicion)) + 1);
      await registrarEvento(tx, organizacionId, reservaId, "SERVICIO_SUMADO", "CONFIRMADA", "CONFIRMADA", actorId, {
        servicios: turno.items.map(i => ({ servicioId: i.servicioId, profesionalId: i.profesionalId })), ...opciones.evento, ...(pisadas.length ? { pisadas } : {}),
      });
      const todos = await tx.reservaItem.findMany({ where: { reservaId }, orderBy: { posicion: "asc" }, include: { recursos: { select: { recursoId: true }, orderBy: { recursoId: "asc" } } } });
      const resultado: TurnoTomado = { reservaId, estado: "CONFIRMADA", expiraEn: null, items: todos.map(i => ({
        servicioId: i.servicioId, profesionalId: i.profesionalId, inicio: i.inicio, fin: i.fin, recursoIds: i.recursos.map(x => x.recursoId), precio: i.precio.toFixed(2), sena: i.sena?.toFixed(2) ?? null,
      })) };
      await opciones.despues?.(tx, resultado);
      return resultado;
    }, { maxWait: 10_000, timeout: 20_000 }));
  } catch (e) { throw comoDatosInvalidos(e); }
}

/**
 * Doc 49: suma un servicio a un turno reservado que todavía no empezó (la clienta llama y agrega pies, o
 * recepción arma el simultáneo después de reservar). Es la misma reserva: una sola comanda, y el pago, los
 * avisos y el historial no se tocan. `aLaVezDe` (un ítem del turno) hace que empiece junto con ese servicio;
 * sin él, va a continuación de todo lo reservado. Para una atención ya empezada está `sumarServicio`.
 *
 * - Turno confirmado y sin empezar; el servicio nuevo no puede empezar antes que ahora.
 * - Recepción combina a la vez cualquier par (como en «Atender ahora»), con otra persona del staff: las del
 *   turno ya ocupan su horario y el motor no las repite. «A la vez» no puede terminar después de que empieza
 *   el servicio siguiente del turno: correrlo sería reprogramar (y no se le avisaría a la clienta).
 * - Precio de lista de la sede; sin seña (decisión de Lucas, 2026-12-21): la que se pagó sigue siendo la del
 *   turno y no se pide un complemento.
 * - El servicio a la vez se inserta enseguida de su par (corriendo las posiciones de los que siguen), así
 *   «Reprogramar», que reconstruye los «a la vez» por posición e inicio, lo sigue moviendo junto a su par.
 *
 * Mismos locks y el mismo motor que una toma de turno (doc 16). Queda en el historial (`SERVICIO_SUMADO`, con
 * `reservado: true`); no manda email.
 */
export async function sumarAReserva(db: Database, actorId: string, organizacionId: string, datos: { reservaId: string; servicioId: string; profesionalId?: string | null; aLaVezDe?: string | null }, ahora = new Date()): Promise<TurnoTomado> {
  if (!datos.servicioId) throw new DatosInvalidos("Elegí el servicio");
  exigirIds(datos.reservaId, datos.servicioId, datos.profesionalId, datos.aLaVezDe);
  const previa = await db.reserva.findFirst({ where: { id: datos.reservaId, organizacionId }, select: { sedeId: true, sede: { select: { timezone: true } }, items: { orderBy: { posicion: "asc" }, select: { id: true, profesionalId: true, inicio: true, fin: true } } } });
  if (!previa) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(previa.sedeId)) throw new AccesoDenegado();
  const tz = previa.sede.timezone;
  const hora = (d: Date) => aHora(aLocal(d, tz).minutos);

  /** Cuándo empieza y en qué posición (índice en el orden del turno) va el servicio nuevo. */
  const ubicar = (items: { id: string; inicio: Date; fin: Date }[]) => {
    if (!items.length) throw new DatosInvalidos("El turno no tiene servicios");
    if (!datos.aLaVezDe) return { inicio: new Date(Math.max(...items.map(i => i.fin.getTime()))), indice: items.length, limite: null };
    const par = items.findIndex(i => i.id === datos.aLaVezDe);
    if (par < 0) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    const inicio = items[par]!.inicio;
    let indice = par + 1;
    while (indice < items.length && items[indice]!.inicio.getTime() === inicio.getTime()) indice++;
    // El servicio que sigue en fila empieza cuando terminó todo lo anterior: el nuevo no lo puede pisar.
    const siguiente = items.slice(indice).find(i => i.inicio > inicio);
    return { inicio, indice, limite: siguiente?.inicio ?? null };
  };
  const plan = ubicar(previa.items);
  const pedido: Pedido = { sedeId: previa.sedeId, fecha: aLocal(plan.inicio, tz).fecha, canal: "RECEPCION", items: [{ servicioId: datos.servicioId, profesionalId: datos.profesionalId || null }] };
  try {
    const primera = await cargarConsulta(db, organizacionId, pedido, ahora);
    if (!primera.consulta.items[0]!.candidatos.length) throw new DatosInvalidos(datos.profesionalId ? "Quien elegiste no hace ese servicio en esta sede" : "Nadie del staff hace ese servicio en esta sede");
    const profesionales = ordenar([...primera.consulta.items[0]!.candidatos, ...previa.items.map(i => i.profesionalId)]);
    const recursos = ordenar(primera.consulta.recursos.map(r => r.id));

    return await conReintento(() => db.$transaction(async tx => {
      await bloquearAgenda(tx, profesionales, recursos);
      // Releído bajo lock: otra recepcionista pudo moverlo, cancelarlo o sumarle algo mientras tanto.
      const r = await tx.reserva.findUniqueOrThrow({ where: { id: datos.reservaId }, select: { estado: true, iniciadaEn: true, clienteId: true, items: { orderBy: { posicion: "asc" }, select: { id: true, posicion: true, inicio: true, fin: true } } } });
      if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`Solo se suma un servicio a un turno confirmado; este está ${ETIQUETA[r.estado as Estado]}`);
      if (r.iniciadaEn) throw new DatosInvalidos("La atención ya empezó: sumalo con «+ servicio» en Recepción");
      if (r.items.length >= MAXIMO_SERVICIOS_RECEPCION) throw new DatosInvalidos(TURNO_COMPLETO);
      const { inicio, indice, limite } = ubicar(r.items);
      if (inicio.getTime() !== plan.inicio.getTime()) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
      if (inicio < ahora) throw new DatosInvalidos(`Ese servicio empezaría a las ${hora(inicio)}, que ya pasó: si la clienta está, sentala y sumalo con «+ servicio» en Recepción`);
      if (!r.clienteId && await tx.servicioConsentimiento.count({ where: { organizacionId, servicioId: datos.servicioId } }))
        throw new DatosInvalidos("Ese servicio exige un consentimiento firmado: elegí o cargá la ficha de la clienta antes de sumarlo");

      const { consulta, efectivos } = await cargarConsulta(tx, organizacionId, pedido, ahora, { profesionales: new Set(profesionales), recursos: new Set(recursos) });
      const turno = asignarEn(consulta, inicio.getTime());
      if (!turno) throw new TurnoNoDisponible();
      const nuevo = turno.items[0]!;
      if (limite && nuevo.fin > limite.getTime()) throw new DatosInvalidos(`A la vez terminaría a las ${hora(new Date(nuevo.fin))}, después de que empieza el servicio siguiente (${hora(limite)}): sumalo a continuación o reprogramá el turno`);

      // Transición condicional: el turno sigue reservado y sin empezar al escribir.
      const { count } = await tx.reserva.updateMany({ where: { id: datos.reservaId, estado: "CONFIRMADA", iniciadaEn: null }, data: { updatedAt: new Date() } });
      if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
      // Lugar para el nuevo: los que siguen corren una posición (en dos pasos, sin chocar con la clave única).
      const posicion = indice < r.items.length ? r.items[indice]!.posicion : Math.max(...r.items.map(i => i.posicion)) + 1;
      if (indice < r.items.length) {
        await tx.reservaItem.updateMany({ where: { reservaId: datos.reservaId, posicion: { gte: posicion } }, data: { posicion: { increment: 1000 } } });
        await tx.reservaItem.updateMany({ where: { reservaId: datos.reservaId, posicion: { gte: posicion + 1000 } }, data: { posicion: { decrement: 999 } } });
      }
      const precio = efectivos.get(datos.servicioId)!.precio!;
      await escribirItems(tx, organizacionId, datos.reservaId, [nuevo], efectivos, posicion, new Map([[posicion, { precio, sena: null }]]));
      await registrarEvento(tx, organizacionId, datos.reservaId, "SERVICIO_SUMADO", "CONFIRMADA", "CONFIRMADA", actorId, {
        servicios: [{ servicioId: nuevo.servicioId, profesionalId: nuevo.profesionalId }], reservado: true, inicio: new Date(nuevo.inicio).toISOString(), ...(datos.aLaVezDe ? { aLaVezDe: datos.aLaVezDe } : {}),
      });
      const todos = await tx.reservaItem.findMany({ where: { reservaId: datos.reservaId }, orderBy: { posicion: "asc" }, include: { recursos: { select: { recursoId: true }, orderBy: { recursoId: "asc" } } } });
      return { reservaId: datos.reservaId, estado: "CONFIRMADA" as const, expiraEn: null, items: todos.map(i => ({
        servicioId: i.servicioId, profesionalId: i.profesionalId, inicio: i.inicio, fin: i.fin, recursoIds: i.recursos.map(x => x.recursoId), precio: i.precio.toFixed(2), sena: i.sena?.toFixed(2) ?? null,
      })) };
    }, { maxWait: 10_000, timeout: 20_000 }));
  } catch (e) {
    if (e instanceof TurnoNoDisponible) throw new DatosInvalidos(datos.profesionalId
      ? "Esa persona del staff no está libre en ese horario (tiene otro turno o una ausencia, o está fuera de su horario), o el servicio no entra antes del cierre de la sede: elegí a otra o «cualquiera»"
      : "Nadie del staff que hace ese servicio está libre en ese horario, o el servicio no entra antes del cierre de la sede");
    throw comoDatosInvalidos(e);
  }
}

/**
 * Tablero de recepción (doc 29): «Terminó». Recepción ve a la profesional libre o recibe la comanda: el
 * turno pasa a atendido (por cobrar) y la agenda se recorta a este momento, así la profesional y sus
 * recursos quedan libres para otra clienta y el portal vuelve a ofrecer ese horario.
 *
 * - Un servicio en curso termina ahora (fin y ocupación).
 * - Un servicio encadenado que todavía no empezó se quita del turno y queda anotado en el evento: la
 *   profesional terminó antes. Si igual se hizo, recepción lo agrega en la comanda al cobrar.
 * - Un servicio ya terminado no cambia.
 *
 * A diferencia de «Atendido» en la agenda (que se puede marcar al llegar la clienta), exige que el turno
 * haya empezado: recortar antes liberaría un horario que la clienta todavía está usando.
 */
export async function terminarAtencion(db: Database, actorId: string, organizacionId: string, reservaId: string, ahora = new Date(), opciones: { profesionalId?: string | null } = {}) {
  exigirIds(opciones.profesionalId);
  await db.$transaction(async tx => {
    const r = await reservaParaOperar(tx, actorId, organizacionId, reservaId);
    if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`No se puede terminar un turno ${ETIQUETA[r.estado]}`);
    // Una clienta que llegó antes de hora y ya terminó: sin horario empezado no hay nada que recortar.
    if (ahora <= r.items[0]!.inicio) throw new DatosInvalidos("El turno todavía no empezó en la agenda: marcalo atendido desde la agenda");
    // Etapa 2 (servicios a la vez): «Terminó» de una profesional termina solo sus servicios; el turno pasa
    // a atendido cuando no queda ninguno pendiente. Sin profesional, termina todo.
    const pendientes = r.items.filter(i => !i.terminadoEn);
    const propios = opciones.profesionalId ? pendientes.filter(i => i.profesionalId === opciones.profesionalId) : pendientes;
    if (!propios.length) throw new DatosInvalidos("Esa persona no tiene servicios pendientes en este turno");
    await exigirConsentimientos(tx, organizacionId, r);
    const quitados: { servicioId: string; profesionalId: string; inicio: string }[] = [];
    // La agenda va al minuto: el recorte libera desde el comienzo de este minuto, porque sentar a la próxima
    // clienta (y «Atender ahora») empieza en el minuto en curso. Recortando al segundo, tocar «Terminó» y
    // sentar a otra enseguida chocaba por unos segundos. `terminadoEn` guarda el instante real.
    const minuto = new Date(Math.floor(ahora.getTime() / 60_000) * 60_000);
    for (const it of propios) {
      if (it.inicio >= ahora) {
        await tx.reservaItemRecurso.deleteMany({ where: { itemId: it.id } });
        await tx.reservaItem.delete({ where: { id: it.id } });
        quitados.push({ servicioId: it.servicioId, profesionalId: it.profesionalId, inicio: it.inicio.toISOString() });
      } else if (it.ocupaHasta > minuto) {
        // Nunca antes de que empezó: lo que empezó y terminó en el mismo minuto ocupa ese minuto.
        const corte = minuto > it.inicio ? minuto : new Date(it.inicio.getTime() + 60_000);
        await tx.reservaItem.update({ where: { id: it.id }, data: { fin: it.fin < corte ? it.fin : corte, ocupaHasta: corte, terminadoEn: ahora } });
        await tx.reservaItemRecurso.updateMany({ where: { itemId: it.id, ocupaHasta: { gt: corte } }, data: { ocupaHasta: corte } });
      } else await tx.reservaItem.update({ where: { id: it.id }, data: { terminadoEn: ahora } });
    }
    const detalle = { terminada: ahora.toISOString(), ...(opciones.profesionalId ? { profesionalId: opciones.profesionalId } : {}), ...(quitados.length ? { quitados } : {}) };
    if (pendientes.length > propios.length) {
      await auditar(tx, organizacionId, actorId, "reserva.termino_profesional", "Reserva", reservaId, detalle);
      return;
    }
    await tx.reserva.update({ where: { id: reservaId }, data: { iniciadaEn: r.iniciadaEn ?? r.items[0]!.inicio, terminadaEn: ahora } });
    await transicion(tx, organizacionId, reservaId, "CONFIRMADA", "ATENDIDA", "ATENDIDA", actorId, detalle);
  });
}

const nombreDe = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");
/** Servicio de una atención en curso: empezó y su profesional no marcó «Terminó» (doc 29), aunque se haya pasado del estimado. */
const EN_CURSO: Prisma.ReservaItemWhereInput = { terminadoEn: null, reserva: { estado: "CONFIRMADA", iniciadaEn: { not: null } } };

/** Lo que hizo «Pasar» con los horarios: quiénes empiezan ahora y, si no se pudo adelantar algo, por qué. */
export type AtencionPasada = {
  /** Profesionales cuyos servicios de este turno se adelantaron para empezar ahora. */
  adelantadas: string[];
  /** Por qué no se adelantó lo que le queda a alguna (el sillón ocupado, otro turno, una ausencia). */
  sinAdelantar: string[];
};

/**
 * Doc 31, etapa 3a, y doc 50: «Pasar» una atención en curso a otra profesional (la primera se tiene que ir,
 * se descompuso, o recepción reacomoda el salón). Pasan a `aProfesionalId` los servicios sin «Terminó» que
 * `deProfesionalId` tiene en ese turno; con `itemIds`, solo esos (manos y pies con la misma profesional: las
 * manos pasan a otra y los pies quedan). La que recibe tiene que:
 * - hacer esos servicios en la sede (habilitación y habilidades, el mismo criterio que el motor);
 * - no estar atendiendo a nadie (una atención pasada del estimado también cuenta, doc 29);
 * - estar libre desde ahora hasta el fin estimado de lo que recibe: jornada, ausencias y otros turnos. Con
 *   `pisar`, sus turnos reservados que todavía no empezaron no cuentan (como «sentar igual»); quedan en la
 *   auditoría como pisados.
 *
 * Horarios: un servicio que ya empezó conserva su horario (lo ya hecho por la primera queda dentro del de la
 * segunda; la comanda la corrige al cobrar). Lo que todavía no empezó se adelanta para empezar ahora, tanto lo
 * que recibe la segunda como lo que le queda a la primera (que acaba de quedar libre), corridos en bloque.
 * Adelantar exige que sus recursos estén libres desde ahora (y, para lo que le queda a la primera, que no
 * pise otro turno suyo ni una ausencia); si no, conserva su horario y el resultado dice por qué.
 *
 * Bajo los locks de las dos profesionales y de los recursos del turno (doc 16, en orden de ID), con
 * actualización condicional de cada servicio y auditoría. Los recursos no cambian: la clienta sigue en el
 * mismo sillón.
 */
export async function pasarAtencion(db: Database, actorId: string, organizacionId: string, datos: { reservaId: string; deProfesionalId: string; aProfesionalId: string; itemIds?: string[] | null; pisar?: boolean }, ahora = new Date()): Promise<AtencionPasada> {
  exigirIds(datos.reservaId, datos.deProfesionalId, datos.aProfesionalId, ...(datos.itemIds ?? []));
  if (!datos.aProfesionalId) throw new DatosInvalidos("Elegí a quién pasar la atención");
  if (datos.deProfesionalId === datos.aProfesionalId) throw new DatosInvalidos("Elegí a otra persona del staff");
  const previa = await db.reserva.findFirst({ where: { id: datos.reservaId, organizacionId }, select: { sedeId: true, sede: { select: { timezone: true } }, items: { select: { recursos: { select: { recursoId: true } } } } } });
  if (!previa) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(previa.sedeId)) throw new AccesoDenegado();
  const tz = previa.sede.timezone;
  const hora = (d: Date) => aHora(aLocal(d, tz).minutos);
  const minuto = new Date(Math.floor(ahora.getTime() / 60_000) * 60_000);
  const recursosDelTurno = ordenar(previa.items.flatMap(i => i.recursos.map(r => r.recursoId)));

  return await conReintento(() => db.$transaction(async tx => {
    await bloquearAgenda(tx, ordenar([datos.deProfesionalId, datos.aProfesionalId]), recursosDelTurno);
    // Releído bajo lock: otra recepcionista pudo pasarla, o marcar «Terminó», mientras tanto.
    const r = await tx.reserva.findUniqueOrThrow({ where: { id: datos.reservaId }, select: { estado: true, iniciadaEn: true, items: {
      where: { profesionalId: datos.deProfesionalId, terminadoEn: null }, orderBy: { posicion: "asc" },
      include: { recursos: { include: { recurso: { select: { nombre: true } } } } },
    } } });
    if (r.estado !== "CONFIRMADA" || !r.iniciadaEn) throw new DatosInvalidos("La atención no está en curso");
    if (!r.items.length) throw new DatosInvalidos("Esa persona no tiene servicios en curso en este turno");
    const elegidos = datos.itemIds?.length ? new Set(datos.itemIds) : null;
    if (elegidos && [...elegidos].some(id => !r.items.some(i => i.id === id))) throw new DatosInvalidos("Elegí servicios que esa persona tenga sin terminar en este turno; actualizá la pantalla");
    const pasan = elegidos ? r.items.filter(i => elegidos.has(i.id)) : r.items;
    const quedan = r.items.filter(i => !pasan.includes(i));
    const nueva = await tx.profesional.findFirst({ where: { id: datos.aProfesionalId, organizacionId }, select: { nombre: true, apellido: true } });
    if (!nueva) throw new AccesoDenegado();
    const nombre = nombreDe(nueva);

    // Habilitación, habilidades y jornada: el mismo cargador que el motor, limitado a la profesional bloqueada
    // (de a cuatro servicios, el límite de un pedido).
    const servicioIds = [...new Set(pasan.map(i => i.servicioId))];
    let jornada: { desde: number; hasta: number }[] = [];
    for (let n = 0; n < servicioIds.length; n += 4) {
      const pedido: Pedido = { sedeId: previa.sedeId, fecha: aLocal(ahora, tz).fecha, canal: "RECEPCION", items: servicioIds.slice(n, n + 4).map(servicioId => ({ servicioId, profesionalId: datos.aProfesionalId })) };
      const { consulta } = await cargarConsulta(tx, organizacionId, pedido, ahora, { profesionales: new Set([datos.aProfesionalId]), recursos: new Set() });
      if (consulta.items.some(i => !i.candidatos.length)) throw new DatosInvalidos(`${nombre} no hace ese servicio`);
      jornada = consulta.profesionales.get(datos.aProfesionalId)?.jornada ?? [];
    }

    if (await tx.reservaItem.count({ where: { ...EN_CURSO, profesionalId: datos.aProfesionalId } }))
      throw new DatosInvalidos(`${nombre} está atendiendo a otra clienta`);

    // Adelantos: lo que recibe la segunda y lo que le queda a la primera, cada bloque por su cuenta.
    type Item = (typeof r.items)[number];
    const adelantar = async (bloque: Item[], conAgenda: boolean): Promise<{ delta: number; motivos: string[] }> => {
      const primero = bloque.reduce((a, b) => (b.inicio < a.inicio ? b : a), bloque[0]!);
      if (primero.inicio <= minuto) return { delta: 0, motivos: [] };
      const delta = primero.inicio.getTime() - minuto.getTime();
      const ajenos = { notIn: bloque.map(i => i.id) };
      const motivos: string[] = [];
      for (const it of bloque) {
        const desde = new Date(it.ocupaDesde.getTime() - delta), hasta = new Date(it.ocupaHasta.getTime() - delta);
        for (const { recursoId, recurso } of it.recursos) {
          const enUso = await tx.reservaItemRecurso.count({ where: { recursoId, itemId: ajenos, item: { ...EN_CURSO, inicio: { lte: ahora } } } });
          const turno = await tx.reservaItemRecurso.findFirst({ where: { recursoId, itemId: ajenos, ocupaDesde: { lt: hasta }, ocupaHasta: { gt: desde }, item: { reserva: reservaActiva(ahora) } }, orderBy: { ocupaHasta: "desc" }, select: { ocupaHasta: true } });
          const bloqueo = await tx.bloqueoRecurso.findFirst({ where: { recursoId, inicio: { lt: hasta }, fin: { gt: desde } }, orderBy: { fin: "desc" }, select: { fin: true } });
          if (enUso) motivos.push(`${recurso.nombre} está en uso`);
          else if (turno) motivos.push(`${recurso.nombre} está ocupada hasta las ${hora(turno.ocupaHasta)}`);
          if (bloqueo) motivos.push(`${recurso.nombre} está bloqueada hasta las ${hora(bloqueo.fin)}`);
        }
      }
      if (conAgenda) {
        const hasta = new Date(Math.max(...bloque.map(i => i.ocupaHasta.getTime())) - delta);
        const profesionalId = bloque[0]!.profesionalId;
        const turno = await tx.reservaItem.findFirst({ where: { profesionalId, reservaId: { not: datos.reservaId }, ocupaDesde: { lt: hasta }, ocupaHasta: { gt: minuto }, reserva: reservaActiva(ahora) }, orderBy: { ocupaDesde: "asc" }, select: { inicio: true } });
        const ausencia = await tx.bloqueoAgenda.findFirst({ where: { profesionalId, inicio: { lt: hasta }, fin: { gt: minuto } }, orderBy: { inicio: "asc" }, select: { inicio: true } });
        if (turno) motivos.push(`tiene un turno a las ${hora(turno.inicio)}`);
        if (ausencia) motivos.push(`tiene una ausencia a las ${hora(ausencia.inicio)}`);
      }
      return motivos.length ? { delta: 0, motivos: [...new Set(motivos)] } : { delta, motivos };
    };
    const recibe = await adelantar(pasan, false);
    const queda = quedan.length ? await adelantar(quedan, true) : { delta: 0, motivos: [] };

    // Desde ahora hasta el fin estimado de lo que recibe; si ya se pasó del estimado, al menos este minuto.
    const desde = ahora, hasta = new Date(Math.max(ahora.getTime() + 60_000, ...pasan.map(i => i.ocupaHasta.getTime() - recibe.delta)));
    if (!jornada.some(j => j.desde <= desde.getTime() && hasta.getTime() <= j.hasta)) throw new DatosInvalidos(`${nombre} no está en su horario hasta que termine esta atención`);
    const ausencia = await tx.bloqueoAgenda.findFirst({ where: { profesionalId: datos.aProfesionalId, inicio: { lt: hasta }, fin: { gt: desde } }, orderBy: { inicio: "asc" }, select: { fin: true } });
    if (ausencia) throw new DatosInvalidos(`${nombre} tiene una ausencia hasta las ${hora(ausencia.fin)}`);
    const cruza: Prisma.ReservaItemWhereInput = { profesionalId: datos.aProfesionalId, reservaId: { not: datos.reservaId }, ocupaDesde: { lt: hasta }, ocupaHasta: { gt: desde } };
    const turno = await tx.reservaItem.findFirst({ where: { ...cruza, reserva: { AND: [reservaActiva(ahora), ...(datos.pisar ? [{ NOT: TURNO_PISABLE }] : [])] } }, orderBy: { ocupaDesde: "asc" }, select: { inicio: true } });
    if (turno) throw new DatosInvalidos(`${nombre} tiene un turno a las ${hora(turno.inicio)}`);
    const pisadas = datos.pisar ? await reservasPisadas(tx, [{ profesionalId: datos.aProfesionalId, ocupaDesde: desde, ocupaHasta: hasta }], ahora, datos.reservaId) : [];

    const mover = async (it: Item, delta: number, profesionalId: string) => {
      const correr = (d: Date) => new Date(d.getTime() - delta);
      const { count } = await tx.reservaItem.updateMany({
        where: { id: it.id, profesionalId: datos.deProfesionalId, inicio: it.inicio, terminadoEn: null },
        data: { profesionalId, ...(delta ? { inicio: correr(it.inicio), fin: correr(it.fin), ocupaDesde: correr(it.ocupaDesde), ocupaHasta: correr(it.ocupaHasta) } : {}) },
      });
      if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
      if (delta) await tx.reservaItemRecurso.updateMany({ where: { itemId: it.id }, data: { ocupaDesde: correr(it.ocupaDesde), ocupaHasta: correr(it.ocupaHasta) } });
    };
    for (const it of pasan) await mover(it, recibe.delta, datos.aProfesionalId);
    for (const it of quedan) await mover(it, queda.delta, datos.deProfesionalId);

    const adelantadas = [...(recibe.delta ? [datos.aProfesionalId] : []), ...(queda.delta ? [datos.deProfesionalId] : [])];
    const sinAdelantar = [...recibe.motivos, ...queda.motivos];
    await auditar(tx, organizacionId, actorId, "reserva.atencion_pasada", "Reserva", datos.reservaId, {
      deProfesionalId: datos.deProfesionalId, aProfesionalId: datos.aProfesionalId, servicioIds: pasan.map(i => i.servicioId),
      ...(quedan.length ? { quedan: quedan.map(i => i.servicioId) } : {}),
      ...(adelantadas.length ? { adelantadas, inicio: minuto.toISOString() } : {}),
      ...(sinAdelantar.length ? { sinAdelantar } : {}),
      ...(pisadas.length ? { pisadas } : {}),
    });
    return { adelantadas, sinAdelantar };
  }, { maxWait: 10_000, timeout: 20_000 }));
}

// ─── Cambiar profesional (doc 43) ─────────────────────────────────────────────

/** Estados en que un servicio todavía se pasa a otra profesional sin moverlo: reservado y sin empezar. */
const CAMBIABLE: readonly Estado[] = ["CONFIRMADA", "PENDIENTE_PAGO", "PAGO_EN_REVISION"];
const ITEM_PARA_CAMBIO = {
  id: true, reservaId: true, servicioId: true, profesionalId: true, inicio: true, ocupaDesde: true, ocupaHasta: true, eligioCualquiera: true,
  servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } },
  reserva: { select: { sedeId: true, estado: true, expiraEn: true, iniciadaEn: true, sede: { select: { timezone: true } }, items: { select: { id: true, profesionalId: true, ocupaDesde: true, ocupaHasta: true } } } },
} satisfies Prisma.ReservaItemSelect;
type ItemParaCambio = Prisma.ReservaItemGetPayload<{ select: typeof ITEM_PARA_CAMBIO }>;

function exigirCambiable(item: ItemParaCambio, ahora: Date) {
  const r = item.reserva;
  if (!CAMBIABLE.includes(r.estado as Estado)) throw new DatosInvalidos(`Solo se cambia la profesional de un turno reservado; este está ${ETIQUETA[r.estado as Estado]}`);
  if (r.estado !== "CONFIRMADA" && r.expiraEn && r.expiraEn <= ahora) throw new DatosInvalidos("La reserva venció sin seña: ya no ocupa la agenda");
  if (r.iniciadaEn) throw new DatosInvalidos("La atención ya empezó: usá «Pasar» en Recepción");
}

/**
 * Quién puede tomar el servicio en su mismo horario: las profesionales que lo hacen en la sede (mismo criterio
 * que el motor), con jornada que cubre el tramo y sin otro turno ni ausencia ahí. La propia reserva no cuenta
 * como ocupación, salvo sus otros servicios: una profesional no hace dos servicios a la vez del mismo turno.
 * Con `bloqueados` (dentro de la transacción) solo mira esas profesionales.
 */
async function evaluarCambio(db: Database | Tx, organizacionId: string, item: ItemParaCambio, ahora: Date, bloqueados?: { profesionales: ReadonlySet<string>; recursos: ReadonlySet<string> }) {
  const tz = item.reserva.sede.timezone;
  const pedido: Pedido = { sedeId: item.reserva.sedeId, fecha: aLocal(item.inicio, tz).fecha, canal: "RECEPCION", items: [{ servicioId: item.servicioId }] };
  const { consulta, nombres } = await cargarConsulta(db, organizacionId, pedido, ahora, bloqueados, { ignorarReservaId: item.reservaId });
  const ocupa = { desde: item.ocupaDesde.getTime(), hasta: item.ocupaHasta.getTime() };
  const hermanos = item.reserva.items.filter(i => i.id !== item.id);
  return consulta.items[0]!.candidatos.filter(id => id !== item.profesionalId).map(id => {
    const p = consulta.profesionales.get(id);
    const propios = hermanos.filter(h => h.profesionalId === id).map(h => ({ desde: h.ocupaDesde.getTime(), hasta: h.ocupaHasta.getTime() }));
    return { id, nombre: nombres.get(id) ?? "", libre: !!p && puedeOcupar({ ...p, ocupado: [...p.ocupado, ...propios] }, ocupa) };
  }).sort((a, b) => Number(b.libre) - Number(a.libre) || a.nombre.localeCompare(b.nombre, "es"));
}

async function leerParaCambio(db: Database, actorId: string, organizacionId: string, itemId: string) {
  exigirIds(itemId);
  const item = await db.reservaItem.findFirst({ where: { id: itemId, organizacionId }, select: ITEM_PARA_CAMBIO });
  if (!item) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(item.reserva.sedeId)) throw new AccesoDenegado();
  return item;
}

/**
 * Para el selector de «Cambiar profesional»: quién hace hoy el servicio, si la clienta eligió «cualquiera»,
 * y las demás profesionales que lo hacen, primero las libres en ese horario. Es orientativo:
 * `cambiarProfesional` revalida con locks.
 */
export async function opcionesCambioProfesional(db: Database, actorId: string, organizacionId: string, itemId: string, ahora = new Date()) {
  const item = await leerParaCambio(db, actorId, organizacionId, itemId);
  exigirCambiable(item, ahora);
  return {
    itemId: item.id, servicio: item.servicio.nombre, inicio: item.inicio, eligioCualquiera: item.eligioCualquiera,
    actual: { id: item.profesionalId, nombre: nombreDe(item.profesional) },
    opciones: await evaluarCambio(db, organizacionId, item, ahora),
  };
}

/**
 * Doc 43: pasa un servicio reservado (todavía sin empezar) a otra profesional, en el mismo horario. Es para
 * los turnos de «cualquier profesional», pero sirve para cualquiera. No mueve el turno (eso es «Reprogramar»),
 * no cambia cabina, precio ni seña y no le avisa a la clienta. La reserva sigue siendo la misma (no se crea
 * una nueva como al reprogramar), así el pago y el aviso de reservas web no se tocan.
 *
 * Bajo los locks de las dos profesionales (doc 16, en orden de ID): se relee el servicio, se revalida que la
 * nueva esté libre y se actualiza de forma condicional (si otra persona lo cambió antes, falla). Queda en el
 * historial del turno (evento `PROFESIONAL_CAMBIADA`). Una atención ya empezada se pasa con `pasarAtencion`.
 */
export async function cambiarProfesional(db: Database, actorId: string, organizacionId: string, datos: { itemId: string; profesionalId: string }, ahora = new Date()): Promise<void> {
  exigirIds(datos.itemId, datos.profesionalId);
  if (!datos.profesionalId) throw new DatosInvalidos("Elegí a quién pasar el servicio");
  const previo = await leerParaCambio(db, actorId, organizacionId, datos.itemId);
  if (previo.profesionalId === datos.profesionalId) throw new DatosInvalidos("Ese servicio ya lo hace esa persona");

  await conReintento(() => db.$transaction(async tx => {
    await bloquearAgenda(tx, ordenar([previo.profesionalId, datos.profesionalId]), []);
    // Releído bajo lock: otra recepcionista pudo cambiarlo, moverlo o cancelarlo mientras tanto.
    const item = await tx.reservaItem.findUnique({ where: { id: datos.itemId }, select: ITEM_PARA_CAMBIO });
    if (!item || item.profesionalId !== previo.profesionalId || item.inicio.getTime() !== previo.inicio.getTime()) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    exigirCambiable(item, ahora);
    const nueva = await tx.profesional.findFirst({ where: { id: datos.profesionalId, organizacionId }, select: { nombre: true, apellido: true } });
    if (!nueva) throw new AccesoDenegado();
    const [opcion] = await evaluarCambio(tx, organizacionId, item, ahora, { profesionales: new Set([datos.profesionalId]), recursos: new Set() });
    if (!opcion) throw new DatosInvalidos(`${nombreDe(nueva)} no hace ${item.servicio.nombre} en esta sede`);
    if (!opcion.libre) throw new DatosInvalidos(`${nombreDe(nueva)} no está libre en ese horario (tiene otro turno o una ausencia, o está fuera de su horario)`);

    const { count } = await tx.reservaItem.updateMany({ where: { id: item.id, profesionalId: item.profesionalId }, data: { profesionalId: datos.profesionalId } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    const estado = item.reserva.estado as Estado;
    await registrarEvento(tx, organizacionId, item.reservaId, "PROFESIONAL_CAMBIADA", estado, estado, actorId, {
      itemId: item.id, servicioId: item.servicioId, deProfesionalId: item.profesionalId, aProfesionalId: datos.profesionalId, ...(item.eligioCualquiera ? { eligioCualquiera: true } : {}),
    });
  }, { maxWait: 10_000, timeout: 20_000 }));
}

// ─── Cambiar servicio (doc 49) ────────────────────────────────────────────────

/**
 * Doc 49: cambia el servicio de un turno reservado y sin empezar, en el mismo horario (la clienta se equivocó
 * al reservar y lo pide por WhatsApp). Es la misma reserva y el mismo ítem: el link de la clienta, el pago y
 * el aviso de Reservas web no cambian, y no se le avisa.
 *
 * - Precio: el de lista del servicio nuevo. Seña: la que tenía el ítem (lo pagado no cambia; decisión de
 *   Lucas, 2026-12-21, igual que al sumar). Se conservan las respuestas de la clienta que el servicio nuevo
 *   también pregunta (doc 40); la foto de referencia queda (la limpieza periódica la borra igual).
 * - Quién: la elegida o, sin elegir, la misma si hace el servicio nuevo y está libre; si no, cualquiera libre.
 * - Horario: empieza igual. Si dura más, no puede terminar después de que empieza el servicio siguiente del
 *   turno (eso sería reprogramar). Si dura menos, lo que sigue no se adelanta.
 * - Un turno cuya hora ya pasó pero todavía no empezó (la clienta viene demorada) se puede cambiar igual.
 *
 * El motor consulta sin la ocupación de la propia reserva y le vuelve a sumar la de los otros servicios del
 * turno (profesionales y recursos), como `evaluarCambio`: así el ítem se reemplaza en su lugar, sin liberarlo
 * antes (la base no admite intervalos vacíos). Mismos locks que tomar un turno (doc 16). Queda en el historial
 * (`SERVICIO_CAMBIADO`); no manda email.
 */
export async function cambiarServicio(db: Database, actorId: string, organizacionId: string, datos: { itemId: string; servicioId: string; profesionalId?: string | null }, ahora = new Date()): Promise<void> {
  if (!datos.servicioId) throw new DatosInvalidos("Elegí el servicio nuevo");
  exigirIds(datos.itemId, datos.servicioId, datos.profesionalId);
  const select = {
    id: true, reservaId: true, servicioId: true, profesionalId: true, inicio: true, fin: true, sena: true, precio: true, presion: true, ocasion: true, ocasionDetalle: true,
    recursos: { select: { recursoId: true } },
    reserva: { select: { sedeId: true, estado: true, iniciadaEn: true, clienteId: true, sede: { select: { timezone: true } }, items: { select: { id: true, profesionalId: true, inicio: true, ocupaDesde: true, ocupaHasta: true, recursos: { select: { recursoId: true, ocupaDesde: true, ocupaHasta: true } } } } } },
  } satisfies Prisma.ReservaItemSelect;
  const previo = await db.reservaItem.findFirst({ where: { id: datos.itemId, organizacionId }, select });
  if (!previo) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(previo.reserva.sedeId)) throw new AccesoDenegado();
  if (previo.servicioId === datos.servicioId && (!datos.profesionalId || datos.profesionalId === previo.profesionalId)) throw new DatosInvalidos("Ese turno ya es de ese servicio");
  const tz = previo.reserva.sede.timezone;
  const hora = (d: Date | number) => aHora(aLocal(new Date(d), tz).minutos);
  // Un turno demorado (su hora pasó y no empezó) se cambia igual: el motor no rechaza el inicio por pasado.
  const motor = new Date(Math.min(ahora.getTime(), previo.inicio.getTime()));
  const pedidoCon = (profesionalId: string | null): Pedido => ({ sedeId: previo.reserva.sedeId, fecha: aLocal(previo.inicio, tz).fecha, canal: "RECEPCION", items: [{ servicioId: datos.servicioId, profesionalId }] });
  const sinReserva = { ignorarReservaId: previo.reservaId };

  try {
    const primera = await cargarConsulta(db, organizacionId, pedidoCon(datos.profesionalId || null), motor, undefined, sinReserva);
    if (!primera.consulta.items[0]!.candidatos.length) throw new DatosInvalidos(datos.profesionalId ? "Quien elegiste no hace ese servicio en esta sede" : "Nadie del staff hace ese servicio en esta sede");
    const profesionales = ordenar([...primera.consulta.items[0]!.candidatos, ...previo.reserva.items.map(i => i.profesionalId)]);
    const recursos = ordenar([...primera.consulta.recursos.map(r => r.id), ...previo.reserva.items.flatMap(i => i.recursos.map(r => r.recursoId))]);

    await conReintento(() => db.$transaction(async tx => {
      await bloquearAgenda(tx, profesionales, recursos);
      // Releído bajo lock: otra recepcionista pudo moverlo, cambiarlo o cancelarlo mientras tanto.
      const item = await tx.reservaItem.findUnique({ where: { id: datos.itemId }, select });
      if (!item || item.servicioId !== previo.servicioId || item.profesionalId !== previo.profesionalId || item.inicio.getTime() !== previo.inicio.getTime()) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
      const r = item.reserva;
      if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`Solo se cambia el servicio de un turno confirmado; este está ${ETIQUETA[r.estado as Estado]}`);
      if (r.iniciadaEn) throw new DatosInvalidos("La atención ya empezó: el cambio se hace en la comanda al cobrar");
      if (!r.clienteId && await tx.servicioConsentimiento.count({ where: { organizacionId, servicioId: datos.servicioId } }))
        throw new DatosInvalidos("Ese servicio exige un consentimiento firmado: elegí o cargá la ficha de la clienta antes de cambiarlo");

      // Lo que ocupan los otros servicios del turno vuelve a contar (la consulta ignora toda la reserva).
      const hermanos = r.items.filter(i => i.id !== item.id);
      const conHermanos = (c: Awaited<ReturnType<typeof cargarConsulta>>["consulta"]) => ({
        ...c,
        profesionales: new Map([...c.profesionales].map(([id, p]) => [id, { ...p, ocupado: [...p.ocupado, ...hermanos.filter(h => h.profesionalId === id).map(h => ({ desde: h.ocupaDesde.getTime(), hasta: h.ocupaHasta.getTime() }))] }])),
        recursos: c.recursos.map(x => ({ ...x, ocupado: [...x.ocupado, ...hermanos.flatMap(h => h.recursos.filter(y => y.recursoId === x.id).map(y => ({ desde: y.ocupaDesde.getTime(), hasta: y.ocupaHasta.getTime() })))] })),
      });
      const bloqueados = { profesionales: new Set(profesionales), recursos: new Set(recursos) };
      const intentar = async (profesionalId: string | null) => {
        const { consulta, efectivos } = await cargarConsulta(tx, organizacionId, pedidoCon(profesionalId), motor, bloqueados, sinReserva);
        return { turno: asignarEn(conHermanos(consulta), item.inicio.getTime()), efectivos };
      };
      // Sin elegir: primero la misma persona, si hace el servicio nuevo y está libre.
      let intento = await intentar(datos.profesionalId || item.profesionalId);
      if (!intento.turno && !datos.profesionalId) intento = await intentar(null);
      const nuevo = intento.turno?.items[0];
      if (!nuevo) throw new TurnoNoDisponible();
      const limite = Math.min(...hermanos.filter(h => h.inicio > item.inicio).map(h => h.inicio.getTime()));
      if (nuevo.fin > limite) throw new DatosInvalidos(`Terminaría a las ${hora(nuevo.fin)}, después de que empieza el servicio siguiente (${hora(limite)}): reprogramá el turno`);

      const e = intento.efectivos.get(datos.servicioId)!;
      const preguntas = e.servicio.preguntas;
      const presion = preguntas.includes("PRESION") ? item.presion : null, ocasion = preguntas.includes("OCASION") ? item.ocasion : null;
      const { count } = await tx.reservaItem.updateMany({ where: { id: item.id, servicioId: item.servicioId, profesionalId: item.profesionalId }, data: {
        servicioId: datos.servicioId, profesionalId: nuevo.profesionalId, fin: new Date(nuevo.fin), ocupaDesde: new Date(nuevo.ocupaDesde), ocupaHasta: new Date(nuevo.ocupaHasta),
        duracionMinutos: e.duracionMinutos, bufferAntesMinutos: e.bufferAntesMinutos, bufferDespuesMinutos: e.bufferDespuesMinutos, precio: e.precio!,
        presion, ocasion, ocasionDetalle: ocasion ? item.ocasionDetalle : null,
      } });
      if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
      await tx.reservaItemRecurso.deleteMany({ where: { itemId: item.id } });
      if (nuevo.recursoIds.length) await tx.reservaItemRecurso.createMany({ data: nuevo.recursoIds.map(recursoId => ({ organizacionId, itemId: item.id, recursoId, ocupaDesde: new Date(nuevo.ocupaDesde), ocupaHasta: new Date(nuevo.ocupaHasta) })) });
      await registrarEvento(tx, organizacionId, item.reservaId, "SERVICIO_CAMBIADO", "CONFIRMADA", "CONFIRMADA", actorId, {
        itemId: item.id, deServicioId: item.servicioId, aServicioId: datos.servicioId, deProfesionalId: item.profesionalId, aProfesionalId: nuevo.profesionalId,
        precioAnterior: item.precio.toFixed(2), precio: e.precio!,
      });
    }, { maxWait: 10_000, timeout: 20_000 }));
  } catch (e) {
    if (e instanceof TurnoNoDisponible) throw new DatosInvalidos(datos.profesionalId
      ? "Esa persona del staff no está libre para ese servicio en ese horario (otro turno, una ausencia o fuera de su horario), o no entra antes del cierre: elegí a otra o «cualquiera»"
      : "Nadie del staff que hace ese servicio está libre en ese horario, o no entra antes del cierre de la sede: reprogramá el turno");
    throw comoDatosInvalidos(e);
  }
}

// ─── Quitar servicio (doc 54) ─────────────────────────────────────────────────

/**
 * Doc 54: saca un servicio de un turno reservado y sin empezar que tiene más de uno (la clienta avisa que al
 * final no se hace los pies). Para el único servicio del turno, se cancela el turno.
 *
 * - Lo demás no se mueve: si se quita el primero, el turno empieza más tarde (adelantarlo es reprogramar).
 * - Seña: lo pagado no cambia. La del servicio quitado pasa al primero de los que quedan, así «seña pagada»
 *   y «resta» siguen bien en Reservas web y en el portal. Al cobrar se aplica el pago de Mercado Pago, que
 *   tampoco cambia.
 * - El ítem se borra con sus recursos (libera ese horario en el acto); el historial (`SERVICIO_QUITADO`)
 *   guarda qué era, con quién, a qué hora, el precio, la seña y el motivo. No le avisa a la clienta.
 */
export async function quitarServicio(db: Database, actorId: string, organizacionId: string, datos: { itemId: string; motivo: string }) {
  exigirIds(datos.itemId);
  const motivo = datos.motivo.trim().slice(0, 300);
  if (!motivo) throw new DatosInvalidos("Indicá por qué se quita el servicio");
  const previo = await db.reservaItem.findFirst({ where: { id: datos.itemId, organizacionId }, select: { reservaId: true } });
  if (!previo) {
    // Otra recepcionista lo quitó recién (dos pantallas abiertas): que no parezca un problema de permisos.
    if (await db.reservaEvento.count({ where: { organizacionId, tipo: "SERVICIO_QUITADO", detalle: { path: ["itemId"], equals: datos.itemId } } }))
      throw new DatosInvalidos("Ese servicio ya se quitó del turno; actualizá la pantalla");
    throw new AccesoDenegado();
  }

  await conReintento(() => db.$transaction(async tx => {
    const r = await reservaParaOperar(tx, actorId, organizacionId, previo.reservaId);
    // Releído bajo lock: otra recepcionista pudo quitarlo, cambiarlo o cancelar el turno mientras tanto.
    const item = r.items.find(i => i.id === datos.itemId);
    if (!item) throw new DatosInvalidos("Ese servicio ya no está en el turno; actualizá la pantalla");
    if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`Solo se quita un servicio de un turno confirmado; este está ${ETIQUETA[r.estado]}`);
    if (r.iniciadaEn) throw new DatosInvalidos("La atención ya empezó: lo que no se hizo se saca de la comanda al cobrar");
    if (r.items.length < 2) throw new DatosInvalidos("Es el único servicio del turno: cancelá el turno");
    if (await tx.ventaItem.count({ where: { organizacionId, reservaItemId: item.id } })) throw new DatosInvalidos("Ese servicio ya está en una venta");

    const queda = r.items.find(i => i.id !== item.id)!;
    const sena = item.sena && item.sena.gt(0) ? item.sena : null;
    if (sena) await tx.reservaItem.update({ where: { id: queda.id }, data: { sena: (queda.sena ?? new Prisma.Decimal(0)).add(sena) } });
    await tx.reservaItemRecurso.deleteMany({ where: { itemId: item.id } });
    const { count } = await tx.reservaItem.deleteMany({ where: { id: item.id, reservaId: r.id } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    // Sin huecos en `posicion`: `reprogramarReserva` congela precio y seña por posición y reescribe desde 0.
    // En dos pasos (+1000 y −1001) para no chocar con la clave única (reservaId, posicion), como `sumarAReserva`.
    await tx.reservaItem.updateMany({ where: { reservaId: r.id, posicion: { gt: item.posicion } }, data: { posicion: { increment: 1000 } } });
    await tx.reservaItem.updateMany({ where: { reservaId: r.id, posicion: { gt: item.posicion + 1000 } }, data: { posicion: { decrement: 1001 } } });
    await registrarEvento(tx, organizacionId, r.id, "SERVICIO_QUITADO", "CONFIRMADA", "CONFIRMADA", actorId, {
      itemId: item.id, servicioId: item.servicioId, profesionalId: item.profesionalId, inicio: item.inicio.toISOString(), fin: item.fin.toISOString(),
      precio: item.precio.toFixed(2), motivo, ...(sena ? { sena: sena.toFixed(2), senaPasaA: queda.id } : {}),
    });
  }, { maxWait: 10_000, timeout: 20_000 }));
}

export async function marcarAusente(db: Database, actorId: string, organizacionId: string, reservaId: string, ahora = new Date()) {
  await db.$transaction(async tx => {
    const r = await reservaParaOperar(tx, actorId, organizacionId, reservaId);
    if (r.estado !== "CONFIRMADA") throw new DatosInvalidos(`No se puede marcar ausente un turno ${ETIQUETA[r.estado]}`);
    if (ahora < r.items[0]!.inicio) throw new DatosInvalidos("El turno todavía no empezó");
    await transicion(tx, organizacionId, reservaId, "CONFIRMADA", "AUSENTE", "AUSENTE", actorId);
  });
}

/**
 * Reprograma un turno confirmado de forma atómica: libera el original y toma el nuevo horario en la
 * misma transacción, con los locks de ambos. Si el nuevo no entra, no cambia nada. Mantiene servicios,
 * cliente, canal y el precio/seña pactados (política congelada); la nueva reserva enlaza a la original.
 *
 * Doc 31 (etapa 4): `recursos` trae, por ítem, las unidades que eligió recepción (null o vacío: cualquiera
 * libre). Con el mismo horario y las mismas profesionales sirve para cambiar solo la cabina. Una sesión
 * ya empezada no se mueve: la reserva nueva perdería el comienzo y la atención en curso.
 */
export async function reprogramarReserva(db: Database, actorId: string, organizacionId: string, reservaId: string, destino: { fecha: string; inicio: Date; profesionales?: (string | null)[]; recursos?: (string[] | null)[] }, ahora = new Date()) {
  exigirIds(reservaId, ...(destino.profesionales ?? []), ...(destino.recursos ?? []).flatMap(r => r ?? []));
  const original = await db.reserva.findFirst({ where: { id: reservaId, organizacionId }, include: { items: { include: { recursos: true }, orderBy: { posicion: "asc" } } } });
  if (!original) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(original.sedeId)) throw new AccesoDenegado();
  if (Number.isNaN(destino.inicio.getTime())) throw new DatosInvalidos("Horario inválido");
  // El personal reprograma con reglas de recepción (sin anticipación ni horizonte online).
  const pedido: Pedido = { sedeId: original.sedeId, fecha: destino.fecha, canal: "RECEPCION", items: original.items.map((it, i) => ({
    servicioId: it.servicioId, profesionalId: destino.profesionales?.[i] ?? null, conAnterior: i > 0 && it.inicio.getTime() === original.items[i - 1]!.inicio.getTime(),
    ...(destino.recursos?.[i]?.length ? { recursoIds: destino.recursos[i]! } : {}),
  })) };
  const previa = await cargarConsulta(db, organizacionId, pedido, ahora);
  const profesionales = ordenar([...previa.consulta.items.flatMap(i => i.candidatos), ...original.items.map(i => i.profesionalId)]);
  const recursos = ordenar([...previa.consulta.recursos.map(r => r.id), ...original.items.flatMap(i => i.recursos.map(r => r.recursoId))]);

  return conReintento(() => db.$transaction(async tx => {
    await bloquearAgenda(tx, profesionales, recursos);
    const actual = await tx.reserva.findUniqueOrThrow({ where: { id: reservaId }, select: { estado: true, iniciadaEn: true } });
    if (actual.estado !== "CONFIRMADA") throw new DatosInvalidos(`Solo se reprograman turnos confirmados; este está ${ETIQUETA[actual.estado as Estado]}`);
    if (actual.iniciadaEn) throw new DatosInvalidos("La sesión ya empezó: no se puede mover el turno");
    // Se libera primero dentro de la transacción para que el nuevo horario pueda solaparse con el viejo.
    const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado: "CONFIRMADA", iniciadaEn: null }, data: { estado: "CANCELADA" } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la agenda");
    const { consulta, efectivos } = await cargarConsulta(tx, organizacionId, pedido, ahora, { profesionales: new Set(profesionales), recursos: new Set(recursos) });
    const turno = asignarEn(consulta, destino.inicio.getTime());
    if (!turno) throw new TurnoNoDisponible();
    const congelados = new Map(original.items.map(i => [i.posicion, congelar(i)]));
    const nueva = await escribirTurno(tx, organizacionId, { sedeId: original.sedeId, clienteId: original.clienteId, clienteProvisional: original.clienteProvisional, canal: original.canal, estado: "CONFIRMADA", expiraEn: null, notas: original.notas, creadoPor: actorId, reemplazaId: original.id, sinTurnoPrevio: original.sinTurnoPrevio, vieneConOtra: original.vieneConOtra, llegoEn: original.llegoEn, esperaId: original.esperaId, conversacion: original.conversacion }, turno, efectivos, congelados);
    await registrarEvento(tx, organizacionId, original.id, "REPROGRAMADA", "CONFIRMADA", "CANCELADA", actorId, { nuevaReservaId: nueva.reservaId });
    await registrarEvento(tx, organizacionId, nueva.reservaId, "CREADA", null, "CONFIRMADA", actorId, { reprogramadaDesde: original.id });
    return nueva;
  }, { maxWait: 10_000, timeout: 20_000 }));
}

/** Historial de una reserva y su cadena de reprogramación, para la ficha del turno. */
export async function historialReserva(db: Database, actorId: string, organizacionId: string, reservaId: string) {
  exigirIds(reservaId);
  const r = await db.reserva.findFirst({ where: { id: reservaId, organizacionId }, select: { sedeId: true, reemplazaId: true, reemplazadaPor: { select: { id: true } }, eventos: { orderBy: { orden: "asc" } } } });
  if (!r) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(r.sedeId)) throw new AccesoDenegado();
  return { reemplazaId: r.reemplazaId, reemplazadaPorId: r.reemplazadaPor?.id ?? null, eventos: r.eventos };
}

/** Datos para reprogramar desde la UI: servicios, profesionales y cliente del turno. */
export async function resumenReserva(db: Database, actorId: string, organizacionId: string, reservaId: string) {
  exigirIds(reservaId);
  const r = await db.reserva.findFirst({ where: { id: reservaId, organizacionId }, include: { items: { orderBy: { posicion: "asc" }, include: { servicio: { select: { nombre: true } } } }, cliente: { select: { nombre: true, apellido: true } } } });
  if (!r) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(r.sedeId)) throw new AccesoDenegado();
  return { id: r.id, sedeId: r.sedeId, estado: r.estado as Estado, clienteId: r.clienteId, cliente: r.cliente, clienteProvisional: r.clienteProvisional, items: r.items.map(i => ({ itemId: i.id, servicioId: i.servicioId, servicio: i.servicio.nombre, profesionalId: i.profesionalId, inicio: i.inicio, fin: i.fin })), iniciadaEn: r.iniciadaEn };
}

/**
 * Doc 63: marca o desmarca «Viene con otra persona». Es un aviso para recepción: no cambia el horario, los
 * servicios ni a la clienta, y vale en cualquier turno que no esté cancelado o vencido. Queda en la auditoría.
 */
export async function marcarVieneConOtra(db: Database, actorId: string, organizacionId: string, reservaId: string, vieneConOtra: boolean): Promise<void> {
  exigirIds(reservaId);
  const r = await db.reserva.findFirst({ where: { id: reservaId, organizacionId }, select: { sedeId: true } });
  if (!r) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(r.sedeId)) throw new AccesoDenegado();
  await db.$transaction(async tx => {
    const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado: { notIn: ["CANCELADA", "EXPIRADA"] } }, data: { vieneConOtra } });
    if (count !== 1) throw new DatosInvalidos("El turno está cancelado o vencido");
    await auditar(tx, organizacionId, actorId, "reserva.viene_con_otra", "Reserva", reservaId, { vieneConOtra });
  });
}

/**
 * Universos, etapa 2 (doc 31): le pone la ficha a un turno que no la tiene, por ejemplo el de una clienta
 * sentada desde la espera con solo el nombre. Vale en cualquier estado menos cancelado o vencido (también
 * después de atendido, para cobrar con ficha). Borra el nombre provisional, vincula el cliente a la sede
 * como la toma de turnos de recepción y queda en la auditoría (el hecho, no el nombre). Si el turno ya tiene cliente, se rechaza:
 * cambiar de cliente un turno no es esto.
 */
export async function asignarClienteReserva(db: Database, actorId: string, organizacionId: string, reservaId: string, clienteId: string, ahora = new Date()): Promise<void> {
  exigirIds(reservaId, clienteId);
  if (!clienteId) throw new DatosInvalidos("Elegí o creá el cliente");
  const r = await db.reserva.findFirst({ where: { id: reservaId, organizacionId }, select: { sedeId: true } });
  if (!r) throw new AccesoDenegado();
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(r.sedeId)) throw new AccesoDenegado();
  if (!await db.cliente.count({ where: { id: clienteId, organizacionId } })) throw new AccesoDenegado();
  await db.$transaction(async tx => {
    const actual = await tx.reserva.findUniqueOrThrow({ where: { id: reservaId }, select: { estado: true, expiraEn: true, clienteId: true, clienteProvisional: true } });
    const estado = actual.estado as Estado;
    const vencida = estado === "EXPIRADA" || (PENDIENTES.includes(estado) && actual.expiraEn !== null && actual.expiraEn <= ahora);
    if (estado === "CANCELADA" || vencida) throw new DatosInvalidos(`No se puede asignar el cliente a un turno ${ETIQUETA[vencida ? "EXPIRADA" : estado]}`);
    if (actual.clienteId) throw new DatosInvalidos("El turno ya tiene cliente");
    // Condicional: si otra recepcionista le asignó un cliente o lo canceló mientras tanto, no se pisa.
    const { count } = await tx.reserva.updateMany({ where: { id: reservaId, estado, clienteId: null }, data: { clienteId, clienteProvisional: null } });
    if (count !== 1) throw new DatosInvalidos("El turno cambió mientras tanto; actualizá la pantalla");
    await tx.clienteSede.upsert({ where: { clienteId_sedeId: { clienteId, sedeId: r.sedeId } }, create: { organizacionId, clienteId, sedeId: r.sedeId }, update: {} });
    await auditar(tx, organizacionId, actorId, "reserva.cliente_asignado", "Reserva", reservaId, { clienteId, sinFicha: !!actual.clienteProvisional });
  });
}

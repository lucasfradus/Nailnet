// Pedidos de adelanto (doc 55; D33, definido con el usuario el 2026-12-22):
// - el staff lo pide desde su usuario; por quien no tiene acceso al sistema (limpieza, por ejemplo) lo carga la
//   administración (liquidacion:cargar en la sede);
// - el dueño (liquidacion:aprobar: el franquiciado en sus sedes, el master en todas) lo aprueba o lo rechaza con motivo;
// - la administración lo paga: recién ahí nace el Adelanto, con su gasto (adelantos.ts), que el staff confirma;
// - uno solo abierto por persona y sede. Quien lo pidió lo puede cancelar mientras no se haya pagado.
import { AccesoDenegado } from "@nailnet/domain";
import { importe } from "@nailnet/domain/catalogo";
import { validarMotivoRechazoLiquidacion, validarPedidoAdelanto } from "@nailnet/domain/comisiones";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds, sedesConPermiso } from "./access.ts";
import { registrarAdelantoEn } from "./adelantos.ts";
import { centavos } from "./caja.ts";
import { nombreCompleto, profesionalPropia, puedeEnSede, saldoEnSede } from "./liquidaciones.ts";
import { conReintento } from "./reservas.ts";

type Tx = Prisma.TransactionClient;
const esUnico = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const YA_CERRADO = { RECHAZADA: "El pedido ya fue rechazado", CANCELADA: "El pedido fue cancelado", PAGADA: "El pedido ya está pagado" } as const;

async function bloquear(tx: Tx, organizacionId: string, id: string) {
  exigirIds(id);
  const [fila] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM "SolicitudAdelanto" WHERE id = ${id}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  if (!fila) throw new AccesoDenegado();
  return tx.solicitudAdelanto.findUniqueOrThrow({ where: { id } });
}

/**
 * Pide un adelanto. Sin `profesionalId`, para quien entra con su usuario; con él, lo carga la administración de la
 * sede por esa persona. En los dos casos espera la aprobación del dueño.
 */
export async function solicitarAdelanto(db: Database, actorId: string, organizacionId: string, pedido: { sedeId: string; profesionalId?: string | null; monto: string; motivo?: string | null }) {
  exigirIds(pedido.sedeId, pedido.profesionalId ?? null);
  const v = validarPedidoAdelanto(pedido);
  if ("error" in v) throw new DatosInvalidos(v.error);
  try {
    return await db.$transaction(async tx => {
      const propia = pedido.profesionalId ? null : await profesionalPropia(tx, actorId, organizacionId);
      if (pedido.profesionalId ? !await puedeEnSede(tx, actorId, organizacionId, pedido.sedeId, "liquidacion:cargar") : !propia) throw new AccesoDenegado();
      const p = await tx.profesional.findFirst({
        where: { id: pedido.profesionalId ?? propia!.id, organizacionId, activo: true, sedes: { some: { sedeId: pedido.sedeId, activo: true } } }, select: { id: true, nombre: true, apellido: true },
      });
      if (!p) throw new DatosInvalidos(propia ? "No trabajás en esa sede" : "Esa persona del staff no trabaja en la sede");
      const s = await tx.solicitudAdelanto.create({
        data: { organizacionId, sedeId: pedido.sedeId, profesionalId: p.id, monto: importe(v.monto), motivo: v.motivo, pedidaPorId: actorId }, select: { id: true },
      });
      await auditar(tx, organizacionId, actorId, "comision.adelanto.solicitar", "SolicitudAdelanto", s.id, { profesional: nombreCompleto(p), sedeId: pedido.sedeId, monto: importe(v.monto), propia: !!propia });
      return s;
    });
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos("Ya hay un pedido de adelanto abierto en esa sede: esperá a que se resuelva o cancelalo antes de pedir otro");
    throw e;
  }
}

/** El dueño aprueba el pedido: la administración ya lo puede pagar. */
export async function aprobarSolicitudAdelanto(db: Database, actorId: string, organizacionId: string, solicitudId: string) {
  return db.$transaction(async tx => {
    const s = await bloquear(tx, organizacionId, solicitudId);
    if (!await puedeEnSede(tx, actorId, organizacionId, s.sedeId, "liquidacion:aprobar")) throw new AccesoDenegado();
    if (s.estado !== "PENDIENTE") throw new DatosInvalidos(s.estado === "APROBADA" ? "El pedido ya está aprobado" : YA_CERRADO[s.estado]);
    await tx.solicitudAdelanto.update({ where: { id: s.id }, data: { estado: "APROBADA", aprobadaEn: new Date(), aprobadaPorId: actorId } });
    await auditar(tx, organizacionId, actorId, "comision.adelanto.aprobar", "SolicitudAdelanto", s.id, { monto: s.monto.toFixed(2) });
  });
}

/** El dueño rechaza un pedido que no se pagó (pendiente o ya aprobado), con motivo: lo ve quien lo pidió. */
export async function rechazarSolicitudAdelanto(db: Database, actorId: string, organizacionId: string, solicitudId: string, motivo: string) {
  const m = validarMotivoRechazoLiquidacion(motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  return db.$transaction(async tx => {
    const s = await bloquear(tx, organizacionId, solicitudId);
    if (!await puedeEnSede(tx, actorId, organizacionId, s.sedeId, "liquidacion:aprobar")) throw new AccesoDenegado();
    if (s.estado !== "PENDIENTE" && s.estado !== "APROBADA") throw new DatosInvalidos(YA_CERRADO[s.estado]);
    await tx.solicitudAdelanto.update({ where: { id: s.id }, data: { estado: "RECHAZADA", cerradaEn: new Date(), cerradaPorId: actorId, motivoRechazo: m.motivo } });
    await auditar(tx, organizacionId, actorId, "comision.adelanto.rechazar", "SolicitudAdelanto", s.id, { motivo: m.motivo, estadoAnterior: s.estado });
  });
}

/** Cancela un pedido sin pagar: la persona, el suyo; la administración, el que cargó ella por alguien sin acceso. */
export async function cancelarSolicitudAdelanto(db: Database, actorId: string, organizacionId: string, solicitudId: string) {
  return db.$transaction(async tx => {
    const s = await bloquear(tx, organizacionId, solicitudId);
    const propia = await profesionalPropia(tx, actorId, organizacionId);
    const cargada = s.pedidaPorId === actorId && await puedeEnSede(tx, actorId, organizacionId, s.sedeId, "liquidacion:cargar");
    if (propia?.id !== s.profesionalId && !cargada) throw new AccesoDenegado();
    if (s.estado !== "PENDIENTE" && s.estado !== "APROBADA") throw new DatosInvalidos(YA_CERRADO[s.estado]);
    await tx.solicitudAdelanto.update({ where: { id: s.id }, data: { estado: "CANCELADA", cerradaEn: new Date(), cerradaPorId: actorId } });
    await auditar(tx, organizacionId, actorId, "comision.adelanto.cancelar", "SolicitudAdelanto", s.id, { estadoAnterior: s.estado });
  });
}

/**
 * La administración paga un pedido aprobado: registra el adelanto entregado hoy, con su gasto (en efectivo, de la caja
 * abierta con `desdeCaja`). El staff tiene que confirmar que lo recibió; quien no tiene usuario queda confirmado.
 */
export async function pagarSolicitudAdelanto(db: Database, actorId: string, organizacionId: string, solicitudId: string, pago: { medioPago: string; desdeCaja?: boolean; cuentaId?: string | null }) {
  return conReintento(() => db.$transaction(async tx => {
    const s = await bloquear(tx, organizacionId, solicitudId);
    if (!await puedeEnSede(tx, actorId, organizacionId, s.sedeId, "liquidacion:cargar")) throw new AccesoDenegado();
    if (s.estado !== "APROBADA") throw new DatosInvalidos(s.estado === "PENDIENTE" ? "Todavía falta que el dueño lo apruebe" : YA_CERRADO[s.estado]);
    const a = await registrarAdelantoEn(tx, actorId, organizacionId, { sedeId: s.sedeId, profesionalId: s.profesionalId, monto: s.monto.toFixed(2), motivo: s.motivo, medioPago: pago.medioPago, desdeCaja: pago.desdeCaja, cuentaId: pago.cuentaId });
    await tx.solicitudAdelanto.update({ where: { id: s.id }, data: { estado: "PAGADA", cerradaEn: new Date(), cerradaPorId: actorId, adelantoId: a.id } });
    await auditar(tx, organizacionId, actorId, "comision.adelanto.pagar", "SolicitudAdelanto", s.id, { adelantoId: a.id, medioPago: pago.medioPago });
    return { adelantoId: a.id, gastoId: a.gastoId, confirmado: a.confirmado };
  }));
}

// ─── Lectura ──────────────────────────────────────────────────────────────────

const seleccion = {
  id: true, sedeId: true, monto: true, motivo: true, estado: true, pedidaPorId: true, createdAt: true, aprobadaEn: true, cerradaEn: true, motivoRechazo: true,
  sede: { select: { nombre: true } }, profesional: { select: { id: true, nombre: true, apellido: true, usuarioId: true } },
} satisfies Prisma.SolicitudAdelantoSelect;
const fila = (s: Prisma.SolicitudAdelantoGetPayload<{ select: typeof seleccion }>) => ({
  id: s.id, sedeId: s.sedeId, sede: s.sede.nombre, monto: centavos(s.monto), motivo: s.motivo, estado: s.estado, pedidaEn: s.createdAt, aprobadaEn: s.aprobadaEn, cerradaEn: s.cerradaEn, motivoRechazo: s.motivoRechazo,
  profesional: { id: s.profesional.id, nombre: nombreCompleto(s.profesional), conUsuario: !!s.profesional.usuarioId },
  /** La cargó la administración, no la persona. */
  cargadaPorOtro: s.pedidaPorId !== s.profesional.usuarioId,
});
export type SolicitudAdelanto = ReturnType<typeof fila>;

/** Los pedidos propios sin pagar y los últimos rechazados o cancelados (los pagados ya son adelantos), y dónde puede pedir. */
export async function misSolicitudesAdelanto(db: Database, actorId: string, organizacionId: string) {
  const propia = await profesionalPropia(db, actorId, organizacionId);
  if (!propia) return null;
  const [abiertas, cerradas, sedes] = await Promise.all([
    db.solicitudAdelanto.findMany({ where: { organizacionId, profesionalId: propia.id, estado: { in: ["PENDIENTE", "APROBADA"] } }, orderBy: { createdAt: "desc" }, select: seleccion }),
    db.solicitudAdelanto.findMany({ where: { organizacionId, profesionalId: propia.id, estado: { in: ["RECHAZADA", "CANCELADA"] } }, orderBy: { cerradaEn: "desc" }, take: 3, select: seleccion }),
    db.profesionalSede.findMany({ where: { organizacionId, profesionalId: propia.id, activo: true, sede: { activo: true }, profesional: { activo: true } }, orderBy: { sede: { nombre: "asc" } }, select: { sede: { select: { id: true, nombre: true } } } }),
  ]);
  return { abiertas: abiertas.map(fila), cerradas: cerradas.map(fila), sedesLibres: sedes.map(s => s.sede).filter(s => !abiertas.some(a => a.sedeId === s.id)) };
}

/**
 * La bandeja de la administración y del dueño: los pedidos que esperan aprobación (los dos los ven; aprueba el dueño),
 * los aprobados para pagar y los últimos cerrados. De `sedeId` o de todas las sedes donde carga liquidaciones. null: en
 * ninguna. Con cada uno por aprobar va el saldo de la persona en la sede, para decidir.
 */
export async function bandejaAdelantos(db: Database, actorId: string, organizacionId: string, filtro: { sedeId?: string } = {}) {
  exigirIds(filtro.sedeId ?? null);
  const [carga, aprueba] = await Promise.all([sedesConPermiso(db, actorId, organizacionId, "liquidacion:cargar"), sedesConPermiso(db, actorId, organizacionId, "liquidacion:aprobar")]);
  if (!carga.ids.size) return null;
  if (filtro.sedeId && !carga.ids.has(filtro.sedeId)) throw new AccesoDenegado();
  const donde = { organizacionId, sedeId: { in: filtro.sedeId ? [filtro.sedeId] : [...carga.ids] } };
  const [pendientes, aprobadas, cerradas] = await Promise.all([
    db.solicitudAdelanto.findMany({ where: { ...donde, estado: "PENDIENTE" }, orderBy: { createdAt: "asc" }, take: 100, select: seleccion }),
    db.solicitudAdelanto.findMany({ where: { ...donde, estado: "APROBADA" }, orderBy: { aprobadaEn: "asc" }, take: 100, select: seleccion }),
    db.solicitudAdelanto.findMany({ where: { ...donde, estado: { in: ["PAGADA", "RECHAZADA", "CANCELADA"] } }, orderBy: { cerradaEn: "desc" }, take: 20, select: seleccion }),
  ]);
  const conPermisos = (s: Parameters<typeof fila>[0]) => ({ ...fila(s), puedeResolver: aprueba.ids.has(s.sedeId), puedeCancelar: s.pedidaPorId === actorId });
  const porAprobar = [];
  for (const s of pendientes) {
    const { aCobrar, porDescontar, sinConfirmar } = await saldoEnSede(db, organizacionId, s.profesional.id, s.sedeId);
    porAprobar.push({ ...conPermisos(s), saldo: { aCobrar, adelantos: porDescontar + sinConfirmar } });
  }
  return { porAprobar, porPagar: aprobadas.map(conPermisos), cerradas: cerradas.map(fila) };
}

/** Cuántos esperan algo de este actor: por aprobar (de quien aprueba) y por pagar. Para el inicio, sin calcular saldos. */
export async function avisosAdelantos(db: Database, actorId: string, organizacionId: string) {
  const [carga, aprueba] = await Promise.all([sedesConPermiso(db, actorId, organizacionId, "liquidacion:cargar"), sedesConPermiso(db, actorId, organizacionId, "liquidacion:aprobar")]);
  if (!carga.ids.size) return null;
  const contar = (estado: "PENDIENTE" | "APROBADA") => db.solicitudAdelanto.count({ where: { organizacionId, sedeId: { in: [...carga.ids] }, estado } });
  const [porAprobar, porPagar] = await Promise.all([contar("PENDIENTE"), contar("APROBADA")]);
  return { porAprobar, porPagar, aprueba: aprueba.ids.size > 0 };
}

/** Por quién puede pedir la administración en la sede: su staff activo sin un pedido abierto ahí. [] si no carga liquidaciones. */
export async function personasParaAdelanto(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  exigirIds(sedeId);
  if (!await puedeEnSede(db, actorId, organizacionId, sedeId, "liquidacion:cargar")) return [];
  const lista = await db.profesional.findMany({
    where: { organizacionId, activo: true, sedes: { some: { sedeId, activo: true } }, solicitudesAdelanto: { none: { sedeId, estado: { in: ["PENDIENTE", "APROBADA"] } } } },
    orderBy: [{ nombre: "asc" }, { apellido: "asc" }], select: { id: true, nombre: true, apellido: true, usuarioId: true },
  });
  return lista.map(p => ({ id: p.id, nombre: nombreCompleto(p), conUsuario: !!p.usuarioId }));
}

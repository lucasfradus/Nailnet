// Adelantos a cuenta de las comisiones (doc 42, etapa 4). Definido con el usuario el 2026-12-16:
// - se paga un pedido ya aprobado por el dueño (doc 55, 2026-12-22; solicitudes-adelanto.ts): lo paga la
//   administración (liquidacion:cargar en la sede). Antes se registraba directo, sin aprobación;
// - sale en el momento, con su gasto «Comisiones» de la sede (en efectivo, de la caja abierta);
// - el staff confirma que lo recibió o avisa que no; el aviso lo ven la administración y el dueño;
// - solo los confirmados se descuentan en la liquidación (liquidaciones.ts), hasta dejar el total en 0;
// - uno sin descontar se anula con motivo, y con él su gasto; uno ya descontado (en una liquidación vigente) no.
import { AccesoDenegado } from "@nailnet/domain";
import { validarMotivoAdelanto } from "@nailnet/domain/comisiones";
import { MEDIOS_PAGO_GASTO, validarMotivoAnulacion, type MedioPagoGasto } from "@nailnet/domain/gastos";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds, sedesConPermiso } from "./access.ts";
import { centavos } from "./caja.ts";
import { anularGastoEn, registrarGastoEn } from "./gastos.ts";
import { adelantosConSaldo, categoriaComisiones, hoyEnSede, nombreCompleto, profesionalPropia, puedeEnSede } from "./liquidaciones.ts";
import { conReintento } from "./reservas.ts";

type Tx = Prisma.TransactionClient;
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);

export type AltaAdelanto = { sedeId: string; profesionalId: string; monto: string; medioPago: string; motivo?: string | null; desdeCaja?: boolean; cuentaId?: string | null };

/** El mismo lock que la carga de liquidaciones de esa persona en la sede: anular no se cruza con un descuento. */
const bloquearLiquidacion = (tx: Tx, profesionalId: string, sedeId: string) =>
  tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`liquidacion:${profesionalId}:${sedeId}`}, 0))) AS l`;

async function bloquear(tx: Tx, organizacionId: string, id: string) {
  exigirIds(id);
  const [fila] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM "Adelanto" WHERE id = ${id}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  if (!fila) throw new AccesoDenegado();
  return tx.adelanto.findUniqueOrThrow({ where: { id } });
}

/**
 * Entrega de un adelanto, hoy, en la transacción que paga su pedido: queda esperando que el staff lo confirme. Se
 * registra su gasto «Comisiones» en la sede; en efectivo sale de la caja abierta (`desdeCaja` como en Gastos).
 * Quien no tiene usuario no puede confirmarlo: queda confirmado al pagarlo, para que se descuente.
 */
export async function registrarAdelantoEn(tx: Tx, actorId: string, organizacionId: string, alta: AltaAdelanto) {
  exigirIds(alta.sedeId, alta.profesionalId);
  if (!(MEDIOS_PAGO_GASTO as readonly string[]).includes(alta.medioPago)) throw new DatosInvalidos("Elegí con qué medio se entregó");
  const m = validarMotivoAdelanto(alta.motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  if (!await puedeEnSede(tx, actorId, organizacionId, alta.sedeId, "liquidacion:cargar")) throw new AccesoDenegado();
  const p = await tx.profesional.findFirst({ where: { id: alta.profesionalId, organizacionId, sedes: { some: { sedeId: alta.sedeId } } }, select: { id: true, nombre: true, apellido: true, usuarioId: true } });
  if (!p) throw new DatosInvalidos("Esa persona del staff no trabaja en la sede");
  const fecha = await hoyEnSede(tx, alta.sedeId);
  const gasto = await registrarGastoEn(tx, actorId, organizacionId, {
    sedeId: alta.sedeId, categoriaId: await categoriaComisiones(tx, organizacionId), fecha, monto: alta.monto, medioPago: alta.medioPago,
    descripcion: `Adelanto a ${nombreCompleto(p)}${m.motivo ? ` · ${m.motivo}` : ""}`, comprobante: null, desdeCaja: alta.desdeCaja, cuentaId: alta.cuentaId,
  });
  const g = await tx.gasto.findUniqueOrThrow({ where: { id: gasto.id }, select: { monto: true } });
  const a = await tx.adelanto.create({
    data: { organizacionId, sedeId: alta.sedeId, profesionalId: p.id, fecha: fechaDb(fecha), monto: g.monto, medioPago: alta.medioPago as MedioPagoGasto, motivo: m.motivo, gastoId: gasto.id, entregadoPorId: actorId },
    select: { id: true },
  });
  await auditar(tx, organizacionId, actorId, "comision.adelanto.registrar", "Adelanto", a.id, { profesional: nombreCompleto(p), sedeId: alta.sedeId, monto: g.monto.toFixed(2), medioPago: alta.medioPago, gastoId: gasto.id, egresoCaja: gasto.egresoCaja });
  if (!p.usuarioId) {
    await tx.adelanto.update({ where: { id: a.id }, data: { estado: "CONFIRMADO", respondidoEn: new Date() } });
    await auditar(tx, organizacionId, actorId, "comision.adelanto.confirmar", "Adelanto", a.id, { sinUsuario: true });
  }
  return { id: a.id, gastoId: gasto.id, confirmado: !p.usuarioId };
}

/**
 * El staff responde por un adelanto suyo: lo recibió (CONFIRMADO, desde ahí se descuenta) o no (NO_RECIBIDO, lo ven la
 * administración y el dueño). Quien dijo que no puede confirmarlo después; uno confirmado ya no cambia.
 */
export async function responderAdelanto(db: Database, actorId: string, organizacionId: string, adelantoId: string, recibido: boolean) {
  return db.$transaction(async tx => {
    const a = await bloquear(tx, organizacionId, adelantoId);
    const propia = await profesionalPropia(tx, actorId, organizacionId);
    if (!propia || propia.id !== a.profesionalId) throw new AccesoDenegado();
    if (a.estado === "ANULADO") throw new DatosInvalidos("El adelanto fue anulado");
    if (a.estado === "CONFIRMADO") throw new DatosInvalidos("Ya confirmaste este adelanto");
    if (a.estado === "NO_RECIBIDO" && !recibido) throw new DatosInvalidos("Ya avisaste que no lo recibiste");
    await tx.adelanto.update({ where: { id: a.id }, data: { estado: recibido ? "CONFIRMADO" : "NO_RECIBIDO", respondidoEn: new Date() } });
    await auditar(tx, organizacionId, actorId, recibido ? "comision.adelanto.confirmar" : "comision.adelanto.no_recibido", "Adelanto", a.id);
  });
}

/**
 * Anula un adelanto que no se descontó (en ninguna liquidación vigente), con motivo, y anula su gasto: si salió de la
 * caja, el efectivo vuelve a la caja abierta. Uno ya descontado no se anula: el dueño rechaza esa liquidación (si no
 * está pagada) y se vuelve a cargar.
 */
export async function anularAdelanto(db: Database, actorId: string, organizacionId: string, adelantoId: string, motivo: string) {
  const m = validarMotivoAnulacion(motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  return conReintento(() => db.$transaction(async tx => {
    const a = await bloquear(tx, organizacionId, adelantoId);
    if (!await puedeEnSede(tx, actorId, organizacionId, a.sedeId, "liquidacion:cargar")) throw new AccesoDenegado();
    if (a.estado === "ANULADO") throw new DatosInvalidos("El adelanto ya está anulado");
    await bloquearLiquidacion(tx, a.profesionalId, a.sedeId);
    if (await tx.lineaLiquidacion.count({ where: { adelantoId: a.id, vigente: true } })) {
      throw new DatosInvalidos("El adelanto ya se descontó en una liquidación: para corregirlo, el dueño rechaza esa liquidación (si no está pagada)");
    }
    await anularGastoEn(tx, actorId, organizacionId, a.gastoId, m.motivo);
    await tx.adelanto.update({ where: { id: a.id }, data: { estado: "ANULADO", anuladoEn: new Date(), anuladoPorId: actorId, motivoAnulacion: m.motivo } });
    await auditar(tx, organizacionId, actorId, "comision.adelanto.anular", "Adelanto", a.id, { motivo: m.motivo, estadoAnterior: a.estado });
  }));
}

/** Adelantos de una persona del staff en la sede, para la administración: los vigentes con su saldo, y si se pueden anular. */
export async function adelantosDeSede(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; profesionalId: string }) {
  exigirIds(filtro.sedeId, filtro.profesionalId);
  if (!await puedeEnSede(db, actorId, organizacionId, filtro.sedeId, "liquidacion:cargar")) throw new AccesoDenegado();
  const lista = await adelantosConSaldo(db, organizacionId, filtro);
  return lista.map(a => ({ ...a, puedeAnular: a.descontado === 0n })).reverse();
}

/** Los adelantos del staff que entra con su usuario, de todas sus sedes, y cuánto le falta descontar de los confirmados. */
export async function misAdelantos(db: Database, actorId: string, organizacionId: string) {
  const propia = await profesionalPropia(db, actorId, organizacionId);
  if (!propia) return null;
  const lista = (await adelantosConSaldo(db, organizacionId, { profesionalId: propia.id })).filter(a => a.saldo > 0n || a.estado !== "CONFIRMADO");
  return {
    lista: lista.reverse(),
    porConfirmar: lista.filter(a => a.estado === "PENDIENTE").length,
    porDescontar: lista.filter(a => a.estado === "CONFIRMADO").reduce((s, a) => s + a.saldo, 0n),
  };
}

/** Avisos «No lo recibí» de las sedes donde el actor carga liquidaciones (la administración y el dueño). null si no carga en ninguna. */
export async function adelantosNoRecibidos(db: Database, actorId: string, organizacionId: string) {
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "liquidacion:cargar");
  if (!ids.size) return null;
  const filas = await db.adelanto.findMany({
    where: { organizacionId, sedeId: { in: [...ids] }, estado: "NO_RECIBIDO" },
    orderBy: { createdAt: "asc" }, take: 100,
    select: { id: true, fecha: true, monto: true, sede: { select: { nombre: true } }, profesional: { select: { id: true, nombre: true, apellido: true } } },
  });
  return filas.map(a => ({ id: a.id, fecha: a.fecha.toISOString().slice(0, 10), monto: centavos(a.monto), sede: a.sede.nombre, profesional: { id: a.profesional.id, nombre: nombreCompleto(a.profesional) } }));
}

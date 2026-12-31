import { importe } from "@nailnet/domain/catalogo";
import { repartirSaldo } from "@nailnet/domain/saldo-favor";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, exigirIds, sedesConPermiso } from "./access.ts";
import { centavos } from "./caja.ts";

type Tx = Prisma.TransactionClient;

/**
 * Saldo a favor de la clienta en una sede (doc 68): la seña de un turno que se canceló, para descontar en su próxima
 * visita. Es la suma de movimientos que no se editan. Cada seña es un crédito aparte, así se sabe de qué pago salió
 * lo que se usa: si Mercado Pago la devuelve, se retira esa y no otra.
 */

/** La reserva y las que reemplazó al reprogramarse: el pago queda contra la original (doc 23). */
export async function cadenaReserva(tx: Tx, organizacionId: string, reservaId: string) {
  const cadena = [reservaId];
  for (let actual: string | null = reservaId, i = 0; actual && i < 20; i++) {
    const r: { reemplazaId: string | null } | null = await tx.reserva.findFirst({ where: { id: actual, organizacionId }, select: { reemplazaId: true } });
    actual = r?.reemplazaId ?? null;
    if (actual) cadena.push(actual);
  }
  return cadena;
}

/**
 * Pasa a saldo a favor la seña aprobada de un turno que se cancela, en la misma transacción. Devuelve el importe, o
 * null si no había seña. Sin ficha de clienta no hay a quién acreditarle: la seña queda como incidencia, igual que antes.
 */
export async function acreditarSena(tx: Tx, organizacionId: string, reservaId: string, actorId: string | null): Promise<string | null> {
  const r = await tx.reserva.findFirstOrThrow({ where: { id: reservaId, organizacionId }, select: { sedeId: true, clienteId: true } });
  if (!r.clienteId) return null;
  const pagos = await tx.pago.findMany({
    where: { organizacionId, sedeId: r.sedeId, reservaId: { in: await cadenaReserva(tx, organizacionId, reservaId) }, estado: "APROBADO", saldoAFavor: { is: null } },
    orderBy: { createdAt: "asc" }, select: { id: true, monto: true },
  });
  if (!pagos.length) return null;
  for (const p of pagos) await tx.movimientoSaldoFavor.create({ data: { organizacionId, sedeId: r.sedeId, clienteId: r.clienteId, tipo: "ACREDITACION", monto: p.monto, pagoId: p.id, reservaId, registradoPorId: actorId } });
  return importe(pagos.reduce((t, p) => t + centavos(p.monto), 0n));
}

/** Créditos con lo que les queda, del más viejo al más nuevo. */
async function creditos(db: Database | Tx, organizacionId: string, clienteId: string, sedeId: string) {
  const filas = await db.movimientoSaldoFavor.findMany({
    where: { organizacionId, clienteId, sedeId, tipo: "ACREDITACION" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, monto: true, movimientos: { select: { monto: true } } },
  });
  return filas.map(c => ({ id: c.id, disponible: c.movimientos.reduce((t, m) => t + centavos(m.monto), centavos(c.monto)) }));
}

/** Saldo de la clienta en la sede, en centavos. Lectura interna: quien llama ya verificó el permiso. */
export async function saldoDisponible(db: Database | Tx, organizacionId: string, clienteId: string, sedeId: string) {
  return (await creditos(db, organizacionId, clienteId, sedeId)).reduce((t, c) => t + c.disponible, 0n);
}

const bloquearCreditos = (tx: Tx, organizacionId: string, clienteId: string, sedeId: string) => tx.$queryRaw`
  SELECT id FROM "MovimientoSaldoFavor" WHERE "organizacionId" = ${organizacionId}::uuid AND "clienteId" = ${clienteId}::uuid AND "sedeId" = ${sedeId}::uuid AND "tipo" = 'ACREDITACION' ORDER BY id FOR UPDATE`;

/** Descuenta saldo para una venta pendiente. Con dos cobros a la vez, el segundo ve lo que dejó el primero. */
export async function usarSaldo(tx: Tx, actorId: string, organizacionId: string, venta: { id: string; sedeId: string; clienteId: string }, monto: bigint) {
  if (monto <= 0n) return;
  await bloquearCreditos(tx, organizacionId, venta.clienteId, venta.sedeId);
  const usos = repartirSaldo(await creditos(tx, organizacionId, venta.clienteId, venta.sedeId), monto);
  if (!usos) throw new DatosInvalidos("El saldo a favor de la clienta cambió: recargá la página y revisá el cobro");
  for (const u of usos) await tx.movimientoSaldoFavor.create({ data: { organizacionId, sedeId: venta.sedeId, clienteId: venta.clienteId, tipo: "USO", monto: importe(-u.monto), acreditacionId: u.id, ventaId: venta.id, registradoPorId: actorId } });
}

/** Al anular la venta, lo que se había usado vuelve al saldo. Si Mercado Pago ya había devuelto esa seña, se retira. */
export async function devolverUsos(tx: Tx, actorId: string, organizacionId: string, ventaId: string) {
  const usos = await tx.movimientoSaldoFavor.findMany({
    where: { organizacionId, ventaId, tipo: "USO", reverso: { is: null } }, orderBy: { id: "asc" },
    select: { id: true, sedeId: true, clienteId: true, monto: true, acreditacionId: true, acreditacion: { select: { pagoId: true, pago: { select: { estado: true } } } } },
  });
  for (const u of usos) {
    await tx.movimientoSaldoFavor.create({ data: { organizacionId, sedeId: u.sedeId, clienteId: u.clienteId, tipo: "DEVOLUCION_USO", monto: u.monto.neg(), acreditacionId: u.acreditacionId, ventaId, revierteId: u.id, registradoPorId: actorId } });
    if (u.acreditacion?.pagoId && u.acreditacion.pago?.estado === "REEMBOLSADO") await retirarSena(tx, u.acreditacion.pagoId, actorId);
  }
  return usos.reduce((t, u) => t - centavos(u.monto), 0n);
}

/**
 * Mercado Pago devolvió la seña (reembolso o contracargo): lo que quede de ella sale del saldo. Lo que la clienta ya
 * había usado no se puede retirar; queda como incidencia (`PAGO_DEVUELTO_SALDO_USADO`).
 */
export async function retirarSena(tx: Tx, pagoId: string, actorId: string | null) {
  const [credito] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM "MovimientoSaldoFavor" WHERE "pagoId" = ${pagoId}::uuid FOR UPDATE`;
  if (!credito) return;
  const c = await tx.movimientoSaldoFavor.findUniqueOrThrow({ where: { id: credito.id }, select: { organizacionId: true, sedeId: true, clienteId: true, monto: true, movimientos: { select: { monto: true } } } });
  const queda = c.movimientos.reduce((t, m) => t + centavos(m.monto), centavos(c.monto));
  if (queda <= 0n) return;
  await tx.movimientoSaldoFavor.create({ data: { organizacionId: c.organizacionId, sedeId: c.sedeId, clienteId: c.clienteId, tipo: "RETIRO", monto: importe(-queda), acreditacionId: credito.id, motivo: "Mercado Pago devolvió la seña", registradoPorId: actorId } });
}

/** Señas de las que salió el saldo usado en una venta vigente, con cuánto se usó de cada una (para no facturarlo dos veces). */
export async function senasUsadas(db: Database | Tx, ventaId: string) {
  const usos = await db.movimientoSaldoFavor.findMany({ where: { ventaId, tipo: "USO", reverso: { is: null } }, select: { monto: true, acreditacion: { select: { pagoId: true } } } });
  return usos.flatMap(u => u.acreditacion?.pagoId ? [{ pagoId: u.acreditacion.pagoId, monto: -centavos(u.monto) }] : []);
}

/** Saldos de la clienta por sede, para ella (cuenta del portal). Solo los que tienen algo. */
export async function saldosDeClienta(db: Database, organizacionId: string, clienteId: string) {
  const suma = await db.movimientoSaldoFavor.groupBy({ by: ["sedeId"], where: { organizacionId, clienteId }, _sum: { monto: true } });
  const conSaldo = suma.filter(s => s._sum.monto?.gt(0));
  if (!conSaldo.length) return [];
  const sedes = new Map((await db.sede.findMany({ where: { organizacionId, id: { in: conSaldo.map(s => s.sedeId) } }, select: { id: true, nombre: true } })).map(s => [s.id, s.nombre]));
  return conSaldo.map(s => ({ sede: sedes.get(s.sedeId)!, monto: s._sum.monto!.toFixed(2) })).sort((a, b) => a.sede.localeCompare(b.sede));
}

/** Para la ficha: saldo y movimientos por sede, solo de las sedes que quien mira puede ver. */
export async function saldoAFavorDeFicha(db: Database, actorId: string, organizacionId: string, clienteId: string) {
  exigirIds(clienteId);
  const { sedes } = await sedesConPermiso(db, actorId, organizacionId, "cliente:leer");
  const filas = await db.movimientoSaldoFavor.findMany({
    where: { organizacionId, clienteId, sedeId: { in: sedes.map(s => s.id) } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 200,
    select: { id: true, sedeId: true, tipo: true, monto: true, motivo: true, ventaId: true, createdAt: true, reserva: { select: { items: { orderBy: { posicion: "asc" }, take: 1, select: { inicio: true } } } } },
  });
  const zonas = new Map((await db.sede.findMany({ where: { id: { in: sedes.map(s => s.id) } }, select: { id: true, timezone: true } })).map(s => [s.id, s.timezone]));
  const saldos = new Map((await db.movimientoSaldoFavor.groupBy({ by: ["sedeId"], where: { organizacionId, clienteId }, _sum: { monto: true } })).map(s => [s.sedeId, s._sum.monto!.toFixed(2)]));
  return sedes.flatMap(s => {
    const propios = filas.filter(f => f.sedeId === s.id);
    if (!propios.length) return [];
    return [{ sedeId: s.id, sede: s.nombre, timezone: zonas.get(s.id)!, saldo: saldos.get(s.id)!,
      movimientos: propios.map(f => ({ id: f.id, tipo: f.tipo, monto: f.monto.toFixed(2), motivo: f.motivo, ventaId: f.ventaId, en: f.createdAt, turno: f.reserva?.items[0]?.inicio ?? null })) }];
  });
}

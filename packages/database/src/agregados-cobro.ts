// Doc 63 · Lo que se sumó al cobrar: servicios de la venta de un turno que no estaban en el turno. Se muestran en la
// agenda del día con quien los hizo, sin horario (nadie lo registró) y sin ocupar lugar.
import type { Prisma } from "../generated/client/client.ts";
import type { Database } from "./client.ts";
import { asignacion, conCorrecciones, leCorresponde, nombrePersona } from "./asignacion-venta.ts";

/** Un servicio de una venta vigente que no salió de un servicio del turno. */
const AGREGADO: Prisma.VentaItemWhereInput = { tipo: "SERVICIO", reservaItemId: null };

export type AgregadoAlCobrar = { id: string; reservaId: string; servicio: string; cantidad: number; profesionalId: string | null; profesional: string };

/** Los turnos cuya venta tiene un servicio agregado que hizo esta persona (con la corrección vigente, doc 57). */
export const conAgregadoDe = (profesionalId: string): Prisma.ReservaWhereInput =>
  ({ ventas: { some: { estado: { not: "ANULADA" }, items: { some: { AND: [AGREGADO, leCorresponde([profesionalId])] } } } } });

/** De turnos ya autorizados por quien llama. No lleva precios: la agenda la ve quien no ve ventas. */
export async function agregadosAlCobrar(db: Database, organizacionId: string, reservaIds: readonly string[]): Promise<AgregadoAlCobrar[]> {
  if (!reservaIds.length) return [];
  const filas = await db.ventaItem.findMany({
    where: { organizacionId, ...AGREGADO, venta: { reservaId: { in: [...new Set(reservaIds)] }, estado: { not: "ANULADA" } } },
    select: { id: true, cantidad: true, descripcion: true, profesionalId: true, comisionPct: true, correcciones: conCorrecciones, profesional: { select: { nombre: true, apellido: true } }, servicio: { select: { nombre: true } }, venta: { select: { reservaId: true } } },
    orderBy: [{ venta: { createdAt: "asc" } }, { posicion: "asc" }],
  });
  return filas.map(f => {
    const { profesionalId, correccion } = asignacion(f);
    return { id: f.id, reservaId: f.venta.reservaId!, servicio: f.servicio?.nombre ?? f.descripcion, cantidad: f.cantidad.toNumber(), profesionalId, profesional: nombrePersona(correccion?.aProfesional ?? f.profesional) };
  });
}

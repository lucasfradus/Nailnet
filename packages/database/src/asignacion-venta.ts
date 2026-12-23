// Doc 57, etapa 2 · A quién le corresponde un servicio vendido. La venta congela a quien figuraba al cobrar; si la
// administración lo corrige, manda la corrección vigente. Todo lo que reparte comisiones o servicios por persona lee
// desde acá, nunca `profesionalId` directo.
import type { Prisma } from "../generated/client/client.ts";

const persona = { select: { id: true, nombre: true, apellido: true } } as const;
export const nombrePersona = (p: { nombre: string; apellido: string | null } | null | undefined) => p ? [p.nombre, p.apellido].filter(Boolean).join(" ") : "";

/** Las correcciones de un ítem, de la primera a la última (la última es la vigente). */
export const conCorrecciones = {
  orderBy: { numero: "asc" }, select: { id: true, numero: true, comisionPct: true, motivo: true, createdAt: true, corregidaPorId: true, deProfesional: persona, aProfesional: persona },
} as const satisfies Prisma.VentaItem$correccionesArgs;
export type Correccion = Prisma.CorreccionProfesionalGetPayload<{ select: (typeof conCorrecciones)["select"] }>;

/** Ítems cuyo servicio le corresponde hoy a alguna de estas personas. */
export const leCorresponde = (profesionalIds: string[]): Prisma.VentaItemWhereInput => ({ OR: [
  { profesionalId: { in: profesionalIds }, correcciones: { none: {} } },
  { correcciones: { some: { vigente: true, aProfesionalId: { in: profesionalIds } } } },
] });

/** Quién lo hizo y con qué porcentaje: lo de la venta o, si se corrigió, lo de la última corrección. */
export function asignacion<P extends Prisma.Decimal | null>(i: { profesionalId: string | null; comisionPct: P; correcciones: readonly Correccion[] }) {
  const correccion = i.correcciones.at(-1) ?? null;
  return correccion
    ? { profesionalId: correccion.aProfesional.id as string | null, comisionPct: correccion.comisionPct, correccion }
    : { profesionalId: i.profesionalId, comisionPct: i.comisionPct as Prisma.Decimal | null, correccion };
}

/**
 * Una comisión se liquida con la asignación que había (`correccionId`; null = la de la venta). Devuelve la corrección
 * que la reemplazó, o null si sigue siendo la vigente.
 */
export function reemplazoDe(correcciones: readonly Correccion[], correccionId: string | null): Correccion | null {
  return correcciones[correccionId ? correcciones.findIndex(c => c.id === correccionId) + 1 : 0] ?? null;
}

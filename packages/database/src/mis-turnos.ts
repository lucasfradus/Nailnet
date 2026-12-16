// Mis turnos (doc 42): los próximos turnos del staff, de la ficha vinculada a su usuario, en todas sus sedes.
//
// Lo que sale de acá llega al navegador del staff: solo el nombre de pila de la clienta, el servicio y lo que se
// cargó al reservar (avisos: alergias, conversación, presión, ocasión; y la foto de referencia). Nunca el apellido,
// el contacto, las notas del turno ni las observaciones de la sede: el recorte se hace en esta consulta.
import { AccesoDenegado, tienePermiso } from "@nailnet/domain";
import { avisosTurno } from "@nailnet/contracts/publico";
import type { Database } from "./client.ts";
import { asignacionesActor } from "./access.ts";

/** Cuántos días hacia adelante (definido por el usuario el 2026-12-16: una semana). */
export const DIAS_MIS_TURNOS = 7;

/** Estados que todavía se van a atender. Los que esperan la seña entran mientras no vencieron. */
const ESTADOS = ["CONFIRMADA", "PAGO_EN_REVISION", "PENDIENTE_PAGO"] as const;

/** «María José» → «María»: el staff ve solo el nombre de pila. */
export function nombreDePila(nombre: string | null | undefined): string {
  return nombre?.trim().split(/\s+/)[0] || "Clienta";
}

export type MiTurno = {
  id: string;
  inicio: Date;
  fin: Date;
  sede: string;
  timezone: string;
  servicio: string;
  clienta: string;
  /** El turno todavía espera la seña (o su revisión). */
  senaPendiente: boolean;
  avisos: string[];
  fotoReferenciaId: string | null;
};

/**
 * Los servicios de la ficha del actor desde ahora (incluido el que está en curso) hasta DIAS_MIS_TURNOS días
 * adelante, ordenados por hora. `profesional` es null si el usuario todavía no tiene ficha vinculada.
 */
export async function misProximosTurnos(db: Database, actorId: string, organizacionId: string, ahora = new Date()): Promise<{ profesional: { nombre: string } | null; desde: Date; hasta: Date; turnos: MiTurno[] }> {
  const actor = await asignacionesActor(db, actorId, organizacionId);
  if (!actor.some(a => tienePermiso(a, "agenda:propia"))) throw new AccesoDenegado();
  const hasta = new Date(ahora.getTime() + DIAS_MIS_TURNOS * 24 * 60 * 60 * 1000);
  const profesional = await db.profesional.findFirst({ where: { organizacionId, usuarioId: actorId }, select: { id: true, nombre: true } });
  if (!profesional) return { profesional: null, desde: ahora, hasta, turnos: [] };

  const items = await db.reservaItem.findMany({
    where: {
      organizacionId,
      profesionalId: profesional.id,
      fin: { gt: ahora },
      inicio: { lt: hasta },
      terminadoEn: null,
      reserva: {
        estado: { in: [...ESTADOS] },
        OR: [{ estado: "CONFIRMADA" }, { expiraEn: null }, { expiraEn: { gt: ahora } }],
      },
    },
    orderBy: [{ inicio: "asc" }, { posicion: "asc" }],
    select: {
      id: true, inicio: true, fin: true, presion: true, ocasion: true, ocasionDetalle: true, fotoReferenciaId: true,
      servicio: { select: { nombre: true } },
      reserva: {
        select: {
          estado: true, conversacion: true, clienteProvisional: true,
          sede: { select: { nombre: true, timezone: true } },
          // Solo lo necesario para el nombre de pila y las alergias: ni apellido ni contacto.
          cliente: { select: { nombre: true, alergias: true, alergiasDetalle: true } },
        },
      },
    },
  });

  return {
    profesional: { nombre: nombreDePila(profesional.nombre) },
    desde: ahora,
    hasta,
    turnos: items.map(i => ({
      id: i.id,
      inicio: i.inicio,
      fin: i.fin,
      sede: i.reserva.sede.nombre,
      timezone: i.reserva.sede.timezone,
      servicio: i.servicio.nombre,
      clienta: nombreDePila(i.reserva.cliente?.nombre ?? i.reserva.clienteProvisional),
      senaPendiente: i.reserva.estado !== "CONFIRMADA",
      avisos: avisosTurno(i.reserva.cliente, i.reserva.conversacion, [i]),
      fotoReferenciaId: i.fotoReferenciaId,
    })),
  };
}

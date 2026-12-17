import { aHora, aLocal } from "@nailnet/domain/agenda";
import { superposicionesCliente } from "@nailnet/domain/disponibilidad";
import type { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos } from "./access.ts";
import { reservaActiva } from "./disponibilidad.ts";
import { paresSimultaneos } from "./simultaneos.ts";

/** «23/12 a las 15:00», en la hora del local. */
function cuando(instante: Date, tz: string) {
  const { fecha, minutos } = aLocal(instante, tz);
  return `${fecha.slice(8, 10)}/${fecha.slice(5, 7)} a las ${aHora(minutos)}`;
}

/**
 * Doc 44, bloqueo de superposición (decisión de Lucas, 2026-12-17: «si, bloquea»). Corre dentro de la
 * transacción que acaba de escribir la reserva `reservaId`: si algún servicio de la clienta se cruza con otro
 * suyo (de esta reserva o de sus otras reservas vigentes) y no forman par simultáneo, o si quedaría en más de
 * dos servicios a la vez, rechaza con un mensaje claro y la transacción entera se deshace.
 *
 * La clienta se identifica por su ficha: en el portal la ficha sale del email (única por organización), así
 * que cliente y email son lo mismo. Las reservas del mismo email se serializan con el lock de contacto que
 * toma el portal antes de llegar acá.
 */
export async function exigirSinSuperposicion(tx: Prisma.TransactionClient, organizacionId: string, clienteId: string, reservaId: string, ahora: Date) {
  const nuevos = await tx.reservaItem.findMany({ where: { organizacionId, reservaId }, select: { servicioId: true, inicio: true, fin: true, servicio: { select: { nombre: true } } }, orderBy: { posicion: "asc" } });
  if (!nuevos.length) return;
  const desde = new Date(Math.min(...nuevos.map(n => n.inicio.getTime()))), hasta = new Date(Math.max(...nuevos.map(n => n.fin.getTime())));
  const existentes = await tx.reservaItem.findMany({
    where: { organizacionId, inicio: { lt: hasta }, fin: { gt: desde }, reserva: { AND: [reservaActiva(ahora), { clienteId, id: { not: reservaId } }] } },
    select: { servicioId: true, inicio: true, fin: true, servicio: { select: { nombre: true } }, reserva: { select: { sede: { select: { nombre: true, timezone: true } } } } },
    orderBy: { inicio: "asc" },
  });
  const pares = await paresSimultaneos(tx, organizacionId);
  const plano = (x: { servicioId: string; inicio: Date; fin: Date }) => ({ servicioId: x.servicioId, inicio: x.inicio.getTime(), fin: x.fin.getTime() });
  const nuevosPlanos = nuevos.map(plano), existentesPlanos = existentes.map(plano);
  const [choque] = superposicionesCliente(nuevosPlanos, existentesPlanos, (a, b) => !!pares.get(a)?.has(b));
  if (!choque) return;
  const nuevo = nuevos[nuevosPlanos.indexOf(choque.nuevo)]!;
  const otro = existentes[existentesPlanos.indexOf(choque.choca)];
  if (!otro) throw new DatosInvalidos(`En esta reserva, ${nuevo.servicio.nombre} se superpone con otro servicio que no se puede hacer a la vez. Elegí otro horario.`);
  const { nombre: sede, timezone } = otro.reserva.sede;
  throw new DatosInvalidos(`Ya tenés un turno de ${otro.servicio.nombre} el ${cuando(otro.inicio, timezone)} en ${sede}, y se superpone con ${nuevo.servicio.nombre}. Esos servicios no se pueden hacer a la vez: elegí otro horario.`);
}

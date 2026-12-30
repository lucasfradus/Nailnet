"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { aHora, aLocal } from "@nailnet/domain/agenda";
import { DatosInvalidos } from "@nailnet/database/access";
import { catalogoSede } from "@nailnet/database/catalogo";
import { listarProfesionales } from "@nailnet/database/profesionales";
import { cambiarServicio, cancelarReserva, marcarVieneConOtra, quitarServicio, resumenReserva, sumarAReserva } from "@nailnet/database/reservas";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

// «Sumar servicio» y «Cambiar servicio» en un turno reservado (doc 49): desde la agenda y desde Reservas web. Acciones delgadas:
// actor y organización salen de la sesión; el repositorio vuelve a autorizar y valida bajo lock.

export type OpcionesSumar = {
  error?: string;
  /** Los servicios del turno, para elegir con cuál va «a la vez». */
  items?: { id: string; servicio: string; inicio: string }[];
  /** Hora en que empezaría «a continuación». */
  continuacion?: string;
  servicios?: { id: string; nombre: string; categoria?: string; duracionMinutos?: number }[];
  profesionales?: { id: string; nombre: string }[];
};

const errorDe = (e: unknown) => {
  if (e instanceof AccesoDenegado) return "No tenés permiso para esa operación";
  if (e instanceof DatosInvalidos) return e.message;
  throw e;
};

export async function accionOpcionesSumar(reservaId: string): Promise<OpcionesSumar> {
  try {
    const { sesion, organizacion, sedes } = await requerirOrganizacion();
    const actor = sesion.usuario.id;
    const r = await resumenReserva(db(), actor, organizacion.id, reservaId);
    if (r.estado !== "CONFIRMADA" || r.iniciadaEn) return { error: "Solo se suma un servicio a un turno confirmado que todavía no empezó" };
    const tz = sedes.find(s => s.id === r.sedeId)?.timezone;
    if (!tz) throw new AccesoDenegado();
    const hora = (d: Date) => aHora(aLocal(d, tz).minutos);
    const [catalogo, profesionales] = await Promise.all([
      catalogoSede(db(), actor, organizacion.id, r.sedeId),
      listarProfesionales(db(), actor, organizacion.id, { sedeId: r.sedeId }),
    ]);
    return {
      items: r.items.map(i => ({ id: i.itemId, servicio: i.servicio, inicio: hora(i.inicio) })),
      continuacion: hora(new Date(Math.max(...r.items.map(i => i.fin.getTime())))),
      servicios: catalogo.servicios.filter(s => s.efectivo.habilitado).map(s => ({ id: s.id, nombre: s.nombre, categoria: s.categoria, duracionMinutos: s.efectivo.duracionMinutos })),
      profesionales: profesionales.filter(p => p.activo).map(p => ({ id: p.id, nombre: `${p.nombre} ${p.apellido ?? ""}`.trim() })),
    };
  } catch (e) { return { error: errorDe(e) }; }
}

export async function accionSumarAReserva(datos: { reservaId: string; servicioId: string; profesionalId: string; aLaVezDe: string }): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await sumarAReserva(db(), sesion.usuario.id, organizacion.id, { reservaId: datos.reservaId, servicioId: datos.servicioId, profesionalId: datos.profesionalId || null, aLaVezDe: datos.aLaVezDe || null });
  } catch (e) { return { error: errorDe(e) }; }
  for (const ruta of ["/agenda", "/reservas-web", "/recepcion"]) revalidatePath(ruta);
  return { ok: "Servicio sumado al turno" };
}

/** «Cambiar servicio» (doc 49): mismo horario, otro servicio (la clienta se equivocó al reservar). */
export async function accionCambiarServicio(datos: { itemId: string; servicioId: string; profesionalId: string }): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await cambiarServicio(db(), sesion.usuario.id, organizacion.id, { itemId: datos.itemId, servicioId: datos.servicioId, profesionalId: datos.profesionalId || null });
  } catch (e) { return { error: errorDe(e) }; }
  for (const ruta of ["/agenda", "/reservas-web", "/recepcion"]) revalidatePath(ruta);
  return { ok: "Servicio cambiado" };
}

/** «Quitar servicio» (doc 54): saca un servicio de un turno con varios; lo demás queda en su horario. */
export async function accionQuitarServicio(datos: { itemId: string; motivo: string }): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await quitarServicio(db(), sesion.usuario.id, organizacion.id, datos);
  } catch (e) { return { error: errorDe(e) }; }
  for (const ruta of ["/agenda", "/reservas-web", "/recepcion"]) revalidatePath(ruta);
  return { ok: "Servicio quitado del turno" };
}

/** «Viene con otra persona» (doc 64): se marca y se desmarca en cualquier turno que no esté cancelado o vencido. */
export async function accionVieneConOtra(reservaId: string, vieneConOtra: boolean): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await marcarVieneConOtra(db(), sesion.usuario.id, organizacion.id, reservaId, vieneConOtra === true);
  } catch (e) { return { error: errorDe(e) }; }
  for (const ruta of ["/agenda", "/recepcion"]) revalidatePath(ruta);
  return { ok: vieneConOtra ? "Marcado: viene con otra persona" : "Quitada la marca" };
}

/** «Cancelar turno» desde Reservas web (doc 54): el mismo `cancelarReserva` de la Agenda, con motivo. */
export async function accionCancelarTurno(datos: { reservaId: string; motivo: string }): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await cancelarReserva(db(), sesion.usuario.id, organizacion.id, datos.reservaId, datos.motivo);
  } catch (e) { return { error: errorDe(e) }; }
  for (const ruta of ["/agenda", "/reservas-web", "/recepcion"]) revalidatePath(ruta);
  return { ok: "Turno cancelado: el horario queda libre. Si hubo seña, la devolución es manual por ahora." };
}

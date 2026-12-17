"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { cambiarProfesional, opcionesCambioProfesional } from "@nailnet/database/reservas";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

// «Cambiar profesional» (doc 43): desde la agenda (botón y arrastre) y desde Reservas web. Acciones delgadas:
// actor y organización salen de la sesión; el repositorio vuelve a autorizar el turno y la profesional.

export type OpcionesCambio = { error?: string; actual?: string; opciones?: { id: string; nombre: string; libre: boolean }[] };

export async function accionOpcionesCambio(itemId: string): Promise<OpcionesCambio> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    const r = await opcionesCambioProfesional(db(), sesion.usuario.id, organizacion.id, itemId);
    return { actual: r.actual.nombre, opciones: r.opciones };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

export async function accionCambiarProfesional(itemId: string, profesionalId: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await cambiarProfesional(db(), sesion.usuario.id, organizacion.id, { itemId, profesionalId });
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
  for (const ruta of ["/agenda", "/reservas-web", "/recepcion"]) revalidatePath(ruta);
  return { ok: "Profesional cambiada" };
}

"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { desvincularUsuarioProfesional, eliminarReglaComision, guardarReglaComision, vincularUsuarioProfesional } from "@nailnet/database/comisiones";
import { anularLiquidacion, cerrarLiquidacion, pagarLiquidacion } from "@nailnet/database/liquidaciones";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

// L01 (doc 33). Acciones delgadas: actor y organización salen de la sesión validada; los IDs del formulario
// solo indican el objetivo y el repositorio vuelve a autorizarlos contra el alcance.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

async function ejecutar(fn: (actorId: string, organizacionId: string) => Promise<unknown>, exito: string, profesionalId: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await fn(sesion.usuario.id, organizacion.id);
    revalidatePath(`/profesionales/${profesionalId}`);
    revalidatePath("/comisiones", "layout");
    return { ok: exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

export async function accionGuardarRegla(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => guardarReglaComision(db(), actor, org, profesionalId, { objetivo: texto(form, "objetivo"), porcentaje: texto(form, "porcentaje") }), "Comisión guardada", profesionalId);
}

export async function accionEliminarRegla(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => eliminarReglaComision(db(), actor, org, texto(form, "reglaId")), "Regla quitada", profesionalId);
}

export async function accionVincularUsuario(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => vincularUsuarioProfesional(db(), actor, org, profesionalId, texto(form, "email")), "Acceso creado. Generá la invitación desde su usuario para que elija la contraseña.", profesionalId);
}

// ─── Liquidaciones (etapa 2) ───────────────────────────────────────────────────

/** Cierra la liquidación del período y lleva a su detalle (donde se paga). */
export async function accionCerrarLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  let id = "";
  const r = await ejecutar(async (actor, org) => { id = (await cerrarLiquidacion(db(), actor, org, { sedeId: texto(form, "sedeId"), profesionalId, desde: texto(form, "desde"), hasta: texto(form, "hasta") })).id; }, "Liquidación cerrada", profesionalId);
  if (r?.error) return r;
  redirect(`/comisiones/liquidaciones/${id}`);
}

export async function accionPagarLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  const medioPago = texto(form, "medioPago");
  return ejecutar((actor, org) => pagarLiquidacion(db(), actor, org, texto(form, "liquidacionId"), { medioPago, desdeCaja: medioPago === "EFECTIVO" ? form.get("desdeCaja") === "si" : undefined }),
    "Liquidación pagada: el gasto quedó registrado en la sede", texto(form, "profesionalId"));
}

export async function accionAnularLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => anularLiquidacion(db(), actor, org, texto(form, "liquidacionId"), texto(form, "motivo")), "Liquidación anulada: sus servicios se pueden volver a liquidar", texto(form, "profesionalId"));
}

export async function accionDesvincularUsuario(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => desvincularUsuarioProfesional(db(), actor, org, profesionalId), "Acceso quitado", profesionalId);
}

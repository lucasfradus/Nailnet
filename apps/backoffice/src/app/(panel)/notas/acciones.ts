"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { enviarNotaStaff } from "@nailnet/database/notas-staff";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

// Notas del staff (doc 63). Acción delgada: quién escribe sale de la sesión; el repositorio valida que trabaje en la sede.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

export async function accionEnviarNota(_: Estado, form: FormData): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await enviarNotaStaff(db(), sesion.usuario.id, organizacion.id, { sedeId: texto(form, "sedeId"), texto: texto(form, "texto") });
    revalidatePath("/", "layout");
    return { ok: "Nota enviada a la administración" };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

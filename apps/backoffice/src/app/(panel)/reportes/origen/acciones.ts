"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { guardarReservasMeta } from "@nailnet/database/origen-reserva";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

/** El número que muestra Meta para una campaña y un período. El repositorio vuelve a autorizar la sede. */
export async function accionReservasMeta(_: Estado, form: FormData): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    const reservas = texto(form, "reservas");
    await guardarReservasMeta(db(), sesion.usuario.id, organizacion.id, {
      sedeId: texto(form, "sedeId"), campana: texto(form, "campana"), nombre: texto(form, "nombre"), desde: texto(form, "desde"), hasta: texto(form, "hasta"), reservas,
    });
    revalidatePath("/reportes/origen");
    return { ok: reservas.trim() ? "Guardado" : "Borrado" };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

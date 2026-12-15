"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { marcarAvisosWebVistos } from "@nailnet/database/avisos-web";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";

// Reservas web (doc 41). Acción delgada: actor y organización salen de la sesión; sede e ids solo indican
// el objetivo y el repositorio vuelve a autorizarlos (sede del alcance, ids que sean avisos de esa sede).
export async function marcarAvisosVistos(form: FormData) {
  const { sesion, organizacion } = await requerirOrganizacion();
  const sedeId = form.get("sedeId");
  if (typeof sedeId !== "string") return;
  const ids = form.getAll("id").filter((x): x is string => typeof x === "string");
  try {
    await marcarAvisosWebVistos(db(), sesion.usuario.id, organizacion.id, sedeId, form.get("todos") === "1" ? "todos" : ids);
  } catch (e) {
    if (e instanceof AccesoDenegado) return;
    throw e;
  }
  // El contador del lateral también cambia.
  revalidatePath("/", "layout");
}

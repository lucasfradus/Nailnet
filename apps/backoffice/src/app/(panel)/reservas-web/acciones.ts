"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { marcarAvisosWebVistos } from "@nailnet/database/avisos-web";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";

// Reservas web (doc 41). Acciones delgadas: actor y organización salen de la sesión; sede e ids solo indican
// el objetivo y el repositorio vuelve a autorizarlos (sede del alcance, ids que sean avisos de esa sede).

async function marcar(sedeId: unknown, ids: string[] | "todos") {
  const { sesion, organizacion } = await requerirOrganizacion();
  if (typeof sedeId !== "string") return;
  try {
    await marcarAvisosWebVistos(db(), sesion.usuario.id, organizacion.id, sedeId, ids);
  } catch (e) {
    if (e instanceof AccesoDenegado) return;
    throw e;
  }
  // El contador del lateral también cambia.
  revalidatePath("/", "layout");
}

export async function marcarAvisosVistos(form: FormData) {
  const ids = form.getAll("id").filter((x): x is string => typeof x === "string");
  await marcar(form.get("sedeId"), form.get("todos") === "1" ? "todos" : ids);
}

/**
 * Doc 48: atender una reserva la da por vista (escribirle por WhatsApp, cambiarle la profesional). La pantalla
 * la pasa ya ligada a la sede y a los avisos de esa fila: `marcarVistosAlAtender.bind(null, sedeId, ids)`.
 */
export async function marcarVistosAlAtender(sedeId: string, ids: string[]) {
  if (!Array.isArray(ids) || !ids.every(x => typeof x === "string") || !ids.length) return;
  await marcar(sedeId, ids);
}

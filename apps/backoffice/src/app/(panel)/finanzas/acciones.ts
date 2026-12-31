"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { crearPrevisto, pagarPrevisto, quitarPrevisto } from "@nailnet/database/finanzas";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

// Acciones delgadas: el repositorio vuelve a autorizar la sede de cada gasto previsto.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };
async function ejecutar(fn: (actorId: string, organizacionId: string) => Promise<unknown>, exito: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await fn(sesion.usuario.id, organizacion.id);
    for (const ruta of ["/finanzas", "/gastos", "/caja", "/cajas"]) revalidatePath(ruta, "layout");
    return { ok: exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}
export async function accionCrearPrevisto(_: Estado, f: FormData) {
  return ejecutar((actor, org) => crearPrevisto(db(), actor, org, { sedeId: texto(f, "sedeId"), categoriaId: texto(f, "categoriaId"), fecha: texto(f, "fecha"), monto: texto(f, "monto"), descripcion: texto(f, "descripcion"), meses: texto(f, "meses") }), "Gasto previsto agregado");
}
export async function accionPagarPrevisto(_: Estado, f: FormData) {
  return ejecutar((actor, org) => pagarPrevisto(db(), actor, org, texto(f, "previstoId"), { monto: texto(f, "monto"), medioPago: texto(f, "medioPago"), cuentaId: texto(f, "cuentaId") || null, comprobante: texto(f, "comprobante") }), "Pago registrado en Gastos");
}
export async function accionQuitarPrevisto(_: Estado, f: FormData) {
  return ejecutar((actor, org) => quitarPrevisto(db(), actor, org, texto(f, "previstoId")), "Gasto previsto quitado");
}

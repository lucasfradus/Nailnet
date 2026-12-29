"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { anularEntregaUniforme, darDeBajaUniforme, entregarUniforme, guardarPrenda } from "@nailnet/database/uniformes";
import type { Estado } from "@/components/formulario";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";

// Uniformes (doc 61). Acciones delgadas: actor y organización salen de la sesión; el repositorio vuelve a autorizar.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };
const lista = (f: FormData, k: string) => f.getAll(k).map(v => typeof v === "string" ? v : "");

async function ejecutar(fn: (actorId: string, organizacionId: string) => Promise<unknown>, exito: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await fn(sesion.usuario.id, organizacion.id);
    // Se ve en la ficha, en Uniformes, en Stock, en el recibo y en el inicio de la persona.
    revalidatePath("/", "layout");
    return { ok: exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

export async function accionEntregarUniforme(_: Estado, form: FormData): Promise<Estado> {
  const talles = lista(form, "talle"), cantidades = lista(form, "cantidad"), anterior = texto(form, "clase") === "anterior";
  return ejecutar((actor, org) => entregarUniforme(db(), actor, org, {
    id: texto(form, "id"), sedeId: texto(form, "sedeId"), profesionalId: texto(form, "profesionalId"), fecha: texto(form, "fecha"), nota: texto(form, "nota"), anterior,
    prendas: lista(form, "prenda").map((prenda, i) => ({ prenda, talle: talles[i] ?? "", cantidad: cantidades[i] ?? "" })),
  }), anterior ? "Quedó cargado, sin descontar stock. Falta que firme el recibo" : "Entrega registrada. Falta que firme el recibo");
}

export async function accionBajaUniforme(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => darDeBajaUniforme(db(), actor, org, texto(form, "itemId"), {
    id: texto(form, "id"), tipo: texto(form, "tipo"), cantidad: texto(form, "cantidad"), fecha: texto(form, "fecha"), motivo: texto(form, "motivo"),
  }), "Quedó registrado");
}

export async function accionAnularEntrega(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => anularEntregaUniforme(db(), actor, org, texto(form, "entregaId"), texto(form, "motivo")), "Entrega anulada");
}

export async function accionGuardarPrenda(_: Estado, form: FormData): Promise<Estado> {
  const id = texto(form, "prendaId");
  return ejecutar((actor, org) => guardarPrenda(db(), actor, org, {
    nombre: texto(form, "nombre"), porJuego: texto(form, "porJuego"), nuevos: texto(form, "nuevos"), mostrados: lista(form, "mostrado"), marcados: lista(form, "talle"),
  }, id || undefined), id ? "Guardado" : "Prenda creada");
}

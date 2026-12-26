"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { acreditarReciboPapel, firmarRecibo, observarRecibo } from "@nailnet/database/recibos-staff";
import type { Estado } from "@/components/formulario";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { ipCliente } from "@/lib/sesion";

const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

async function ejecutar(fn: (actorId: string, organizacionId: string) => Promise<unknown>, exito: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await fn(sesion.usuario.id, organizacion.id);
    // El estado del recibo se ve en el inicio, en Comisiones, en la liquidación y en el recibo.
    revalidatePath("/", "layout");
    return { ok: exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

/** Doc 60: la persona firma su recibo. Guarda IP y navegador como evidencia, igual que el consentimiento. */
export async function accionFirmarRecibo(_: Estado, form: FormData): Promise<Estado> {
  const ip = await ipCliente(), userAgent = (await headers()).get("user-agent");
  return ejecutar((actor, org) => firmarRecibo(db(), actor, org, texto(form, "reciboId"), { firma: texto(form, "firma"), dni: texto(form, "dni") || null, ip, userAgent }), "Recibo firmado");
}

export async function accionObservarRecibo(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => observarRecibo(db(), actor, org, texto(form, "reciboId"), { tipo: texto(form, "tipo"), comentario: texto(form, "comentario") }), "Listo: lo ven la administración y el dueño");
}

export async function accionAcreditarPapel(_: Estado, form: FormData): Promise<Estado> {
  const foto = form.get("foto");
  const datos = foto instanceof File && foto.size ? new Uint8Array(await foto.arrayBuffer()) : null;
  return ejecutar((actor, org) => acreditarReciboPapel(db(), actor, org, texto(form, "reciboId"), datos), "Quedó como firmado en papel");
}

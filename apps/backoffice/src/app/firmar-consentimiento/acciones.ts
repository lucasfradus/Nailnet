"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { consentimientoStaffPendiente, firmarConsentimientoStaff } from "@nailnet/database/consentimiento-staff";
import type { Estado } from "@/components/formulario";
import { organizacionElegida, RUTA_FIRMAR_CONSENTIMIENTO } from "@/lib/contexto";
import { db } from "@/lib/db";
import { ipCliente, requerirSesion } from "@/lib/sesion";

const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

/** Doc 47: la persona del staff firma la versión que leyó y entra al panel. Guarda IP y navegador como evidencia. */
export async function firmarConsentimiento(_: Estado, form: FormData): Promise<Estado> {
  const sesion = await requerirSesion();
  const organizacion = await organizacionElegida(sesion.usuario.id);
  if (!organizacion) redirect("/");
  try {
    await firmarConsentimientoStaff(db(), sesion.usuario.id, organizacion.id, {
      versionId: texto(form, "versionId"), firma: texto(form, "firma"),
      ip: await ipCliente(), userAgent: (await headers()).get("user-agent"),
    });
  } catch (e) {
    if (e instanceof DatosInvalidos) {
      // Se publicó otra versión mientras leía: se recarga la pantalla con el texto nuevo.
      const vigente = await consentimientoStaffPendiente(db(), sesion.usuario.id, organizacion.id);
      if (vigente && vigente.id !== texto(form, "versionId")) redirect(RUTA_FIRMAR_CONSENTIMIENTO);
      return { error: e.message };
    }
    if (e instanceof AccesoDenegado) redirect("/");
    throw e;
  }
  redirect("/");
}

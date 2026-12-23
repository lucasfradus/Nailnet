"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { consentimientoStaffPendiente, firmarConsentimientoStaff } from "@nailnet/database/consentimiento-staff";
import { subirFotosDniPropias } from "@nailnet/database/fotos-dni";
import { archivosDni } from "@/lib/fotos-dni";
import { CAMPOS_FIRMANTE } from "@nailnet/domain/consentimiento-staff";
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
      // Doc 53: los datos que pide el texto; el servidor valida solo los que la versión vigente pide.
      firmante: Object.fromEntries(CAMPOS_FIRMANTE.map(c => [c, texto(form, `firmante_${c}`)])),
      fotosDni: await archivosDni(form),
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

/** Doc 56: quien ya firmó sube solo las fotos de su DNI y entra. */
export async function subirFotosDni(_: Estado, form: FormData): Promise<Estado> {
  const sesion = await requerirSesion();
  const organizacion = await organizacionElegida(sesion.usuario.id);
  if (!organizacion) redirect("/");
  try {
    await subirFotosDniPropias(db(), sesion.usuario.id, organizacion.id, await archivosDni(form));
  } catch (e) {
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
  redirect("/");
}

"use server";
import { redirect } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { ingresoStaffPendiente } from "@nailnet/database/consentimiento-staff";
import { emitirCodigo, respuestaAutorizacion, revisarSolicitud } from "@nailnet/database/oauth";
import { db } from "@/lib/db";
import { emisorOAuth } from "@/lib/oauth";
import { requerirSesion } from "@/lib/sesion";

const PARAMETROS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state"] as const;
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

/**
 * Permitir o cancelar la conexión con el asistente (Claude o ChatGPT). El usuario sale de la sesión del panel; la solicitud se
 * vuelve a validar entera (el formulario la trae de vuelta) y la organización elegida se valida al emitir.
 */
export async function decidirConexion(form: FormData) {
  const sesion = await requerirSesion();
  const params: Record<string, string> = {};
  for (const k of PARAMETROS) if (texto(form, k)) params[k] = texto(form, k);
  const revision = await revisarSolicitud(db(), params, emisorOAuth());
  if (!revision.ok) redirect(revision.redirigir ?? `/conectar?${new URLSearchParams(params)}`);
  const { solicitud } = revision;
  const volver = (p: Record<string, string>) => respuestaAutorizacion(solicitud.redirectUri, { ...p, state: solicitud.state, iss: emisorOAuth() });
  if (texto(form, "decision") !== "permitir") redirect(volver({ error: "access_denied", error_description: "La persona canceló la conexión" }));

  let code: string;
  try {
    // Doc 47: con el consentimiento del staff sin firmar no se emite la conexión (la pantalla ya lo avisa).
    if (await ingresoStaffPendiente(db(), sesion.usuario.id, texto(form, "organizacionId"))) {
      redirect(volver({ error: "access_denied", error_description: "Falta firmar el consentimiento o subir las fotos del DNI en NailNet" }));
    }
    code = await emitirCodigo(db(), { usuarioId: sesion.usuario.id, organizacionId: texto(form, "organizacionId"), solicitud });
  } catch (e) {
    if (e instanceof AccesoDenegado) redirect(volver({ error: "access_denied", error_description: "Sin acceso a esa organización" }));
    throw e;
  }
  redirect(volver({ code }));
}

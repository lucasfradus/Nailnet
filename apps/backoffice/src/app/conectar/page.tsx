import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { resumenAcceso } from "@nailnet/database/auth";
import { asistenteDeRedirect, revisarSolicitud } from "@nailnet/database/oauth";
import { TarjetaAcceso } from "../acceso/tarjeta";
import { ingresoStaffPendiente } from "@nailnet/database/consentimiento-staff";
import { COOKIE_ORGANIZACION, RUTA_FIRMAR_CONSENTIMIENTO } from "@/lib/contexto";
import { db } from "@/lib/db";
import { emisorOAuth } from "@/lib/oauth";
import { sesionActual } from "@/lib/sesion";
import { decidirConexion } from "./acciones";

// Pantalla de autorización del conector MCP (D24, doc 38): la abre Claude o ChatGPT al conectar NailNet.
export const metadata: Metadata = { title: "Conectar asistente · Sicurella", referrer: "no-referrer" };

const PARAMETROS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state"] as const;

function NoSePuede({ mensaje }: { mensaje: string }) {
  return <TarjetaAcceso titulo="No se puede conectar">
    <p className="alerta error" role="alert">{mensaje}</p>
    <p>Volvé a Claude o a ChatGPT y empezá la conexión de nuevo.</p>
  </TarjetaAcceso>;
}

export default async function Conectar({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const crudos = await searchParams;
  const params: Record<string, string> = {};
  for (const k of PARAMETROS) { const v = crudos[k]; if (typeof v === "string" && v) params[k] = v; }
  const revision = await revisarSolicitud(db(), params, emisorOAuth());
  if (!revision.ok) {
    if (revision.redirigir) redirect(revision.redirigir);
    return <NoSePuede mensaje={revision.error} />;
  }
  const { solicitud } = revision;
  // Lo que viaja en el formulario (y en el regreso desde el ingreso) es la solicitud ya validada.
  const campos: Record<string, string> = {
    client_id: solicitud.cliente.id, redirect_uri: solicitud.redirectUri, response_type: "code",
    code_challenge: solicitud.codeChallenge, code_challenge_method: "S256", ...(solicitud.state ? { state: solicitud.state } : {}),
  };

  const sesion = await sesionActual();
  if (!sesion) redirect(`/login?siguiente=${encodeURIComponent(`/conectar?${new URLSearchParams(campos)}`)}`);
  const membresias = await resumenAcceso(db(), sesion.usuario.id);
  if (!membresias.length) return <NoSePuede mensaje="Tu usuario no tiene acceso a ninguna organización." />;
  const preferida = (await cookies()).get(COOKIE_ORGANIZACION)?.value;
  const elegida = (membresias.find(m => m.organizacion.id === preferida) ?? membresias[0]!).organizacion;

  const asistente = asistenteDeRedirect(solicitud.redirectUri);
  // Doc 47: el staff conecta el asistente después de firmar el consentimiento.
  if (await ingresoStaffPendiente(db(), sesion.usuario.id, elegida.id)) return <TarjetaAcceso titulo={`Conectar con ${asistente}`}>
    <p className="alerta" role="alert">Antes de conectar el asistente tenés que completar tu ingreso: firmar el consentimiento del staff y subir las fotos de tu DNI.</p>
    <p><a className="boton" href={RUTA_FIRMAR_CONSENTIMIENTO}>Completar mi ingreso</a></p>
    <p>Después volvé a {asistente} y empezá la conexión de nuevo.</p>
  </TarjetaAcceso>;
  return <TarjetaAcceso titulo={`Conectar con ${asistente}`}>
    <p><strong>{solicitud.cliente.nombre}</strong> pide acceso a NailNet con tu usuario: {sesion.usuario.nombre} ({sesion.usuario.email}).</p>
    <form action={decidirConexion} className="formulario">
      {Object.entries(campos).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {membresias.length > 1
        ? <label>Organización<select name="organizacionId" defaultValue={elegida.id}>
          {membresias.map(m => <option key={m.organizacion.id} value={m.organizacion.id}>{m.organizacion.nombre}</option>)}
        </select></label>
        : <input type="hidden" name="organizacionId" value={elegida.id} />}
      <div>
        <p>{asistente} va a poder:</p>
        <ul>
          <li>Ver tu rol, tus sedes y qué podés hacer en el sistema.</li>
        </ul>
        <p className="ayuda">{asistente} usa tus mismos permisos: no puede hacer nada que vos no puedas hacer desde el panel, y nunca cobra, toca la caja ni mueve dinero. Podés desconectarlo cuando quieras desde Mi cuenta.</p>
      </div>
      <div className="en-linea">
        <button name="decision" value="permitir">Permitir</button>
        <button name="decision" value="cancelar" className="secundario">Cancelar</button>
      </div>
    </form>
  </TarjetaAcceso>;
}

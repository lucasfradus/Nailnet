import type { Metadata } from "next";
import Link from "next/link";
import { misFirmasStaff } from "@nailnet/database/consentimiento-staff";
import { datosCuenta } from "@nailnet/database/cuenta";
import { organizacionElegida } from "@/lib/contexto";
import { conexionesClaude } from "@nailnet/database/oauth";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirSesion } from "@/lib/sesion";
import { fechaHora } from "@/lib/etiquetas";
import { urlMcp } from "@/lib/oauth";
import { accionCerrarOtrasSesiones, accionDesconectarClaude, accionMiEmail, accionMiNombre, accionMiPassword } from "./acciones";

export const metadata: Metadata = { title: "Mi cuenta · Sicurella", referrer: "no-referrer" };

export default async function MiCuenta() {
  const sesion = await requerirSesion();
  const [cuenta, conexiones] = await Promise.all([datosCuenta(db(), sesion.usuario.id, sesion.sesionId), conexionesClaude(db(), sesion.usuario.id)]);
  // Doc 47: el consentimiento del staff que firmó, para releerlo o imprimirlo.
  const organizacion = await organizacionElegida(sesion.usuario.id);
  const firmas = organizacion ? (await misFirmasStaff(db(), sesion.usuario.id, organizacion.id)).firmas : [];

  return <section className="panel ficha-form">
    <p className="eyebrow">CONFIGURACIÓN</p><h1>Mi cuenta</h1>
    <p className="intro">{cuenta.email}</p>

    <h2 className="subtitulo">Nombre</h2>
    <Formulario accion={accionMiNombre} boton="Guardar nombre">
      <label>Nombre y apellido<input name="nombre" defaultValue={cuenta.nombre} required maxLength={120} autoComplete="name" /></label>
    </Formulario>

    <h2 className="subtitulo">Contraseña</h2>
    {/* La fecha va al final: «12:06 p. m.» ya termina en punto. */}
    <p className="ayuda">Al cambiarla se cierran tus sesiones en otros dispositivos y se desconectan Claude y ChatGPT.{cuenta.passwordActualizadaEn && ` Último cambio: ${fechaHora(cuenta.passwordActualizadaEn)}`}</p>
    <Formulario accion={accionMiPassword} boton="Cambiar contraseña">
      <label>Contraseña actual<input name="actual" type="password" autoComplete="current-password" required maxLength={128} /></label>
      <label>Nueva contraseña<input name="nueva" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
      <label>Repetir nueva contraseña<input name="confirmacion" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
      <small className="ayuda">Mínimo 12 caracteres. Una frase fácil de recordar funciona bien.</small>
    </Formulario>

    <h2 className="subtitulo">Email de ingreso</h2>
    <p className="ayuda">Es con el que entrás al sistema y donde te llegan los enlaces para recuperar el acceso. Para cambiarlo, confirmá tu contraseña.</p>
    <Formulario accion={accionMiEmail} boton="Cambiar email">
      <label>Nuevo email<input name="email" type="email" defaultValue={cuenta.email} required maxLength={254} autoComplete="email" /></label>
      <label>Contraseña actual<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
    </Formulario>

    <h2 className="subtitulo">Sesiones</h2>
    <p className="ayuda">{cuenta.otrasSesiones ? `Tenés ${cuenta.otrasSesiones === 1 ? "1 sesión abierta" : `${cuenta.otrasSesiones} sesiones abiertas`} en otros dispositivos.` : "Solo tenés abierta esta sesión."} Si dejaste la cuenta abierta en una compu compartida, cerralas desde acá.</p>
    {cuenta.otrasSesiones > 0 && <Formulario accion={accionCerrarOtrasSesiones} boton="Cerrar las demás sesiones" className="en-linea" secundario
      confirmar="¿Cerrar tus sesiones en todos los demás dispositivos? Esta sigue abierta." />}

    {firmas.length > 0 && <>
      <h2 className="subtitulo">Consentimiento firmado</h2>
      <ul className="lista-simple">{firmas.map(f => <li key={f.id}>
        {f.titulo} · versión {f.version} · {fechaHora(f.fecha)}{f.anulada && " · anulada"} · <Link href={`/firmas-staff/${f.id}`}>ver o imprimir</Link>
      </li>)}</ul>
    </>}

    {/* D24, doc 38: conector MCP. Cada conexión es una autorización dada desde la pantalla /conectar (Claude o ChatGPT). */}
    <h2 className="subtitulo">Conexiones con asistentes</h2>
    <p className="ayuda">Podés usar NailNet desde Claude o ChatGPT (web, escritorio o celular) agregando un conector con la dirección <code>{urlMcp()}</code>. El asistente usa tus mismos permisos y nunca mueve dinero. Al cambiar tu contraseña o tu email se desconecta.</p>
    {conexiones.length
      ? <ul className="lista">{conexiones.map(c => <li key={c.familia}>
        <strong>{c.cliente}</strong> · {c.organizacion}
        <p className="ayuda">{c.desde && `Conectado el ${fechaHora(c.desde)}. `}{c.ultimoUso ? `Último uso: ${fechaHora(c.ultimoUso)}.` : "Todavía no se usó."}</p>
        <Formulario accion={accionDesconectarClaude} boton="Desconectar" className="en-linea" secundario
          confirmar={`¿Desconectar ${c.cliente}? Deja de tener acceso hasta que lo vuelvas a conectar.`}>
          <input type="hidden" name="familia" value={c.familia} />
        </Formulario>
      </li>)}</ul>
      : <p className="ayuda">No tenés ninguna conexión activa.</p>}
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { capacidadesAsistente } from "@nailnet/database/mcp";
import { contextoPanel } from "@/lib/contexto";
import { db } from "@/lib/db";
import { urlMcp } from "@/lib/oauth";
import { CopiarDireccion } from "./copiar";

export const metadata: Metadata = { title: "Asistente · Sicurella" };

/**
 * Conector MCP (doc 38): cómo conectar Claude o ChatGPT y qué puede hacer con el rol de quien mira. Lo que puede y lo
 * que no sale de las tools que el conector le lista a este usuario (`capacidadesAsistente`), no de texto fijo.
 */
export default async function Asistente() {
  const { sesion, organizacion, puede } = await contextoPanel();
  if (!organizacion || !puede.usarAsistente) notFound();
  const c = await capacidadesAsistente(db(), sesion.usuario.id, organizacion.id);

  return <section className="panel ficha-form">
    <p className="eyebrow">{organizacion.nombre}</p><h1>Asistente</h1>
    <p className="intro">Podés usar el sistema desde Claude o desde ChatGPT (en la web, la app de escritorio o el celular): le preguntás con tus palabras y responde con el manual y con los datos de tus sedes. Usa tus mismos permisos: no puede hacer nada que vos no puedas hacer desde el panel.</p>

    <h2 className="subtitulo">Cómo conectarlo</h2>
    <p className="ayuda">Esta es la dirección del conector:</p>
    <CopiarDireccion valor={urlMcp()} />
    <h3>Desde Claude</h3>
    <ol className="asistente-pasos">
      <li>En <a href="https://claude.ai" target="_blank" rel="noopener noreferrer">claude.ai</a> andá a <strong>Configuración › Conectores</strong>.</li>
      <li>Tocá <strong>Agregar conector personalizado</strong>, poné de nombre <strong>Sicurella</strong> y pegá la dirección de arriba.</li>
      <li>Tocá <strong>Conectar</strong>. Se abre la pantalla <strong>Conectar con Claude</strong> del sistema (si no tenés la sesión abierta, primero te pide ingresar).</li>
      <li>Revisá con qué usuario se conecta, elegí la organización si tenés más de una y tocá <strong>Permitir</strong>.</li>
    </ol>
    <h3>Desde ChatGPT</h3>
    <ol className="asistente-pasos">
      <li>En <a href="https://chatgpt.com" target="_blank" rel="noopener noreferrer">chatgpt.com</a> andá a <strong>Configuración › Apps y conectores › Configuración avanzada</strong> y activá el <strong>modo desarrollador</strong>.</li>
      <li>Volvé a <strong>Apps y conectores</strong> y tocá <strong>Crear</strong>. Poné de nombre <strong>Sicurella</strong>, pegá la dirección de arriba y elegí autenticación <strong>OAuth</strong>.</li>
      <li>Al crearlo se abre la pantalla <strong>Conectar con ChatGPT</strong> del sistema: revisá el usuario, elegí la organización y tocá <strong>Permitir</strong>.</li>
    </ol>
    <p className="ayuda">Queda conectado también en la app de escritorio y en el celular, con la misma cuenta. En ChatGPT, los conectores propios dependen del plan: si no ves la opción, en planes de empresa la habilita quien administra la cuenta.</p>

    <h2 className="subtitulo">Qué puede hacer con tu rol</h2>
    <ul className="asistente-lista">{c.puede.map(t => <li key={t}>{t}</li>)}</ul>
    {c.cambia && <p className="ayuda">Antes de cambiar algo, el asistente te pregunta: leé lo que va a hacer antes de aceptar. Si un cambio pisa turnos tomados, el sistema no lo hace.</p>}

    <h2 className="subtitulo">Qué no puede hacer</h2>
    <ul className="asistente-lista">{c.noPuedeNadie.map(t => <li key={t}>{t}</li>)}</ul>
    <p className="ayuda">Esto queda afuera a propósito, para todos: se hace desde el panel.</p>
    {c.noPuedeTuRol.length > 0 && <>
      <p className="ayuda asistente-rol">Con tu rol, tampoco:</p>
      <ul className="asistente-lista">{c.noPuedeTuRol.map(t => <li key={t}>{t}</li>)}</ul>
    </>}

    <h2 className="subtitulo">Preguntas para probar</h2>
    <ul className="asistente-ejemplos">{c.ejemplos.map(q => <li key={q}>{q}</li>)}</ul>

    <h2 className="subtitulo">Ver o cortar la conexión</h2>
    <p className="ayuda">En <Link href="/cuenta">Mi cuenta › Conexiones con asistentes</Link> ves cuándo lo conectaste y cuándo se usó por última vez, y lo desconectás. Deja de funcionar en el momento. Cambiar tu contraseña o tu email también lo desconecta.</p>
  </section>;
}

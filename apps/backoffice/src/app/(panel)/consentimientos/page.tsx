import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { consentimientosVigentes } from "@nailnet/database/clientes";
import { resumenConsentimientoStaff } from "@nailnet/database/consentimiento-staff";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { fechaHora } from "@/lib/etiquetas";
import { accionPublicarConsentimiento, accionPublicarConsentimientoStaff } from "../acciones";

export const metadata: Metadata = { title: "Consentimientos · Sicurella" };
const TIPOS = { PRACTICA: "Práctica", TERMINOS: "Términos", MARKETING: "Comunicaciones" } as const;

export default async function Consentimientos() {
  const { organizacion, puede, sesion } = await requerirOrganizacion();
  if (!puede.administrarConsentimientos) notFound();
  const [vigentes, staff] = await Promise.all([
    consentimientosVigentes(db(), organizacion.id),
    resumenConsentimientoStaff(db(), sesion.usuario.id, organizacion.id),
  ]);
  return <section className="panel">
    <p className="eyebrow">ORGANIZACIÓN</p><h1>Consentimientos</h1>
    <ConsentimientoStaff resumen={staff} />
    <h2 className="subtitulo">De clientas</h2>
    <p className="intro">Los textos son globales para la organización. Publicar un cambio crea una versión nueva: quienes aceptaron la anterior deberán aceptar otra vez. Las versiones publicadas no se editan ni se borran.</p>
    <div className="tabla">{vigentes.map(v => <article key={v.id} className="fila">
      <div className="fila-cabecera"><h2>{v.titulo}</h2><span className="tag">{TIPOS[v.tipo]} · v{v.version}</span></div>
      <p>Clave: {v.clave}</p>
      <details><summary>Texto y nueva versión</summary>
        <p className="texto-legal">{v.texto}</p>
        <Formulario accion={accionPublicarConsentimiento} boton="Publicar nueva versión" confirmar="Quienes aceptaron la versión actual deberán aceptar la nueva. ¿Publicar?">
          <input type="hidden" name="tipo" value={v.tipo} /><input type="hidden" name="clave" value={v.clave} />
          <label>Título<input name="titulo" defaultValue={v.titulo} required maxLength={120} /></label>
          <label>Texto<textarea name="texto" defaultValue={v.texto} required minLength={20} maxLength={20000} rows={8} /></label>
        </Formulario>
      </details>
    </article>)}</div>
    <h2 className="subtitulo">Nuevo consentimiento de clientas</h2>
    <Formulario accion={accionPublicarConsentimiento} boton="Publicar">
      <div className="grilla">
        <label>Tipo<select name="tipo"><option value="PRACTICA">Práctica</option><option value="TERMINOS">Términos</option><option value="MARKETING">Comunicaciones</option></select></label>
        <label>Clave<input name="clave" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={60} placeholder="depilacion-laser" /></label>
        <label>Título<input name="titulo" required maxLength={120} /></label>
      </div>
      <label>Texto<textarea name="texto" required minLength={20} maxLength={20000} rows={8} /></label>
      <p className="ayuda">El texto de práctica debe revisarlo el responsable legal del negocio. Asociarlo a servicios llega con el catálogo (C02).</p>
    </Formulario>
  </section>;
}

/** Doc 47: el texto que firma el staff al entrar, quién firmó la versión vigente y el formulario para publicar otra. */
function ConsentimientoStaff({ resumen }: { resumen: Awaited<ReturnType<typeof resumenConsentimientoStaff>> }) {
  const { vigente, anteriores, staff } = resumen;
  const firmaron = staff.filter(s => s.firma).length;
  return <>
    <h2 className="subtitulo">Del staff</h2>
    <p className="intro">Quien tiene el rol Staff lo firma con el dedo la primera vez que entra, y otra vez cada vez que publicás una versión nueva. Hasta firmarlo no puede usar el sistema ni el asistente. Recepción y administración no lo firman.</p>
    {vigente ? <article className="fila">
      <div className="fila-cabecera"><h2>{vigente.titulo}</h2><span className="tag">v{vigente.version} · {fechaHora(vigente.publicadaEn)}</span></div>
      <p>Firmaron esta versión {firmaron} de {staff.length} {staff.length === 1 ? "persona" : "personas"} del staff.</p>
      {staff.length > 0 && <details><summary>Quién firmó</summary>
        <ul className="lista-simple">{staff.map(s => <li key={s.usuarioId}>
          {s.nombre} <span className="ayuda">({s.email})</span> · {s.firma
            ? <>firmó el {fechaHora(s.firma.fecha)} · <Link href={`/firmas-staff/${s.firma.id}`}>ver constancia</Link></>
            : <strong>todavía no firmó</strong>}
        </li>)}</ul>
      </details>}
      {anteriores.length > 0 && <p className="ayuda">Versiones anteriores: {anteriores.map(a => `v${a.version} (${fechaHora(a.publicadaEn)}, ${a.firmas} ${a.firmas === 1 ? "firma" : "firmas"})`).join(" · ")}</p>}
      <details><summary>Texto y nueva versión</summary>
        <p className="texto-legal">{vigente.texto}</p>
        <Formulario accion={accionPublicarConsentimientoStaff} boton="Publicar nueva versión" confirmar="Todo el staff va a tener que firmar la versión nueva antes de seguir usando el sistema. ¿Publicar?">
          <label>Título<input name="titulo" defaultValue={vigente.titulo} required maxLength={120} /></label>
          <label>Texto<textarea name="texto" defaultValue={vigente.texto} required minLength={20} maxLength={20000} rows={10} /></label>
          <p className="ayuda">Para pedirle datos a quien firma, escribí en el texto los marcadores <code>{"{{nombre}}"}</code>, <code>{"{{dni}}"}</code>, <code>{"{{cuit}}"}</code>, <code>{"{{domicilio}}"}</code>, <code>{"{{condicion_fiscal}}"}</code> o <code>{"{{cuenta}}"}</code> (CBU, CVU o alias). Antes de firmar se le piden solo los que aparecen y el texto los muestra completos. <code>{"{{fecha}}"}</code> se completa solo con el día de la firma.</p>
        </Formulario>
      </details>
    </article> : <Formulario accion={accionPublicarConsentimientoStaff} boton="Publicar" confirmar="Desde ahora, todo el staff lo va a tener que firmar antes de usar el sistema. ¿Publicar?">
      <p className="alerta aviso">Todavía no hay un texto publicado: el staff entra sin firmar nada.</p>
      <label>Título<input name="titulo" required maxLength={120} placeholder="Compromiso de confidencialidad" /></label>
      <label>Texto<textarea name="texto" required minLength={20} maxLength={20000} rows={10} /></label>
      <p className="ayuda">Para pedirle datos a quien firma, escribí en el texto los marcadores <code>{"{{nombre}}"}</code>, <code>{"{{dni}}"}</code>, <code>{"{{cuit}}"}</code>, <code>{"{{domicilio}}"}</code>, <code>{"{{condicion_fiscal}}"}</code> o <code>{"{{cuenta}}"}</code> (CBU, CVU o alias). Antes de firmar se le piden solo los que aparecen y el texto los muestra completos. <code>{"{{fecha}}"}</code> se completa solo con el día de la firma.</p>
      <p className="ayuda">Lo tiene que revisar el responsable legal del negocio. NailNet solo lo guarda, lo versiona y registra quién lo firmó.</p>
    </Formulario>}
  </>;
}

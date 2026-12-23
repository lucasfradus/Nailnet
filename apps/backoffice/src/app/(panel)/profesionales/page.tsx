import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { NOMBRE_PUESTO } from "@nailnet/domain/personal";
import { listarProfesionales } from "@nailnet/database/profesionales";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionCrearProfesional } from "../acciones";
import { CamposPuesto } from "./campos-puesto";

export const metadata: Metadata = { title: "Staff · Sicurella" };

type Persona = Awaited<ReturnType<typeof listarProfesionales>>[number];

export default async function Profesionales() {
  const { sesion, organizacion, sede, sedes, puede } = await requerirOrganizacion();
  if (!puede.verSedes) notFound();
  const lista = await listarProfesionales(db(), sesion.usuario.id, organizacion.id, { sedeId: sede?.id }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!lista) notFound();
  return <section className="panel">
    <p className="eyebrow">EQUIPO{sede ? ` · ${sede.nombre.toUpperCase()}` : ""}</p><h1>Staff</h1>
    {!lista.length && <p>No hay nadie del staff en tu alcance.</p>}
    <Grupo titulo="Atienden clientas" personas={lista.filter(p => p.activo && p.atiendeTurnos)} />
    <Grupo titulo="Resto del equipo" ayuda="No aparecen en la agenda, en «libres» ni en el portal. Recepción les marca la entrada y la salida." personas={lista.filter(p => p.activo && !p.atiendeTurnos)} />
    <Grupo titulo="Inactivos" personas={lista.filter(p => !p.activo)} />
    {puede.editarSedes && sedes.length > 0 && <>
      <h2 className="subtitulo">Sumar al staff</h2>
      <details className="desplegable">
        <summary>Sumar una persona</summary>
        <Formulario accion={accionCrearProfesional} boton="Sumar al staff">
          <div className="grilla">
            <label>Nombre<input name="nombre" required maxLength={80} /></label>
            <label>Apellido<input name="apellido" maxLength={80} /></label>
            {sede ? <input type="hidden" name="sedeId" value={sede.id} /> : <label>Sede<select name="sedeId">{sedes.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select></label>}
            <CamposPuesto obligatorio />
            <label>Teléfono (opcional)<input name="telefono" type="tel" maxLength={25} /></label>
            <label>DNI (opcional)<input name="dni" inputMode="numeric" maxLength={12} /></label>
            <label>Ingreso (opcional)<input type="date" name="ingreso" /></label>
          </div>
          <p className="ayuda">Después, en su ficha, completás el legajo, cómo cobra y su jornada. El acceso al sistema es aparte: quien no lo necesita (limpieza, por ejemplo) queda sin usuario y cobra igual.</p>
        </Formulario>
      </details>
      <p className="ayuda">La ficha es de la organización: una misma persona del staff puede trabajar en varias sedes sin duplicarse.</p>
    </>}
  </section>;
}

function Grupo({ titulo, ayuda, personas }: { titulo: string; ayuda?: string; personas: Persona[] }) {
  if (!personas.length) return null;
  return <>
    <h2 className="subtitulo">{titulo} ({personas.length})</h2>
    {ayuda && <p className="ayuda">{ayuda}</p>}
    <div className="tabla equipo">{personas.map(p => <article key={p.id} className={p.activo ? "fila" : "fila inactiva"}>
      <div className="fila-cabecera"><h2 className="con-avatar"><Avatar fotoId={p.fotoId} nombre={p.nombre} apellido={p.apellido} /><Link href={`/profesionales/${p.id}`}>{p.nombre} {p.apellido}</Link></h2><span className="tag">{p.sedes.map(s => s.nombre).join(" · ")}</span></div>
      <p>{[p.puesto ? NOMBRE_PUESTO[p.puesto] : "Puesto sin definir", ...(p.atiendeTurnos ? p.skills : []), p.conUsuario ? "Con acceso al sistema" : "Sin acceso al sistema"].join(" · ")}</p>
      {p.activo && p.atiendeTurnos && !p.servicios && <p className="ayuda">⚠️ No tiene ningún servicio habilitado y aparece en «libres». Si no atiende clientas, destildá «Atiende turnos» en su ficha.</p>}
    </article>)}</div>
  </>;
}

/** Foto chica en la lista; al pasar el mouse (o enfocarla con teclado) se agranda para reconocer a la persona. */
function Avatar({ fotoId, nombre, apellido }: { fotoId: string | null; nombre: string; apellido: string | null }) {
  const iniciales = `${nombre[0] ?? ""}${apellido?.[0] ?? ""}`.toUpperCase();
  if (!fotoId) return <span className="avatar-equipo vacio" aria-hidden="true">{iniciales}</span>;
  const src = `/api/public/v1/imagenes/${fotoId}`;
  return <span className="avatar-equipo" tabIndex={0} aria-label={`Foto de ${nombre}`}>
    <img src={src} alt="" loading="lazy" />
    <img src={src} alt={`Foto de ${nombre}`} className="avatar-grande" loading="lazy" />
  </span>;
}

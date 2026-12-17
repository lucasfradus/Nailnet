import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { describirExcepcion } from "@nailnet/domain/disponibilidad";
import { feriadosSede } from "@nailnet/database/profesionales";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { NuevoFeriado, QuitarFeriado } from "./formularios";

export const metadata: Metadata = { title: "Feriados · Sicurella" };

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const diaLargo = (f: string) => `${DIAS[new Date(`${f}T12:00:00Z`).getUTCDay()]} ${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;

/**
 * Configuración › Feriados (doc 15): fechas en que la sede elegida arriba cierra todo el día o una parte.
 * El cierre parcial se resta del horario normal de la sede y manda sobre la jornada del staff.
 * Para administración de sede, franquiciado y master; cada uno ve solo las sedes que administra.
 */
export default async function Feriados() {
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.editarSedes) notFound();
  if (!sede) return <section className="panel"><h1>Feriados</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const feriados = await feriadosSede(db(), sesion.usuario.id, organizacion.id, sede.id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });

  return <section className="panel">
    <p className="eyebrow">CONFIGURACIÓN · {sede.nombre.toUpperCase()}</p>
    <h1>Feriados</h1>
    {feriados === null ? <p className="intro">No administrás esta sede. Elegí arriba una sede a tu cargo.</p> : <>
      <p className="intro">Días en que la sede cierra todo el día o una parte. Un feriado manda sobre los horarios del staff: ese tramo no se ofrece en el portal ni se puede dar desde recepción, y no cuenta como disponible en la ocupación.</p>

      <details className="desplegable" open={!feriados.length}>
        <summary>+ Cargar feriado</summary>
        <NuevoFeriado sedeId={sede.id} hoy={aLocal(new Date(), sede.timezone).fecha} />
      </details>

      <div className="tabla">
        {feriados.map(f => <article key={f.id} className="fila">
          <div className="fila-cabecera">
            <h2>{diaLargo(f.fecha)}</h2>
            <span className="tag">{describirExcepcion(f)}</span>
          </div>
          {f.motivo && <p>{f.motivo}</p>}
          <QuitarFeriado excepcionId={f.id} />
        </article>)}
        {!feriados.length && <p>No hay feriados cargados desde hoy.</p>}
      </div>
    </>}
  </section>;
}

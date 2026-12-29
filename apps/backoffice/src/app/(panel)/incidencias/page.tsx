import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { FUENTES, type FuenteIncidencia } from "@nailnet/domain/incidencias";
import { listarIncidencias, type FiltroEstado } from "@nailnet/database/incidencias";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { ESTADOS, FUENTES_ETIQUETA, RUTA_FUENTE, avisoDe, cuando, titulo } from "./formato";

export const metadata: Metadata = { title: "Incidencias · Sicurella" };

type Params = { fuente?: string; sede?: string; estado?: string };
const FILTROS_ESTADO: Record<FiltroEstado, string> = { pendientes: "Pendientes", abiertas: "Sin revisar", resueltas: "Resueltas", todas: "Todas" };

/**
 * Bandeja de incidencias (M04, doc 28): lo que salió mal y necesita a una persona. Cada fila dice qué
 * pasó, con quién o dónde y cuándo, en palabras de la sede; los datos técnicos quedan en la ficha, dentro
 * de «Detalle técnico». Recepción y administración ven solo las de sus sedes.
 */
export default async function Incidencias({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams;
  const { sesion, organizacion } = await requerirOrganizacion();
  const fuente = FUENTES.includes(q.fuente as FuenteIncidencia) ? q.fuente as FuenteIncidencia : undefined;
  const estado = (q.estado && q.estado in FILTROS_ESTADO ? q.estado : "pendientes") as FiltroEstado;
  const datos = await listarIncidencias(db(), sesion.usuario.id, organizacion.id, { fuente, sedeId: q.sede || undefined, estado })
    .catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!datos) notFound();
  const { incidencias, sedes, fuentes, organizacional, truncado } = datos;
  const variasSedes = sedes.length > 1 || organizacional;
  const ahora = new Date();

  return <section className="panel">
    <p className="eyebrow">{organizacion.nombre.toUpperCase()}</p>
    <h1>Incidencias</h1>
    <p className="intro">Cosas que salieron mal y necesitan que alguien las mire: emails que no le llegaron a una clienta, pagos para devolver, facturas que no salieron.{fuentes.includes("NOTA") ? " También lo que el staff le pide o le avisa a la administración." : ""} Entrá a cada una para ver qué pasó y qué hacer.</p>

    <form className="en-linea">
      <select name="fuente" defaultValue={fuente ?? ""} aria-label="Tipo"><option value="">Todos los tipos</option>{fuentes.map(f => <option key={f} value={f}>{FUENTES_ETIQUETA[f]}</option>)}</select>
      {variasSedes && <select name="sede" defaultValue={q.sede ?? ""} aria-label="Sede">
        <option value="">Todas mis sedes</option>
        {sedes.map(s => <option key={s.id} value={s.id}>{s.nombre}{s.activo ? "" : " (inactiva)"}</option>)}
        {organizacional && <option value="sin-sede">Sin sede (organización y sistema)</option>}
      </select>}
      <select name="estado" defaultValue={estado} aria-label="Estado">{Object.entries(FILTROS_ESTADO).map(([v, e]) => <option key={v} value={v}>{e}</option>)}</select>
      <button className="secundario">Filtrar</button>
    </form>

    <div className="tabla">
      {incidencias.map(i => {
        const quien = i.cliente?.nombre ?? i.email?.destinatario ?? null;
        const sede = variasSedes ? i.sede ?? (i.organizacionId ? "Organización" : "Sistema") : null;
        return <Link key={`${i.fuente}:${i.id}`} href={`/incidencias/${RUTA_FUENTE[i.fuente]}/${i.id}`} className={i.estado === "RESUELTA" ? "fila fila-enlace inactiva" : "fila fila-enlace"}>
          <div className="fila-enlace-texto">
            <h2>{titulo(i)}</h2>
            <p>{[i.nota?.texto, quien, avisoDe(i), sede, cuando(i.desde, ahora)].filter(Boolean).join(" · ")}</p>
          </div>
          <span className={ESTADOS[i.estado].clase}>{ESTADOS[i.estado].etiqueta}</span>
          <span className="boton secundario">Ver</span>
        </Link>;
      })}
      {!incidencias.length && <p>{estado === "pendientes" ? "No hay incidencias pendientes." : "No hay incidencias con esos filtros."}</p>}
    </div>
    {truncado && <p className="ayuda pie-tabla">Se muestran las 200 más recientes de cada tipo.</p>}
    <p className="ayuda pie-tabla">Muchas se cierran solas cuando el problema se arregla (por ejemplo, la tarea reintentada sale bien o Mercado Pago confirma la devolución).</p>
  </section>;
}

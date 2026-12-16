import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { aLocal } from "@nailnet/domain/agenda";
import { DIAS_MIS_TURNOS, misProximosTurnos, type MiTurno } from "@nailnet/database/mis-turnos";
import { FotoReferencia } from "@/components/foto-referencia";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";

export const metadata: Metadata = { title: "Mis turnos · Sicurella" };
export const dynamic = "force-dynamic";

const hora = (d: Date, tz: string) => d.toLocaleTimeString("es-AR", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const diaLargo = (d: Date, tz: string) => d.toLocaleDateString("es-AR", { timeZone: tz, weekday: "long", day: "numeric", month: "long" });

/** «Hoy», «Mañana» o «miércoles 23 de diciembre», en la hora de la sede del turno. */
function tituloDia(t: MiTurno, ahora: Date) {
  const fecha = aLocal(t.inicio, t.timezone).fecha, hoy = aLocal(ahora, t.timezone).fecha;
  const manana = aLocal(new Date(ahora.getTime() + 24 * 60 * 60 * 1000), t.timezone).fecha;
  return fecha === hoy ? "Hoy" : fecha === manana ? "Mañana" : diaLargo(t.inicio, t.timezone);
}

/**
 * Mis turnos (doc 42): los próximos turnos del staff, una semana hacia adelante, en todas sus sedes. Solo el
 * nombre de pila de la clienta y lo que cargó al reservar: la consulta ya no trae contacto, apellido ni notas.
 */
export default async function MisTurnos() {
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  if (!puede.misTurnos) notFound();
  const ahora = new Date();
  const r = await misProximosTurnos(db(), sesion.usuario.id, organizacion.id, ahora);

  const dias: { titulo: string; turnos: MiTurno[] }[] = [];
  for (const t of r.turnos) {
    const titulo = tituloDia(t, ahora);
    const ultimo = dias.at(-1);
    if (ultimo?.titulo === titulo) ultimo.turnos.push(t); else dias.push({ titulo, turnos: [t] });
  }
  const variasSedes = new Set(r.turnos.map(t => t.sede)).size > 1;

  return <section className="panel mis-turnos">
    <p className="eyebrow">MIS TURNOS</p>
    <h1>{r.profesional ? `Hola, ${r.profesional.nombre}` : "Mis turnos"}</h1>
    {!r.profesional ? <p className="alerta aviso">Tu usuario todavía no está vinculado a tu ficha del staff. Pedíselo a la administración del local.</p> : <>
      <p className="intro">Tus turnos de los próximos {DIAS_MIS_TURNOS} días{variasSedes ? ", en todas tus sedes" : ""}.</p>
      {!dias.length && <p className="intro">No tenés turnos en los próximos {DIAS_MIS_TURNOS} días.</p>}
      {dias.map(d => <div key={d.titulo}>
        <h2 className="subtitulo">{d.titulo[0]!.toUpperCase() + d.titulo.slice(1)}</h2>
        <div className="tabla">{d.turnos.map(t => <article key={t.id} className="fila">
          <div className="fila-cabecera">
            <h3>{hora(t.inicio, t.timezone)} – {hora(t.fin, t.timezone)} · {t.clienta}</h3>
            {t.senaPendiente && <span className="tag">Seña pendiente</span>}
          </div>
          <p>{t.servicio}{variasSedes ? ` · ${t.sede}` : ""}{t.inicio <= ahora ? " · en curso" : ""}</p>
          {t.avisos.map(a => <p key={a} className="aviso-turno">{a}</p>)}
          {t.fotoReferenciaId && <FotoReferencia imagenId={t.fotoReferenciaId} />}
        </article>)}</div>
      </div>)}
      <p className="ayuda pie-tabla">Si algo cambia (un turno nuevo, uno que se canceló o pasó a otra persona), lo ves al actualizar la página.</p>
    </>}
  </section>;
}

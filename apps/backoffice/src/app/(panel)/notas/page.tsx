import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { POLITICA_INCIDENCIAS, type EstadoIncidencia } from "@nailnet/domain/incidencias";
import { misNotasStaff } from "@nailnet/database/notas-staff";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { cuando } from "../incidencias/formato";
import { accionEnviarNota } from "./acciones";

export const metadata: Metadata = { title: "Notas a administración · Sicurella" };
export const dynamic = "force-dynamic";

const ESTADO: Record<EstadoIncidencia, { etiqueta: string; clase: string }> = {
  ABIERTA: { etiqueta: "Enviada", clase: "tag" },
  EN_SEGUIMIENTO: { etiqueta: "Vista", clase: "tag estado-pendiente_pago" },
  RESUELTA: { etiqueta: "Resuelta", clase: "tag estado-confirmada" },
};

/** Doc 63: el staff le pide o le avisa algo a la administración, que lo recibe como incidencia, y ve en qué quedó. */
export default async function Notas() {
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  if (!puede.misNotas) notFound();
  const r = await misNotasStaff(db(), sesion.usuario.id, organizacion.id);
  const ahora = new Date();
  return <section className="panel">
    <h1>Notas a administración</h1>
    {!r ? <p className="alerta aviso">Tu usuario todavía no está vinculado a tu ficha del staff. Pedíselo a la administración del local.</p> : <>
      <p className="intro">¿Falta un insumo o querés avisar algo? Escribilo acá y le llega a la administración, con tu nombre, el día y la hora.</p>
      {r.sedes.length ? <Formulario accion={accionEnviarNota} boton="Enviar nota">
        {r.sedes.length === 1 ? <input type="hidden" name="sedeId" value={r.sedes[0]!.id} />
          : <label>Sede<select name="sedeId" required defaultValue=""><option value="" disabled>Elegí la sede</option>{r.sedes.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select></label>}
        <label>Tu nota<textarea name="texto" required minLength={POLITICA_INCIDENCIAS.notaStaffMinima} maxLength={POLITICA_INCIDENCIAS.notaStaffMaxima} rows={3} placeholder="Ej.: se está terminando la crema descontracturante" /></label>
      </Formulario> : <p className="alerta aviso">No figurás en ninguna sede activa. Avisale a la administración del local.</p>}
      <h2 className="subtitulo">Tus notas</h2>
      <div className="tabla">
        {r.notas.map(n => <article key={n.id} className={n.estado === "RESUELTA" ? "fila inactiva" : "fila"}>
          <div className="fila-cabecera"><h2>{n.texto}</h2><span className={ESTADO[n.estado].clase}>{ESTADO[n.estado].etiqueta}</span></div>
          <p>{[r.sedes.length > 1 ? n.sede : null, cuando(n.fecha, ahora)].filter(Boolean).join(" · ")}</p>
        </article>)}
        {!r.notas.length && <p>Todavía no mandaste ninguna nota.</p>}
      </div>
    </>}
  </section>;
}

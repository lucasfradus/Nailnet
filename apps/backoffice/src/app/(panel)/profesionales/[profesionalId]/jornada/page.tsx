import type { Metadata } from "next";
import { Formulario } from "@/components/formulario";
import { CamposSemana, textoSemana } from "@/components/semana";
import { accionCrearBloqueo, accionEliminarBloqueo, accionHorarioProfesional, accionVincularSedeProfesional } from "../../../acciones";
import { cargarFicha } from "../datos";

export const metadata: Metadata = { title: "Jornada · Staff · Sicurella" };

/** Jornada por sede y ausencias. Recepción la consulta. */
export default async function JornadaStaff({ params }: { params: Promise<{ profesionalId: string }> }) {
  const { profesionalId } = await params;
  const { p, sedes } = await cargarFicha(profesionalId);
  const sinVincular = sedes.filter(s => !p.sedes.some(v => v.sedeId === s.id));
  // Los bloqueos se cargan y muestran en la zona de la primera sede visible.
  const tz = sedes.find(s => s.id === p.sedes[0]?.sedeId)?.timezone ?? "America/Argentina/Buenos_Aires";
  const fmt = (d: Date) => d.toLocaleString("es-AR", { timeZone: tz, dateStyle: "short", timeStyle: "short", hourCycle: "h23" });

  return <>
    <h2 className="subtitulo">Jornada por sede</h2>
    <div className="tabla">{p.sedes.map(s => <article key={s.sedeId} className={s.activo ? "fila" : "fila inactiva"}>
      <div className="fila-cabecera"><h2>{s.nombre}</h2><span className="tag">{s.activo ? "Activa" : "Desvinculada"}</span></div>
      <p>{textoSemana(s.semana)}</p>
      {Object.keys(s.fueraDelHorario).length > 0 && <p className="alerta aviso">Fuera del horario de la sede, no se ofrecen turnos: {textoSemana(s.fueraDelHorario)}</p>}
      {s.editable && <details><summary>Editar jornada</summary>
        <Formulario accion={accionHorarioProfesional} boton="Guardar jornada">
          <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="sedeId" value={s.sedeId} />
          <CamposSemana semana={s.semana} />
          <p className="ayuda">Marcá los días que trabaja: al marcar uno se copia el horario del día anterior. Usá «+ Pausa» para el almuerzo o un horario partido.</p>
        </Formulario>
      </details>}
      {s.editable && <Formulario accion={accionVincularSedeProfesional} boton={s.activo ? "Desvincular de la sede" : "Volver a vincular"} className="en-linea" secundario>
        <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="sedeId" value={s.sedeId} /><input type="hidden" name="activo" value={String(!s.activo)} />
      </Formulario>}
    </article>)}</div>
    {p.editable && sinVincular.length > 0 && <Formulario accion={accionVincularSedeProfesional} boton="Vincular a otra sede" className="en-linea" secundario>
      <input type="hidden" name="profesionalId" value={p.id} />
      <select name="sedeId" aria-label="Sede">{sinVincular.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select>
    </Formulario>}

    <h2 className="subtitulo">Ausencias</h2>
    <p className="ayuda">Valen para todas sus sedes. Horario de {tz.replace(/_/g, " ")}.</p>
    <ul className="lista">{p.bloqueos.map(b => <li key={b.id}>{fmt(b.inicio)} → {fmt(b.fin)}{b.motivo ? ` · ${b.motivo}` : ""}
      {p.editable && <Formulario accion={accionEliminarBloqueo} boton="Quitar" className="en-linea" secundario>
        <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="bloqueoId" value={b.id} />
      </Formulario>}</li>)}
      {!p.bloqueos.length && <li>Sin ausencias próximas.</li>}</ul>
    {p.editable && <Formulario accion={accionCrearBloqueo} boton="Agregar ausencia" className="en-linea">
      <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="tz" value={tz} />
      <label className="campo">Desde<input type="datetime-local" name="inicio" required step={300} /></label>
      <label className="campo">Hasta<input type="datetime-local" name="fin" required step={300} /></label>
      <input name="motivo" placeholder="Motivo (opcional)" maxLength={200} aria-label="Motivo" />
    </Formulario>}
  </>;
}

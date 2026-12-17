"use client";
import Link from "next/link";
import { startTransition, useActionState, useState } from "react";
import { accionCrearFeriado, accionQuitarFeriado, type EstadoFeriado } from "./acciones";

const fechaCorta = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;

function Resultado({ estado }: { estado: EstadoFeriado }) {
  return <>
    {estado?.error && <div className="alerta error" role="alert">
      <p>{estado.error}</p>
      {!!estado.turnos?.length && <ul className="lista">{estado.turnos.map(t => <li key={t.reservaId}>
        {fechaCorta(t.fecha)} {t.hora} · {t.clienta} · {t.profesional} · <Link href={`/agenda/nuevo?fecha=${t.fecha}&reprogramar=${t.reservaId}`}>Reprogramar</Link>
      </li>)}</ul>}
    </div>}
    {estado?.ok && <p className="alerta ok" role="status">{estado.ok}</p>}
  </>;
}

/** Alta de feriado: todo el día, o cerrado desde / hasta una hora sobre el horario normal de la sede. */
export function NuevoFeriado({ sedeId, hoy }: { sedeId: string; hoy: string }) {
  const [estado, ejecutar, pendiente] = useActionState(accionCrearFeriado, undefined);
  const [tipo, setTipo] = useState("todo");
  // Sin `action={…}`: React resetea el formulario al terminar y, si el feriado pisa turnos, se perdería lo
  // cargado (y el tipo quedaría desincronizado). Así los datos quedan para volver a enviarlo tras reprogramar.
  return <form className="formulario" onSubmit={e => { e.preventDefault(); const datos = new FormData(e.currentTarget); startTransition(() => ejecutar(datos)); }}>
    <input type="hidden" name="sedeId" value={sedeId} />
    <label>Fecha<input type="date" name="fecha" min={hoy} required /></label>
    <label>Tipo<select name="tipo" value={tipo} onChange={e => setTipo(e.target.value)}>
      <option value="todo">Cerrado todo el día</option>
      <option value="desde">Cerrado desde las…</option>
      <option value="hasta">Cerrado hasta las…</option>
    </select></label>
    {tipo !== "todo" && <label>Hora<input type="time" name="hora" step={300} required /></label>}
    <label>Motivo<input name="motivo" maxLength={120} placeholder="Ej.: Navidad" /></label>
    <p className="ayuda">{tipo === "todo" ? "La sede no abre ese día." : tipo === "desde" ? "Abre con su horario de siempre y cierra a esa hora." : "Abre a esa hora y cierra con su horario de siempre."} Rige para el portal, recepción y la agenda aunque el staff tenga jornada cargada.</p>
    <button disabled={pendiente}>{pendiente ? "…" : "Cargar feriado"}</button>
    <Resultado estado={estado} />
  </form>;
}

export function QuitarFeriado({ excepcionId }: { excepcionId: string }) {
  const [estado, ejecutar, pendiente] = useActionState(accionQuitarFeriado, undefined);
  return <form action={ejecutar} className="en-linea" onSubmit={e => { if (!window.confirm("¿Quitar este feriado? La sede vuelve a su horario normal ese día.")) e.preventDefault(); }}>
    <input type="hidden" name="excepcionId" value={excepcionId} />
    <button className="secundario" disabled={pendiente}>{pendiente ? "…" : "Quitar"}</button>
    <Resultado estado={estado} />
  </form>;
}

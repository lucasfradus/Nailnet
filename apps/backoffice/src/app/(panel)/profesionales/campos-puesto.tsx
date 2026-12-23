"use client";
import { useState } from "react";
import { esPuesto, NOMBRE_PUESTO, puestoAtiende, PUESTOS } from "@nailnet/domain/personal";

/** Puesto y «Atiende turnos» (doc 56): elegir el puesto marca o desmarca la casilla, que igual se puede cambiar. */
export function CamposPuesto({ puesto = null, atiende = true, obligatorio = false }: { puesto?: string | null; atiende?: boolean; obligatorio?: boolean }) {
  const [marcado, setMarcado] = useState(atiende);
  return <>
    <label>Puesto<select name="puesto" defaultValue={puesto ?? ""} required={obligatorio} onChange={e => { if (esPuesto(e.target.value)) setMarcado(puestoAtiende(e.target.value)); }}>
      <option value="" disabled={obligatorio}>{obligatorio ? "Elegí el puesto" : "Sin definir"}</option>
      {PUESTOS.map(p => <option key={p} value={p}>{NOMBRE_PUESTO[p]}</option>)}
    </select></label>
    <label className="check"><input type="checkbox" name="atiendeTurnos" checked={marcado} onChange={e => setMarcado(e.target.checked)} />Atiende turnos</label>
  </>;
}

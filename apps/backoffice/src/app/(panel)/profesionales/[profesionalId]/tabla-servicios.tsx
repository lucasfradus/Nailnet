"use client";
import { useState } from "react";

type Servicio = { id: string; nombre: string; faltan: number };
type Categoria = { id: string; nombre: string; servicios: Servicio[] };

/**
 * Servicios y comisiones de la profesional en una sola tabla por categoría (reunión con Sicurella,
 * 2026-12-02). Cada categoría se habilita entera de un toque y tiene su % de comisión; cada servicio, su
 * casilla y un % propio opcional que pisa al de la categoría. Habilitar no crea comisión: el % se escribe
 * solo donde corresponde (hay profesionales a sueldo). Campos: `servicioId` (varios) y `pct:categoria:<id>` /
 * `pct:servicio:<id>`; con `comisiones` en null no se muestran los % (las reglas no se tocan).
 */
export function TablaServicios({ categorias, habilitados, porcentajes, comisiones }: {
  categorias: Categoria[]; habilitados: string[];
  /** Porcentaje actual por objetivo (`categoria:<id>` o `servicio:<id>`), ya en texto editable. */
  porcentajes: Record<string, string>;
  comisiones: "editar" | "ver" | null;
}) {
  const [marcados, setMarcados] = useState(() => new Set(habilitados));
  const alternar = (ids: string[], si: boolean) => setMarcados(m => { const n = new Set(m); for (const id of ids) { if (si) n.add(id); else n.delete(id); } return n; });
  const pct = (objetivo: string, etiqueta: string, ayuda?: string) => comisiones === "editar"
    ? <label className="campo-porcentaje"><input name={`pct:${objetivo}`} inputMode="decimal" defaultValue={porcentajes[objetivo] ?? ""} placeholder={ayuda ?? "—"} pattern="\d{1,3}([.,]\d{1,2})?" aria-label={`Comisión para ${etiqueta}`} />%</label>
    : comisiones === "ver" ? <span className="tag">{porcentajes[objetivo] ? `${porcentajes[objetivo]} %` : ayuda ?? "—"}</span> : null;

  return <div className="tabla-servicios">
    {comisiones === "editar" && <input type="hidden" name="conComisiones" value="1" />}
    {categorias.map(c => {
      const ids = c.servicios.map(s => s.id);
      const todos = ids.length > 0 && ids.every(id => marcados.has(id));
      const alguno = ids.some(id => marcados.has(id));
      const pctCategoria = porcentajes[`categoria:${c.id}`];
      return <fieldset key={c.id} className="tabla-categoria">
        <legend className="tabla-categoria-cabecera">
          <label className="check"><input type="checkbox" checked={todos} ref={el => { if (el) el.indeterminate = alguno && !todos; }} onChange={e => alternar(ids, e.target.checked)} aria-label={`Toda la categoría ${c.nombre}`} /><strong>{c.nombre}</strong></label>
          {comisiones && <span className="tabla-pct">Comisión de la categoría {pct(`categoria:${c.id}`, c.nombre)}</span>}
        </legend>
        {c.servicios.map(s => <div key={s.id} className="tabla-servicio">
          <label className="check"><input type="checkbox" name="servicioId" value={s.id} checked={marcados.has(s.id)} onChange={e => alternar([s.id], e.target.checked)} />
            {s.nombre}{s.faltan ? <small className="ayuda"> (le faltan {s.faltan} habilidad{s.faltan > 1 ? "es" : ""})</small> : null}</label>
          {comisiones && pct(`servicio:${s.id}`, s.nombre, pctCategoria ? `usa ${pctCategoria}` : undefined)}
        </div>)}
      </fieldset>;
    })}
  </div>;
}

"use client";
import { useState } from "react";
import { camposServicios, filtrarCategorias, porcentajeInvalido, resumenCategoria, type CategoriaFicha } from "@nailnet/domain/ficha-staff";

type Servicio = { id: string; nombre: string; faltan: number };

/**
 * Servicios y comisiones de una persona del staff (docs 34 y 59). Las categorías arrancan cerradas, con su resumen; se
 * habilitan enteras de un toque y tienen su %. Cada servicio tiene su casilla y un % propio opcional que pisa al de la
 * categoría. Habilitar no crea comisión (hay gente a sueldo).
 *
 * Al guardar se reemplaza todo lo que esta tabla conoce, así que lo que se envía sale del estado, en campos ocultos, y
 * nunca de lo que está a la vista: los controles visibles no tienen `name`. Con `comisiones` en null o «ver», las
 * reglas no se tocan.
 */
export function TablaServicios({ categorias, habilitados, porcentajes: iniciales, comisiones }: {
  categorias: CategoriaFicha<Servicio>[]; habilitados: string[];
  /** Porcentaje actual por objetivo (`categoria:<id>` o `servicio:<id>`), ya en texto editable. */
  porcentajes: Record<string, string>;
  comisiones: "editar" | "ver" | null;
}) {
  const [marcados, setMarcados] = useState<ReadonlySet<string>>(() => new Set(habilitados));
  const [porcentajes, setPorcentajes] = useState(iniciales);
  const [abiertas, setAbiertas] = useState<ReadonlySet<string>>(new Set());
  const [busqueda, setBusqueda] = useState("");
  // Los habilitados al prender el filtro: si se destilda uno, sigue a la vista para poder volver atrás.
  const [soloHabilitados, setSoloHabilitados] = useState<ReadonlySet<string> | null>(null);

  const alternar = (ids: string[], si: boolean) => setMarcados(m => { const n = new Set(m); for (const id of ids) { if (si) n.add(id); else n.delete(id); } return n; });
  const envio = camposServicios(categorias, marcados, porcentajes);
  const filtrando = !!busqueda.trim() || !!soloHabilitados;
  const visibles = filtrarCategorias(categorias, { busqueda, soloHabilitados: soloHabilitados && new Set([...soloHabilitados, ...marcados]) }, comisiones === "editar" ? porcentajes : {});

  const pct = (objetivo: string, etiqueta: string, ayuda?: string) => {
    const valor = porcentajes[objetivo] ?? "";
    if (comisiones === "ver") return <span className="tag">{valor ? `${valor} %` : ayuda ?? "—"}</span>;
    const mal = porcentajeInvalido(valor);
    return <label className="campo-porcentaje"><input inputMode="decimal" value={valor} placeholder={ayuda ?? "—"} aria-label={`Comisión para ${etiqueta}`} aria-invalid={mal || undefined}
      ref={el => { el?.setCustomValidity(mal ? "Tiene que ser mayor a 0 y hasta 100, con hasta 2 decimales" : ""); }}
      onChange={e => { const v = e.target.value; setPorcentajes(p => ({ ...p, [objetivo]: v })); }} />%</label>;
  };

  return <div className="tabla-servicios">
    <input type="hidden" name="vistos" value={envio.vistos.join(",")} />
    {envio.servicioIds.map(id => <input key={id} type="hidden" name="servicioId" value={id} />)}
    {comisiones === "editar" && <>
      <input type="hidden" name="conComisiones" value="1" />
      {envio.reglas.map(r => <input key={r.objetivo} type="hidden" name={`pct:${r.objetivo}`} value={r.porcentaje} />)}
    </>}

    <div className="tabla-servicios-filtros">
      <input type="search" value={busqueda} onChange={e => setBusqueda(e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} placeholder="Buscar un servicio" aria-label="Buscar un servicio" autoComplete="off" />
      <label className="check"><input type="checkbox" checked={!!soloHabilitados} onChange={e => setSoloHabilitados(e.target.checked ? marcados : null)} />Solo habilitados</label>
    </div>
    {!visibles.length && <p className="ayuda" role="status">{busqueda.trim() ? "Ningún servicio coincide con la búsqueda." : "Todavía no tiene servicios habilitados."}</p>}

    {visibles.map(v => {
      const c = categorias.find(x => x.id === v.id)!;
      const r = resumenCategoria(c, marcados, porcentajes);
      const objetivo = `categoria:${c.id}`;
      const conError = comisiones === "editar" && [objetivo, ...c.servicios.map(s => `servicio:${s.id}`)].some(o => porcentajeInvalido(porcentajes[o]));
      const abierta = filtrando || conError || abiertas.has(c.id);
      return <section key={c.id} className="tabla-categoria" aria-label={c.nombre}>
        <div className="tabla-categoria-cabecera">
          <input type="checkbox" checked={r.habilitados === r.total} ref={el => { if (el) el.indeterminate = r.habilitados > 0 && r.habilitados < r.total; }}
            onChange={e => alternar(c.servicios.map(s => s.id), e.target.checked)} aria-label={`Habilitar toda la categoría ${c.nombre}`} title={`Habilitar los ${r.total} servicios de ${c.nombre}`} />
          <button type="button" className="tabla-categoria-abrir" aria-expanded={abierta} disabled={filtrando || conError}
            onClick={() => setAbiertas(a => { const n = new Set(a); if (!n.delete(c.id)) n.add(c.id); return n; })}>
            <strong>{c.nombre}</strong>
            <span>{r.habilitados} de {r.total}{comisiones && <> · {r.porcentaje ? `${r.porcentaje} %` : "sin %"}</>}</span>
            {comisiones && r.propios > 0 && <span className="tag">{r.propios} con % propio</span>}
          </button>
        </div>
        {abierta && <div className="tabla-categoria-detalle">
          {comisiones && <div className="tabla-servicio de-categoria"><span>Comisión de la categoría</span>{pct(objetivo, c.nombre)}</div>}
          {v.servicios.map(s => <div key={s.id} className="tabla-servicio">
            <label className="check"><input type="checkbox" checked={marcados.has(s.id)} onChange={e => alternar([s.id], e.target.checked)} />
              <span>{s.nombre}{s.faltan ? <small className="ayuda"> (le faltan {s.faltan} habilidad{s.faltan > 1 ? "es" : ""})</small> : null}</span></label>
            {comisiones && pct(`servicio:${s.id}`, s.nombre, r.porcentaje ? `usa ${r.porcentaje}` : undefined)}
          </div>)}
          {v.servicios.length < r.total && <p className="ayuda">Se ven {v.servicios.length} de {r.total}. La casilla de la categoría vale para todos.</p>}
        </div>}
      </section>;
    })}
  </div>;
}

"use client";
import type { ServicioBuscable } from "@/components/buscador-servicio";
import { UNIVERSO } from "@/lib/etiquetas";
import type { Tablero } from "./comun";
import type { Evaluacion, Profesional } from "./salon-reglas";

// Doc 52: piezas para trabajar con todo el catálogo de la sede desde cualquier pestaña del tablero
// («+ servicio», «Llegó sin turno»), aunque la pestaña muestre solo un universo.

/**
 * Todos los servicios de la sede para un buscador: primero los de esta pestaña; los del otro universo llevan
 * su nombre en la categoría («Depilación · Tratamientos»), así se ve que la clienta pasa a la otra pestaña.
 */
export function catalogoBuscable(tablero: Tablero, categorias: Record<string, string>): ServicioBuscable[] {
  const deAca = (u: string) => !tablero.universo || u === tablero.universo;
  return tablero.catalogo
    .map(s => ({ id: s.id, nombre: s.nombre, duracionMinutos: s.duracionMinutos, categoria: `${categorias[s.id] ?? "Servicios"}${deAca(s.universo) ? "" : ` · ${UNIVERSO[s.universo]}`}`, aca: deAca(s.universo) }))
    .sort((a, b) => Number(b.aca) - Number(a.aca) || a.categoria.localeCompare(b.categoria) || a.nombre.localeCompare(b.nombre))
    .map(s => ({ id: s.id, nombre: s.nombre, duracionMinutos: s.duracionMinutos, categoria: s.categoria }));
}

/** Si el servicio es de la pestaña que se está mirando (sin pestañas, todo es de acá). */
export const esDeAca = (tablero: Tablero, servicioId: string) => !tablero.universo || tablero.servicios.some(s => s.id === servicioId);

/** En el local de esta sede: con la entrada marcada acá o atendiendo acá. */
export const enElLocal = (p: Profesional) => !!(p.presencia && !p.presencia.otraSede) || !!(p.atencion && !p.atencion.enOtraSede);

/** La ficha completa de la profesional (doc 52): en una pestaña cada una trae solo los servicios de su universo. */
export const completa = (tablero: Tablero, p: Profesional) => tablero.staff.find(x => x.id === p.id) ?? p;

/**
 * Quienes hacen el servicio y están en el local pero no tienen tarjeta en la pantalla (`conTarjeta`): por
 * ejemplo, la depiladora mientras se mira Manos y pies, o todo el staff en la pestaña Tratamientos, que no tiene
 * tarjetas. Se eligen acá con la misma evaluación que las tarjetas; el servidor revalida al operar (también la
 * cabina, si el servicio la usa). Si nadie que lo hace está en el local, lo dice.
 */
export function Candidatas({ servicioId, tablero, excluir, conTarjeta, titulo, evaluar, etiqueta, nombreServicio, pendiente, elegir }: {
  servicioId: string; tablero: Tablero; excluir: string[]; conTarjeta: string[]; titulo: string;
  evaluar: (p: Profesional) => Evaluacion; etiqueta: (p: Profesional) => string; nombreServicio: (id: string) => string;
  pendiente: boolean; elegir: (p: Profesional) => void;
}) {
  const hacen = tablero.staff.filter(p => !excluir.includes(p.id) && p.servicioIds.includes(servicioId));
  const otras = hacen.filter(p => enElLocal(p) && !conTarjeta.includes(p.id));
  if (!otras.length) return hacen.some(enElLocal) ? null
    : <p className="ayuda">Nadie que hace {nombreServicio(servicioId)} está en el local ahora: marcale la entrada en su pestaña o reservale un turno.</p>;
  return <div className="en-linea" role="group" aria-label={titulo}>
    <span className="ayuda">{titulo}:</span>
    {otras.map(p => {
      const ev = evaluar(p);
      if (ev.nivel === "no") return <span key={p.id} className="ayuda">{p.nombre}: {p.atencion ? "está atendiendo" : ev.motivo ?? "no puede ahora"}</span>;
      return <button key={p.id} type="button" className="secundario" disabled={pendiente} onClick={() => elegir(p)}>
        {etiqueta(p)}{ev.nivel === "pisa" ? ` igual · ${ev.motivo}` : ""}</button>;
    })}
  </div>;
}

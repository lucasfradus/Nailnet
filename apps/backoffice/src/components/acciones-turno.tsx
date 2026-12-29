"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CambiarProfesional } from "@/components/cambiar-profesional";
import { CambiarServicio } from "@/components/cambiar-servicio";
import { MarcarConOtra } from "@/components/marcar-con-otra";
import { SumarServicio } from "@/components/sumar-servicio";
import { QuitarServicio } from "@/components/quitar-servicio";

type Panel = "sumar" | "servicio" | "quitar" | "profesional" | "cancelar";
const TITULOS: Record<Panel, string> = { sumar: "Sumar servicio", servicio: "Cambiar servicio", quitar: "Quitar servicio", profesional: "Cambiar profesional", cancelar: "Cancelar turno" };

/**
 * Acciones de una reserva en la lista de la Agenda (doc 51): el botón que toca en ese momento (`principal`:
 * Atendido, Cobrar o Ver venta) y todo lo demás en el menú «Más», siempre en el mismo orden. Lo que necesita
 * un formulario se abre en un panel debajo de la fila. Se renderiza como dos hijos de la grilla de la fila:
 * la columna de acciones y el panel, que ocupa el ancho completo.
 */
export function AccionesTurno({ reservaId, principal, reprogramar, sumar, items, conOtra, ausente, cancelar }: {
  reservaId: string;
  principal?: React.ReactNode;
  /** Link a «Reprogramar», si la reserva se puede reprogramar. */
  reprogramar?: string | null;
  sumar?: boolean;
  /** Servicios de la reserva visibles en la lista, con lo que se puede hacer con cada uno. */
  items: { itemId: string; servicio: string; cambiarServicio: boolean; cambiarProfesional: boolean; quitar?: boolean }[];
  /** Doc 63: si está marcado «Viene con otra persona». Sin valor, el turno no lo admite (cancelado o vencido). */
  conOtra?: boolean;
  /** Formulario de «Marcar ausente», con el aspecto de un ítem del menú. */
  ausente?: React.ReactNode;
  /** Formulario de cancelación (con motivo): se muestra en el panel. */
  cancelar?: React.ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const raiz = useRef<HTMLDivElement>(null);
  const boton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menu) return;
    const fuera = (e: MouseEvent) => { if (!raiz.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", fuera);
    return () => document.removeEventListener("mousedown", fuera);
  }, [menu]);

  const deServicio = items.filter(i => i.cambiarServicio);
  const deProfesional = items.filter(i => i.cambiarProfesional);
  const varios = items.length > 1;
  // Doc 54: se quita de un turno con varios servicios; el único se saca cancelando el turno.
  const quitables = varios ? items.filter(i => i.quitar) : [];
  const arriba = Boolean(reprogramar || sumar || deServicio.length || deProfesional.length || quitables.length || conOtra !== undefined);
  const hayMenu = arriba || Boolean(ausente || cancelar);
  const elegir = (p: Panel) => { setPanel(p); setMenu(false); };
  const cerrarConEscape = (e: React.KeyboardEvent) => { if (e.key === "Escape") { setMenu(false); boton.current?.focus(); } };

  return <>
    <div className="turno-acciones" ref={raiz}>
      {principal}
      {hayMenu && <div className="menu-turno">
        <button ref={boton} type="button" className="secundario menu-turno-boton" aria-label="Más acciones" aria-haspopup="menu" aria-expanded={menu}
          onClick={() => setMenu(!menu)} onKeyDown={cerrarConEscape}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" /></svg>
        </button>
        {/* data-pausa-refresco: con el menú abierto, el refresco automático espera (doc 48). */}
        {menu && <div className="menu-turno-lista" role="menu" data-pausa-refresco="" onKeyDown={cerrarConEscape}>
          {reprogramar && <Link role="menuitem" href={reprogramar}>Reprogramar</Link>}
          {sumar && <button role="menuitem" type="button" onClick={() => elegir("sumar")}>Sumar servicio</button>}
          {deServicio.length > 0 && <button role="menuitem" type="button" onClick={() => elegir("servicio")}>Cambiar servicio</button>}
          {deProfesional.length > 0 && <button role="menuitem" type="button" onClick={() => elegir("profesional")}>Cambiar profesional</button>}
          {quitables.length > 0 && <button role="menuitem" type="button" onClick={() => elegir("quitar")}>Quitar servicio…</button>}
          {conOtra !== undefined && <MarcarConOtra reservaId={reservaId} marcado={conOtra} />}
          {arriba && (ausente || cancelar) && <hr />}
          {ausente}
          {cancelar && <button role="menuitem" type="button" className="peligro" onClick={() => elegir("cancelar")}>Cancelar turno…</button>}
        </div>}
      </div>}
    </div>
    {/* Al quitar hasta dejar un solo servicio ya no queda nada para quitar: el panel se cierra solo. */}
    {panel && !(panel === "quitar" && !quitables.length) && <div className="turno-panel" data-pausa-refresco="">
      <div className="turno-panel-cabecera"><strong>{TITULOS[panel]}</strong><button type="button" className="secundario" onClick={() => setPanel(null)}>Cerrar</button></div>
      {panel === "sumar" && <SumarServicio reservaId={reservaId} abierto />}
      {panel === "servicio" && deServicio.map(i => <CambiarServicio key={i.itemId} reservaId={reservaId} itemId={i.itemId} servicio={varios ? i.servicio : undefined} abierto={deServicio.length === 1} />)}
      {panel === "quitar" && quitables.map(i => <QuitarServicio key={i.itemId} itemId={i.itemId} servicio={i.servicio} abierto={quitables.length === 1} />)}
      {panel === "profesional" && deProfesional.map(i => <CambiarProfesional key={i.itemId} itemId={i.itemId} servicio={varios ? i.servicio : undefined} abierto={deProfesional.length === 1} />)}
      {panel === "cancelar" && cancelar}
    </div>}
  </>;
}

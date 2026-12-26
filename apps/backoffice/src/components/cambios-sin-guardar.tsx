"use client";
import { useEffect, useRef } from "react";
import { EVENTO_GUARDADO } from "./formulario";

const AVISO = "Hay cambios sin guardar en esta pestaña. Si salís, se pierden. ¿Salir igual?";
const huella = (f: HTMLFormElement) => JSON.stringify([...new FormData(f)].map(([k, v]) => [k, typeof v === "string" ? v : `${v.name}:${v.size}`]));

/**
 * Avisa antes de irse con un formulario a medio completar (doc 59). Guarda cómo estaba cada formulario cuando se lo
 * empieza a tocar y lo compara al salir: si se deshizo el cambio, no molesta. Alcanza a los enlaces de la página (las
 * pestañas y el menú) y a cerrar o recargar; el botón Atrás del navegador no se puede frenar.
 */
export function CambiosSinGuardar({ children }: { children: React.ReactNode }) {
  const contenedor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = contenedor.current!;
    const inicial = new Map<HTMLFormElement, string>();
    const empezar = (e: Event) => {
      const f = e.target instanceof Element ? e.target.closest("form") : null;
      if (f && !inicial.has(f)) inicial.set(f, huella(f));
    };
    // Un cambio sin haberlo tocado antes (autocompletado del navegador): no hay contra qué comparar, cuenta como pendiente.
    const cambiar = (e: Event) => {
      const campo = e.target as HTMLInputElement;
      if (campo.form && campo.name && !inicial.has(campo.form)) inicial.set(campo.form, "");
    };
    const guardado = (e: Event) => { inicial.delete(e.target as HTMLFormElement); };
    const pendientes = () => {
      for (const f of inicial.keys()) if (!f.isConnected) inicial.delete(f);
      return [...inicial].some(([f, antes]) => huella(f) !== antes);
    };
    const alSeguirEnlace = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest("a") : null;
      if (!a?.href || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const destino = new URL(a.href);
      if (destino.pathname === location.pathname && destino.search === location.search) return;
      if (!pendientes()) return;
      if (window.confirm(AVISO)) inicial.clear();
      else { e.preventDefault(); e.stopPropagation(); }
    };
    const alCerrar = (e: BeforeUnloadEvent) => { if (pendientes()) e.preventDefault(); };
    // En captura: antes de que el campo cambie, y antes de que Next navegue.
    el.addEventListener("pointerdown", empezar, true);
    el.addEventListener("focusin", empezar, true);
    el.addEventListener("input", cambiar);
    el.addEventListener(EVENTO_GUARDADO, guardado);
    window.addEventListener("click", alSeguirEnlace, true);
    window.addEventListener("beforeunload", alCerrar);
    return () => {
      el.removeEventListener("pointerdown", empezar, true);
      el.removeEventListener("focusin", empezar, true);
      el.removeEventListener("input", cambiar);
      el.removeEventListener(EVENTO_GUARDADO, guardado);
      window.removeEventListener("click", alSeguirEnlace, true);
      window.removeEventListener("beforeunload", alCerrar);
    };
  }, []);
  return <div ref={contenedor}>{children}</div>;
}

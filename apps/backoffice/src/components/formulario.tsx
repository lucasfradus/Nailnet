"use client";
import { startTransition, useActionState, useEffect, useRef } from "react";

export type Estado = { error?: string; ok?: string } | undefined;
type Accion = (estado: Estado, form: FormData) => Promise<Estado>;

/** Lo emite un formulario al guardarse bien: `CambiosSinGuardar` deja de contarlo como pendiente. */
export const EVENTO_GUARDADO = "formulario-guardado";
export function useAvisarGuardado(estado: Estado) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (estado?.ok) ref.current?.dispatchEvent(new Event(EVENTO_GUARDADO, { bubbles: true })); }, [estado]);
  return ref;
}

/**
 * Formulario de Server Action con mensaje de resultado. Funciona también sin JavaScript.
 *
 * React vacía el formulario al terminar la acción. `conservar` lo evita, para los que guardan lo elegido en su propio
 * estado: si no, las casillas quedan mostrando lo de antes.
 */
export function Formulario({ accion, boton, children, className = "formulario", secundario = false, confirmar, conservar = false }: {
  accion: Accion; boton: string; children?: React.ReactNode; className?: string; secundario?: boolean; confirmar?: string; conservar?: boolean;
}) {
  const [estado, ejecutar, pendiente] = useActionState(accion, undefined);
  const ref = useAvisarGuardado(estado);
  function enviar(e: React.FormEvent<HTMLFormElement>) {
    if (confirmar && !window.confirm(confirmar)) return e.preventDefault();
    if (!conservar) return;
    e.preventDefault();
    const datos = new FormData(e.currentTarget);
    startTransition(() => ejecutar(datos));
  }
  return <form ref={ref} action={ejecutar} className={className} onSubmit={enviar}>
    {children}
    <button className={secundario ? "secundario" : undefined} disabled={pendiente}>{pendiente ? "…" : boton}</button>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
    {estado?.ok && <p className="alerta ok" role="status">{estado.ok}</p>}
  </form>;
}

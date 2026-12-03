"use client";

/** Imprime la tarjeta (la hoja de estilos de impresión oculta el resto de la página). */
export function Imprimir() {
  return <button type="button" onClick={() => window.print()}>Imprimir</button>;
}

"use client";

/** Imprime la constancia (la hoja de estilos de impresión oculta el menú). Desde ahí se guarda como PDF. */
export function Imprimir() {
  return <button type="button" onClick={() => window.print()}>Imprimir o guardar como PDF</button>;
}

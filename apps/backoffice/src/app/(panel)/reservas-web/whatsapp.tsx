"use client";

/**
 * Doc 48: botón para escribirle a la clienta por WhatsApp con el mensaje ya armado. Abre wa.me en otra pestaña
 * y, si la fila tenía algo sin ver, lo marca como visto: quien le escribe ya la está atendiendo.
 */
export function BotonWhatsapp({ href, alAbrir }: { href: string; alAbrir?: () => Promise<void> }) {
  return <a className="boton secundario whatsapp" href={href} target="_blank" rel="noopener noreferrer"
    onClick={() => { void alAbrir?.(); }}>WhatsApp</a>;
}

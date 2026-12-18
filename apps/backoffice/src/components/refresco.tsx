"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Vuelve a pedir la pantalla cada tantos segundos (el tablero lo usan dos o tres recepcionistas a la
 * vez). Se pausa con la pestaña oculta, no pisa lo que alguien está escribiendo en un campo y espera mientras
 * haya abierto un desplegable marcado con `data-pausa-refresco`.
 */
export function Refresco({ segundos }: { segundos: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden) return;
      const foco = document.activeElement;
      if (foco instanceof HTMLInputElement || foco instanceof HTMLSelectElement || foco instanceof HTMLTextAreaElement) return;
      // Doc 48: un desplegable que se está usando (p. ej. «Cambiar profesional») se marca con data-pausa-refresco.
      if (document.querySelector("[data-pausa-refresco][open]")) return;
      router.refresh();
    }, segundos * 1000);
    return () => clearInterval(id);
  }, [router, segundos]);
  return null;
}

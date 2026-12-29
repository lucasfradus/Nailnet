import { useState } from "react";
import { urlImagen } from "./api";

/** Ancho en pantalla: la página tiene 720 px como máximo. */
const SIZES = "(min-width: 752px) 720px, 100vw";

/**
 * Foto de portada: la propia de la sede (se carga en el backoffice) o la general del portal. El navegador elige
 * el tamaño según la pantalla: un celular no baja la de 1600 px. Si la propia no carga, queda la general.
 */
export function FotoPortada({ ruta }: { ruta?: string | null }) {
  const [fallo, setFallo] = useState<string | null>(null);
  const propia = ruta && ruta !== fallo ? ruta : null;
  const [src, chica, media] = propia
    ? [urlImagen(propia)!, urlImagen(propia, 640)!, urlImagen(propia, 1080)!]
    : ["/portada.webp", "/portada-640.webp", "/portada-1080.webp"];
  return <img key={src} srcSet={`${chica} 640w, ${media} 1080w, ${src} 1600w`} sizes={SIZES} src={src} alt=""
    fetchPriority="high" onError={propia ? () => setFallo(propia) : undefined} />;
}

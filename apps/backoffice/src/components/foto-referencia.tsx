/** Miniatura de la foto de referencia que subió la clienta (doc 40); abre la foto grande en otra pestaña. */
export function FotoReferencia({ imagenId }: { imagenId: string }) {
  const ruta = `/api/referencias/${imagenId}`;
  return <a className="foto-referencia" href={ruta} target="_blank" rel="noopener noreferrer">
    <img src={`${ruta}?w=96`} alt="Foto de referencia de la clienta" loading="lazy" width={48} height={48} />
    Ver foto de referencia
  </a>;
}

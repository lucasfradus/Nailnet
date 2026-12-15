import { useEffect, useState } from "react";
import { LARGO_MAXIMO_OCASION_DETALLE, OCASIONES, PRESIONES, type Ocasion, type Presion, type RespuestasServicio, type ServicioPublico } from "@nailnet/contracts/publico";

/** Respuestas de un servicio del turno (doc 40). La foto viaja aparte, después de reservar. */
export type RespuestaItem = RespuestasServicio & { foto: File | null };
export const RESPUESTA_VACIA: RespuestaItem = { presion: null, ocasion: null, ocasionDetalle: null, foto: null };
export const conRespuestas = (r: RespuestaItem | undefined): r is RespuestaItem => !!r && !!(r.presion || r.ocasion);

/**
 * Lo que el servicio le pregunta a la clienta (presión, ocasión, foto de referencia). Todo opcional: tocar
 * de nuevo la opción elegida la desmarca. Sin preguntas no muestra nada.
 */
export function PreguntasServicio({ servicio, valor, onCambio }: { servicio: ServicioPublico; valor: RespuestaItem; onCambio: (v: RespuestaItem) => void }) {
  const preguntas = servicio.preguntas ?? [];
  if (!preguntas.length) return null;
  const cambiar = (parcial: Partial<RespuestaItem>) => onCambio({ ...valor, ...parcial });
  return <fieldset className="preferencia preguntas-servicio">
    <legend>Para {servicio.nombre} <span className="opcional">(opcional)</span></legend>
    {preguntas.includes("PRESION") && <div className="pregunta">
      <span id={`presion-${servicio.id}`}>¿Qué presión preferís?</span>
      <div className="chips" role="group" aria-labelledby={`presion-${servicio.id}`}>{(Object.keys(PRESIONES) as Presion[]).map(p =>
        <button type="button" key={p} className="chip" aria-pressed={valor.presion === p} onClick={() => cambiar({ presion: valor.presion === p ? null : p })}>{PRESIONES[p]}</button>)}</div>
    </div>}
    {preguntas.includes("OCASION") && <div className="pregunta">
      <span id={`ocasion-${servicio.id}`}>¿Para qué ocasión es?</span>
      <div className="chips" role="group" aria-labelledby={`ocasion-${servicio.id}`}>{(Object.keys(OCASIONES) as Ocasion[]).map(o =>
        <button type="button" key={o} className="chip" aria-pressed={valor.ocasion === o} onClick={() => cambiar({ ocasion: valor.ocasion === o ? null : o, ocasionDetalle: null })}>{OCASIONES[o]}</button>)}</div>
      {valor.ocasion === "OTRO" && <label>Contanos cuál<input maxLength={LARGO_MAXIMO_OCASION_DETALLE} value={valor.ocasionDetalle ?? ""} onChange={e => cambiar({ ocasionDetalle: e.target.value || null })} placeholder="Por ejemplo: cumpleaños de 15" /></label>}
    </div>}
    {preguntas.includes("FOTO_REFERENCIA") && <CampoFoto foto={valor.foto} onCambio={foto => cambiar({ foto })} />}
  </fieldset>;
}

function CampoFoto({ foto, onCambio }: { foto: File | null; onCambio: (f: File | null) => void }) {
  const [previa, setPrevia] = useState<string | null>(null);
  useEffect(() => {
    if (!foto) { setPrevia(null); return; }
    const url = URL.createObjectURL(foto);
    setPrevia(url);
    return () => URL.revokeObjectURL(url);
  }, [foto]);
  return <div className="pregunta">
    <span>¿Tenés una foto de referencia?</span>
    {previa
      ? <div className="foto-previa"><img src={previa} alt="Tu foto de referencia" /><button type="button" className="enlace" onClick={() => onCambio(null)}>Quitar</button></div>
      : <label className="subir-foto"><input type="file" accept="image/*" onChange={e => onCambio(e.target.files?.[0] ?? null)} /><span>Elegir foto</span></label>}
    <small>Un peinado o maquillaje que te guste. Solo la ve el equipo de la sede.</small>
  </div>;
}

/**
 * Achica la foto en el navegador antes de subirla (lado mayor 1600 px, JPEG): una foto de celular pesa varios
 * MB. Respeta la orientación de la cámara. Si el navegador no la puede leer, va la original: el servidor la
 * valida, la limpia y la achica igual.
 */
export async function reducirFoto(archivo: File, lado = 1600): Promise<Blob> {
  try {
    const imagen = await createImageBitmap(archivo, { imageOrientation: "from-image" });
    const escala = Math.min(1, lado / Math.max(imagen.width, imagen.height));
    const lienzo = document.createElement("canvas");
    lienzo.width = Math.round(imagen.width * escala); lienzo.height = Math.round(imagen.height * escala);
    lienzo.getContext("2d")!.drawImage(imagen, 0, 0, lienzo.width, lienzo.height);
    imagen.close();
    const reducida = await new Promise<Blob | null>(listo => lienzo.toBlob(listo, "image/jpeg", 0.85));
    if (reducida) return reducida;
  } catch { /* la original */ }
  return archivo;
}

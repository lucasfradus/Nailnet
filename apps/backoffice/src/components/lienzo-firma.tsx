"use client";
import { useEffect, useRef, useState } from "react";

/** Largo mínimo del trazo (en px de pantalla) para que cuente como firma y no como un toque. */
const TRAZO_MINIMO = 80;

/**
 * Recuadro para firmar con el dedo o el mouse: lo usan el consentimiento (doc 47) y los recibos (doc 60). La firma
 * viaja como PNG (data URL) en el campo oculto `firma`; el servidor la vuelve a validar.
 */
export function useLienzoFirma(bloqueado = false) {
  const lienzo = useRef<HTMLCanvasElement>(null);
  const ultimo = useRef<{ x: number; y: number } | null>(null);
  const [trazo, setTrazo] = useState(0);
  const [firma, setFirma] = useState("");

  // Resolución interna según la pantalla (hasta 2x): nítida en el celular sin que el PNG pese de más.
  function preparar() {
    const c = lienzo.current;
    if (!c) return;
    const escala = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = c.getBoundingClientRect();
    c.width = Math.round(width * escala);
    c.height = Math.round(height * escala);
    const ctx = c.getContext("2d")!;
    ctx.scale(escala, escala);
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#101828";
    setTrazo(0);
    setFirma("");
  }
  useEffect(preparar, []);

  const punto = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function empezar(e: React.PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    ultimo.current = punto(e);
  }
  function mover(e: React.PointerEvent<HTMLCanvasElement>) {
    const desde = ultimo.current;
    if (!desde) return;
    const p = punto(e), ctx = e.currentTarget.getContext("2d")!;
    ctx.beginPath();
    ctx.moveTo(desde.x, desde.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    setTrazo(t => t + Math.hypot(p.x - desde.x, p.y - desde.y));
    ultimo.current = p;
  }
  function terminar() {
    if (!ultimo.current) return;
    ultimo.current = null;
    setFirma(lienzo.current!.toDataURL("image/png"));
  }

  const firmo = trazo >= TRAZO_MINIMO && !!firma;
  return {
    firmo,
    campo: <>
      <input type="hidden" name="firma" value={firmo ? firma : ""} />
      <div className="lienzo-firma">
        <canvas ref={lienzo} aria-label="Recuadro para firmar" role="img"
          onPointerDown={empezar} onPointerMove={mover} onPointerUp={terminar} onPointerCancel={terminar} onPointerLeave={terminar} />
        {!trazo && <span className="lienzo-ayuda" aria-hidden="true">Firmá acá con el dedo o el mouse</span>}
      </div>
      <div className="en-linea">
        <button type="button" className="secundario" onClick={preparar} disabled={!trazo || bloqueado}>Borrar y firmar de nuevo</button>
      </div>
    </>,
  };
}

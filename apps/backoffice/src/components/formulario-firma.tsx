"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import type { Estado } from "./formulario";

type Accion = (estado: Estado, form: FormData) => Promise<Estado>;
/** Largo mínimo del trazo (en px de pantalla) para que cuente como firma y no como un toque. */
const TRAZO_MINIMO = 80;

/**
 * Consentimiento del staff (doc 47): recuadro para firmar con el dedo o el mouse, casilla «Leí y acepto» y envío.
 * La firma viaja como PNG (data URL) en un campo oculto; el servidor la vuelve a validar.
 */
export function FormularioFirma({ accion, versionId }: { accion: Accion; versionId: string }) {
  const [estado, ejecutar, pendiente] = useActionState(accion, undefined);
  const lienzo = useRef<HTMLCanvasElement>(null);
  const ultimo = useRef<{ x: number; y: number } | null>(null);
  const [trazo, setTrazo] = useState(0);
  const [firma, setFirma] = useState("");
  const [acepta, setAcepta] = useState(false);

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
  return <form action={ejecutar} className="formulario formulario-firma">
    <input type="hidden" name="versionId" value={versionId} />
    <input type="hidden" name="firma" value={firmo ? firma : ""} />
    <div className="lienzo-firma">
      <canvas ref={lienzo} aria-label="Recuadro para firmar" role="img"
        onPointerDown={empezar} onPointerMove={mover} onPointerUp={terminar} onPointerCancel={terminar} onPointerLeave={terminar} />
      {!trazo && <span className="lienzo-ayuda" aria-hidden="true">Firmá acá con el dedo o el mouse</span>}
    </div>
    <div className="en-linea">
      <button type="button" className="secundario" onClick={preparar} disabled={!trazo || pendiente}>Borrar y firmar de nuevo</button>
    </div>
    <label className="check"><input type="checkbox" checked={acepta} onChange={e => setAcepta(e.target.checked)} /> Leí el texto completo y lo acepto</label>
    <button disabled={!firmo || !acepta || pendiente}>{pendiente ? "Guardando…" : "Firmar y entrar"}</button>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
  </form>;
}

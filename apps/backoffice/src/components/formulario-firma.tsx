"use client";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import {
  type CampoFirmante, type DatosFirmante, CONDICIONES_FISCALES, ETIQUETAS_CAMPO, completarTexto,
} from "@nailnet/domain/consentimiento-staff";
import type { Estado } from "./formulario";
import { useFotosDni } from "./fotos-dni";

type Accion = (estado: Estado, form: FormData) => Promise<Estado>;
/** Largo mínimo del trazo (en px de pantalla) para que cuente como firma y no como un toque. */
const TRAZO_MINIMO = 80;

/** Cómo se ve y se tipea cada dato (doc 53). */
const ENTRADA: Record<CampoFirmante, React.InputHTMLAttributes<HTMLInputElement>> = {
  nombre: { autoComplete: "name", maxLength: 120, placeholder: "Como figura en tu DNI" },
  dni: { inputMode: "numeric", maxLength: 12, placeholder: "Solo números" },
  cuit: { inputMode: "numeric", maxLength: 14, placeholder: "11 números, con o sin guiones" },
  domicilio: { autoComplete: "street-address", maxLength: 200, placeholder: "Calle, número, localidad" },
  condicion_fiscal: {},
  cuenta: { maxLength: 30, autoCapitalize: "off", placeholder: "22 números o alias" },
};

/**
 * Consentimiento del staff (doc 47): el texto, recuadro para firmar con el dedo o el mouse, casilla «Leí y acepto»
 * y envío. La firma viaja como PNG (data URL) en un campo oculto; el servidor la vuelve a validar.
 * Doc 53: si el texto tiene marcadores ({{dni}}…), arriba se piden esos datos y el texto los muestra puestos a medida
 * que se escriben. El servidor los vuelve a validar y los guarda con la firma.
 * Doc 56: con `ladosDni`, también las fotos del DNI que faltan, obligatorias para firmar.
 */
export function FormularioFirma({ accion, versionId, texto, campos = [], inicial = {}, fecha, ladosDni = [] }: {
  accion: Accion; versionId: string; texto: string; campos?: CampoFirmante[]; inicial?: DatosFirmante; fecha: string; ladosDni?: ("FRENTE" | "DORSO")[];
}) {
  const [estado, ejecutar, pendiente] = useActionState(accion, undefined);
  // Controlados: si el servidor rechaza (un CUIT mal tipeado), no se borra lo escrito.
  const [datos, setDatos] = useState<DatosFirmante>(() => Object.fromEntries(campos.map(c => [c, inicial[c] ?? ""])));
  const lienzo = useRef<HTMLCanvasElement>(null);
  const ultimo = useRef<{ x: number; y: number } | null>(null);
  const [trazo, setTrazo] = useState(0);
  const [firma, setFirma] = useState("");
  const [acepta, setAcepta] = useState(false);
  const fotos = useFotosDni(ladosDni);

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
  // Envío a mano: con `action={…}` React vacía el formulario al terminar y, si el servidor rechaza (un CUIT mal
  // tipeado), la casilla «Leí y acepto» se ve destildada aunque el botón siga habilitado.
  function enviar(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const datosForm = new FormData(e.currentTarget);
    fotos.agregarA(datosForm);
    startTransition(() => ejecutar(datosForm));
  }
  return <form onSubmit={enviar} className="formulario formulario-firma">
    <input type="hidden" name="versionId" value={versionId} />
    {campos.length > 0 && <fieldset className="datos-firmante">
      <legend>Tus datos</legend>
      <p className="ayuda">Van en el texto que firmás. Revisalos: después de firmar no se pueden cambiar.</p>
      <div className="grilla">{campos.map(c => <label key={c}>{ETIQUETAS_CAMPO[c]}
        {c === "condicion_fiscal"
          ? <select name={`firmante_${c}`} value={datos[c] ?? ""} required onChange={e => setDatos(d => ({ ...d, [c]: e.target.value }))}>
            <option value="">Elegí…</option>{CONDICIONES_FISCALES.map(o => <option key={o}>{o}</option>)}
          </select>
          : <input name={`firmante_${c}`} value={datos[c] ?? ""} required {...ENTRADA[c]} onChange={e => setDatos(d => ({ ...d, [c]: e.target.value }))} />}
      </label>)}</div>
    </fieldset>}
    {ladosDni.length > 0 && <fieldset className="datos-firmante">
      <legend>Fotos de tu DNI</legend>
      <p className="ayuda">Las ve solo la administración de tu sede. Que se lean bien los números.</p>
      {fotos.campos}
    </fieldset>}
    <div className="texto-legal texto-consentimiento" tabIndex={0}>{completarTexto(texto, datos, fecha)}</div>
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
    {!fotos.completas && <p className="ayuda">Faltan las fotos de tu DNI, más arriba.</p>}
    <button disabled={!firmo || !acepta || !fotos.completas || pendiente}>{pendiente ? "Guardando…" : "Firmar y entrar"}</button>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
  </form>;
}

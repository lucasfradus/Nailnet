"use client";
import { startTransition, useActionState, useState } from "react";
import { nombrePrenda, type PrendaCatalogo } from "@nailnet/domain/uniformes";
import { useAvisarGuardado } from "@/components/formulario";
import { accionBajaUniforme, accionEntregarUniforme } from "./acciones";

type SedeEntrega = { id: string; nombre: string; hoy: string; stock: { productoId: string; cantidad: number }[] };
/** `prenda` es el id. */
type Propuesta = { prenda: string; talle: string | null; cantidad: number }[];
type PropsEntrega = { sedes: SedeEntrega[]; sedeInicial: string | null; catalogo: PrendaCatalogo[]; propuesta: Propuesta };

/** Con `action={…}` React vacía el formulario aunque el servidor lo rechace: se envía a mano. */
function useEnvio(accion: typeof accionBajaUniforme) {
  const [estado, ejecutar, pendiente] = useActionState(accion, undefined);
  const ref = useAvisarGuardado(estado);
  const enviar = (e: React.FormEvent<HTMLFormElement>, confirmar?: string | null) => {
    e.preventDefault();
    if (confirmar && !window.confirm(confirmar)) return;
    const datos = new FormData(e.currentTarget);
    startTransition(() => ejecutar(datos));
  };
  return { ref, enviar, pendiente, mensajes: <>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
    {estado?.ok && <p className="alerta ok" role="status">{estado.ok}</p>}
  </> };
}

/** Entregar uniformes a una persona. `id` cambia después de cada entrega: vuelve a proponer el juego. */
export function FormEntrega({ id, profesionalId, ...campos }: { id: string; profesionalId: string } & PropsEntrega) {
  const { ref, enviar, pendiente, mensajes } = useEnvio(accionEntregarUniforme);
  return <form ref={ref} onSubmit={e => enviar(e)} className="formulario">
    <input type="hidden" name="id" value={id} />
    <input type="hidden" name="profesionalId" value={profesionalId} />
    <CamposEntrega key={id} {...campos} />
    <button disabled={pendiente}>{pendiente ? "Guardando…" : "Registrar entrega"}</button>
    {mensajes}
  </form>;
}

function CamposEntrega({ sedes, sedeInicial, catalogo, propuesta }: PropsEntrega) {
  const [sedeId, setSede] = useState(sedes.some(s => s.id === sedeInicial) ? sedeInicial! : sedes[0]!.id);
  const [anterior, setAnterior] = useState(false);
  const sede = sedes.find(s => s.id === sedeId)!;
  const [fecha, setFecha] = useState(sede.hoy);
  const [filas, setFilas] = useState(() => (propuesta.length ? propuesta : [{ prenda: catalogo[0]!.id, talle: null, cantidad: 1 }]).map((p, i) => ({ clave: i, prenda: p.prenda, talle: p.talle ?? "", cantidad: String(p.cantidad) })));
  const cambiar = (clave: number, c: Partial<(typeof filas)[number]>) => setFilas(fs => fs.map(f => f.clave === clave ? { ...f, ...c } : f));
  // Si alguien sacó una prenda mientras se completaba el formulario, el servidor avisa.
  const de = (id: string) => catalogo.find(p => p.id === id) ?? catalogo[0]!;
  const hay = (prenda: string, talle: string) => { const t = de(prenda).talles.find(x => x.talle === talle); return sede.stock.find(s => s.productoId === t?.productoId)?.cantidad ?? 0; };
  const faltan = anterior ? [] : filas.filter(f => f.talle && Number(f.cantidad) > hay(f.prenda, f.talle));
  return <>
    <fieldset className="opciones-aviso"><legend>¿Qué cargás?</legend>
      <label className="check"><input type="radio" name="clase" value="nueva" checked={!anterior} onChange={() => { setAnterior(false); setFecha(sede.hoy); }} /> Una entrega: descuenta stock</label>
      <label className="check"><input type="radio" name="clase" value="anterior" checked={anterior} onChange={() => { setAnterior(true); setFecha(""); }} /> Lo que ya tiene: no descuenta stock</label>
    </fieldset>
    <div className="grilla">
      <label>Sede<select name="sedeId" value={sedeId} onChange={e => setSede(e.target.value)}>{sedes.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select></label>
      <label>{anterior ? "Fecha en que lo recibió" : "Fecha"}<input type="date" name="fecha" required max={sede.hoy} value={fecha} onChange={e => setFecha(e.target.value)} /></label>
    </div>
    <div className="uniforme-filas">{filas.map(f => <div key={f.clave} className="uniforme-fila">
      <select name="prenda" aria-label="Prenda" value={f.prenda} onChange={e => cambiar(f.clave, { prenda: e.target.value, talle: de(e.target.value).talles.some(t => t.talle === f.talle) ? f.talle : "" })}>{catalogo.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}</select>
      <select name="talle" aria-label={`Talle de ${de(f.prenda).nombre}`} required={Number(f.cantidad) > 0} value={f.talle} onChange={e => cambiar(f.clave, { talle: e.target.value })}>
        <option value="">Talle</option>
        {de(f.prenda).talles.map(({ talle: x }) => <option key={x} value={x}>{anterior ? x : `${x} (hay ${hay(f.prenda, x)})`}</option>)}
      </select>
      <input name="cantidad" type="number" inputMode="numeric" min={0} max={20} required aria-label={`Cantidad de ${de(f.prenda).nombre}`} value={f.cantidad} onChange={e => cambiar(f.clave, { cantidad: e.target.value })} />
      <button type="button" className="enlace" disabled={filas.length === 1} onClick={() => setFilas(fs => fs.filter(x => x.clave !== f.clave))} aria-label={`Quitar ${de(f.prenda).nombre} ${f.talle}`.trim()}>Quitar</button>
    </div>)}</div>
    <button type="button" className="secundario" onClick={() => setFilas(fs => [...fs, { clave: Math.max(...fs.map(f => f.clave)) + 1, prenda: catalogo[0]!.id, talle: "", cantidad: "1" }])}>+ Otra prenda o talle</button>
    {faltan.length > 0 && <p className="alerta aviso">No alcanza el stock de {sede.nombre}: {faltan.map(f => `${nombrePrenda({ prenda: de(f.prenda).nombre, talle: f.talle })} (hay ${hay(f.prenda, f.talle)})`).join(", ")}.</p>}
    <label>Nota (opcional)<input name="nota" maxLength={300} /></label>
  </>;
}

/** Devolución, rotura o pérdida de una prenda entregada. No se deshace: pide confirmación. */
export function FormBaja({ id, itemId, nombre, quedan, desde, hoy }: { id: string; itemId: string; nombre: string; quedan: number; desde: string; hoy: string }) {
  const { ref, enviar, pendiente, mensajes } = useEnvio(accionBajaUniforme);
  const [tipo, setTipo] = useState("DEVOLUCION");
  const conMotivo = tipo === "ROTURA" || tipo === "PERDIDA";
  return <form ref={ref} onSubmit={e => enviar(e, `¿Registrar esto para ${nombre}? No se puede deshacer.`)} className="formulario">
    <input type="hidden" name="id" value={id} />
    <input type="hidden" name="itemId" value={itemId} />
    <div className="grilla">
      <label>Qué pasó<select name="tipo" value={tipo} onChange={e => setTipo(e.target.value)}>
        <option value="DEVOLUCION">La devolvió: vuelve al stock</option>
        <option value="DESCARTE">La devolvió: se descarta</option>
        <option value="ROTURA">Se rompió</option>
        <option value="PERDIDA">La perdió</option>
      </select></label>
      <label>Cantidad<input name="cantidad" type="number" inputMode="numeric" min={1} max={quedan} required defaultValue={1} /></label>
      <label>Fecha<input name="fecha" type="date" required min={desde} max={hoy} defaultValue={hoy} /></label>
      <label>{conMotivo ? "Motivo" : "Motivo (opcional)"}<input name="motivo" required={conMotivo} minLength={3} maxLength={300} /></label>
    </div>
    <button className="secundario" disabled={pendiente}>{pendiente ? "Guardando…" : "Registrar"}</button>
    {mensajes}
  </form>;
}

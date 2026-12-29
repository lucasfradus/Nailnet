"use client";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { MAXIMO_SERVICIOS_RECEPCION } from "@nailnet/domain/disponibilidad";
import { BuscadorServicio, type ServicioBuscable } from "@/components/buscador-servicio";
import { accionAgregarEspera, accionBuscarFichas, type Ficha } from "./acciones";
import { nombreCompleto, type Tablero } from "./comun";

/**
 * «Llegó sin turno»: nombre, teléfono opcional, los servicios (aparece otro buscador al elegir uno, doc 63) y la profesional que pidió. Mientras se
 * escribe el nombre o el teléfono busca fichas (desde 3 letras, con una pausa entre teclas) para anotarla
 * con su ficha; si no, queda con solo el nombre y la ficha se completa al cobrar.
 */
export function AltaSinTurno({ tablero, sedeId, categorias, pedida, setPedida, nombreRef, pista, onAnotada }: {
  tablero: Tablero; sedeId: string; categorias: Record<string, string>; pedida: string; setPedida: (id: string) => void;
  nombreRef: React.RefObject<HTMLInputElement | null>; pista: (id: string) => string; onAnotada: (id: string) => void;
}) {
  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [pide, setPide] = useState<string[]>([]);
  const [ficha, setFicha] = useState<Ficha | null>(null);
  const [consulta, setConsulta] = useState("");
  const [resultado, setResultado] = useState<{ consulta: string; fichas: Ficha[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repetida, setRepetida] = useState<{ id: string; nombre: string; mensaje: string; form: FormData } | null>(null);
  const [pendiente, iniciar] = useTransition();
  const servicios: ServicioBuscable[] = tablero.servicios.map(s => ({ ...s, categoria: categorias[s.id] ?? "Servicios" }));

  useEffect(() => {
    const q = consulta.trim();
    if (ficha || q.length < 3) return;
    let vigente = true;
    const t = setTimeout(async () => {
      const fichas = await accionBuscarFichas(q);
      if (vigente) setResultado({ consulta: q, fichas });
    }, 350);
    return () => { vigente = false; clearTimeout(t); };
  }, [consulta, ficha]);
  const sugeridas = !ficha && resultado && resultado.consulta === consulta.trim() ? resultado.fichas : null;

  const usar = (f: Ficha) => {
    setFicha(f);
    setNombre(nombreCompleto(f));
    if (f.telefono) setTelefono(f.telefono);
  };
  const limpiar = () => { setNombre(""); setTelefono(""); setPide([]); setFicha(null); setConsulta(""); setResultado(null); setPedida(""); setRepetida(null); };
  const enviar = (form: FormData) => {
    setError(null);
    iniciar(async () => {
      const r = await accionAgregarEspera(undefined, form);
      // Doc 49: ya estaba anotada. Se ofrece elegir esa espera o, si es otra persona, anotarla igual.
      if (r.repetida) { setRepetida({ ...r.repetida, mensaje: r.error ?? "", form }); return; }
      if (r.error || !r.id) { setError(r.error ?? "No se pudo anotar"); return; }
      limpiar();
      onAnotada(r.id);
    });
  };
  const anotar = (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (!nombre.trim()) { setError("Indicá el nombre de la clienta"); return; }
    if (!pide.length) { setError("Elegí al menos un servicio"); return; }
    setRepetida(null);
    enviar(new FormData(ev.currentTarget));
  };
  const anotarIgual = () => {
    if (!repetida) return;
    const form = repetida.form;
    form.set("igual", "1");
    setRepetida(null);
    enviar(form);
  };
  const elegirRepetida = () => {
    if (!repetida) return;
    const id = repetida.id;
    limpiar();
    onAnotada(id);
  };

  return <form className="salon-alta" onSubmit={anotar} aria-labelledby="t-alta" noValidate>
    <h2 className="salon-titulo" id="t-alta">Llegó sin turno</h2>
    <input type="hidden" name="sedeId" value={sedeId} />
    <input type="hidden" name="clienteId" value={ficha?.id ?? ""} />
    <label>Nombre<input ref={nombreRef} name="nombre" required maxLength={80} autoComplete="off" placeholder="Nombre de la clienta" value={nombre}
      onChange={e => { setNombre(e.target.value); setConsulta(e.target.value); }} /></label>
    <label><span>Teléfono <span className="opcional">(opcional)</span></span><input name="telefono" inputMode="tel" maxLength={40} autoComplete="off" value={telefono}
      onChange={e => { setTelefono(e.target.value); setConsulta(e.target.value); }} /></label>
    {ficha ? <div className="salon-ficha" role="status">
      <span><strong>Con ficha</strong> · <Link href={`/clientes/${ficha.id}`} target="_blank">{nombreCompleto(ficha)}</Link>{ficha.telefono ? ` · ${ficha.telefono}` : ""}</span>
      <button type="button" className="secundario" onClick={() => setFicha(null)}>Quitar</button>
    </div> : sugeridas && (sugeridas.length ? <div className="salon-sugeridas">
      <p className="ayuda">¿Ya tiene ficha?</p>
      <ul>{sugeridas.map(f => <li key={f.id}><button type="button" className="secundario" onClick={() => usar(f)}>
        <span>{nombreCompleto(f)}</span><small>{[f.telefono, f.email].filter(Boolean).join(" · ") || "Sin contacto"}</small>
      </button></li>)}</ul>
    </div> : <p className="ayuda">Ninguna ficha coincide: se anota sin ficha.</p>)}
    {[...pide, ""].slice(0, MAXIMO_SERVICIOS_RECEPCION).map((elegido, i) => <BuscadorServicio key={i} id={`s_${i}`} valor={elegido} pista={pista}
      servicios={servicios.filter(s => s.id === elegido || !pide.includes(s.id))} placeholder={i === 0 ? "Servicio…" : "+ Otro servicio (opcional)"}
      onElegir={s => setPide(xs => (i < xs.length ? xs.map((x, n) => (n === i ? s : x)) : [...xs, s]).filter(Boolean))} />)}
    <label><span>Pidió a <span className="opcional">(opcional)</span></span>
      <select name="profesionalId" value={pedida} onChange={e => setPedida(e.target.value)}>
        <option value="">Cualquiera del staff</option>
        {tablero.profesionales.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
      </select>
    </label>
    <p className="ayuda">Con varios servicios, los que sentás juntos empiezan a la vez, cada uno con otra persona del staff. También podés sentar algunos y dejar el resto esperando.</p>
    <button disabled={pendiente}>{pendiente ? "Anotando…" : "Anotar y elegir quién la atiende"}</button>
    {error && <p className="alerta error" role="alert">{error}</p>}
    {repetida && <div className="alerta aviso" role="alert">
      <p>{repetida.mensaje}</p>
      <div className="acciones">
        <button type="button" disabled={pendiente} onClick={elegirRepetida}>Es la misma: elegir a {repetida.nombre}</button>
        <button type="button" className="secundario" disabled={pendiente} onClick={anotarIgual}>Es otra persona: anotarla igual</button>
      </div>
    </div>}
  </form>;
}

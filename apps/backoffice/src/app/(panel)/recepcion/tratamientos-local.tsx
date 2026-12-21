"use client";
import { useState, useTransition } from "react";
import { BuscadorServicio } from "@/components/buscador-servicio";
import { Formulario } from "@/components/formulario";
import { accionSalida, accionSumar } from "./acciones";
import { Candidatas, catalogoBuscable, enElLocal } from "./candidatas";
import { nombreCompleto, type Tablero } from "./comun";
import { reglas, type Disponible, type Profesional } from "./salon-reglas";

/**
 * Entrada y salida en Tratamientos: quién está en el local, con su «Salida» (la entrada sigue en «No llegaron»).
 *
 * Doc 52: a quien está en sesión se le puede sumar un servicio («+ servicio»), de cualquiera de los dos
 * universos: la clienta de la cabina que pide también manos. Como en el salón, empieza ya con otra persona del
 * staff que esté en el local y queda en la misma comanda; el servidor revalida (y avisa si falta la cabina).
 */
export function EnElLocal({ tablero, disponibles, ahora, categorias }: {
  tablero: Tablero; disponibles: Disponible[]; ahora: number; categorias: Record<string, string>;
}) {
  const tz = tablero.timezone;
  const hora = (d: Date | number) => new Date(d).toLocaleTimeString("es-AR", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const r = reglas({ tablero, disponibles, ahora, hora });
  const catalogo = catalogoBuscable(tablero, categorias);
  const libresLocal = tablero.staff.filter(p => p.presencia && !p.presencia.otraSede && !p.atencion);
  const aca = tablero.profesionales.filter(enElLocal);

  const [sumando, setSumando] = useState<{ de: string; reservaId: string; servicioId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [pendiente, iniciar] = useTransition();
  // Sobrevive a la actualización automática mientras siga la misma sesión.
  const origen = sumando ? aca.find(p => p.id === sumando.de && p.atencion?.reservaId === sumando.reservaId) ?? null : null;

  const abrir = (p: Profesional) => {
    setError(null); setAviso(null);
    setSumando(s => s?.de === p.id ? null : { de: p.id, reservaId: p.atencion!.reservaId, servicioId: "" });
  };
  const sumar = (p: Profesional) => {
    if (!origen || !sumando?.servicioId || pendiente) return;
    const ev = r.ahoraPara(p, sumando.servicioId);
    if (ev.nivel === "no") return;
    const a = origen.atencion!, s = sumando.servicioId;
    const clienta = a.cliente ? nombreCompleto(a.cliente) : a.clienteProvisional ?? "la clienta";
    setError(null);
    iniciar(async () => {
      const res = await accionSumar(a.reservaId, s, p.id, ev.nivel === "pisa");
      if (res.error) { setError(res.error); return; }
      setSumando(null);
      setAviso(`Se sumó ${r.nombreServicio(s)} con ${p.nombre} a la comanda de ${clienta}.`);
    });
  };

  return <>
    <h2 className="subtitulo">En el local</h2>
    {aviso && <p className="alerta ok" role="status">{aviso}</p>}
    {!aca.length ? <p className="intro">Todavía no marcaste la entrada de nadie del staff (abajo, en «No llegaron»).</p> : <div className="tabla">{aca.map(p => {
      const abierta = origen?.id === p.id;
      return <article key={p.id} className="fila">
        <div className="fila-cabecera">
          <h2>{p.nombre} <span className={`tag ${p.atencion ? "estado-pendiente_pago" : "estado-confirmada"}`}>{p.atencion ? `En sesión hasta ${hora(p.atencion.finEstimado)}` : "Libre"}</span></h2>
          <div className="en-linea">
            {p.atencion && !p.atencion.enOtraSede && <button type="button" className="secundario" aria-pressed={abierta} disabled={pendiente} onClick={() => abrir(p)}>+ servicio</button>}
            {p.presencia && !p.atencion && <Formulario accion={accionSalida} boton="Salida" className="en-linea" secundario confirmar={`¿Marcar la salida de ${p.nombre}?`}><input type="hidden" name="presenciaId" value={p.presencia.id} /></Formulario>}
          </div>
        </div>
        {abierta && sumando && <div className="salon-sumar" role="region" aria-label={`Sumar un servicio a la sesión de ${p.nombre}`}>
          <p className="ayuda">{sumando.servicioId ? "Elegí a quien lo hace: empieza ya, en la misma comanda." : "Elegí el servicio (de cualquier pestaña) y después a quien lo hace."}</p>
          <BuscadorServicio id={`sumar-${p.id}`} servicios={catalogo} valor={sumando.servicioId} placeholder="Servicio…"
            pista={id => { const n = libresLocal.filter(x => r.ahoraPara(x, id).nivel === "puede").length; return n ? `${n} libre${n > 1 ? "s" : ""}` : "nadie libre"; }}
            onElegir={id => { setError(null); setSumando({ ...sumando, servicioId: id }); }} />
          {sumando.servicioId && <Candidatas servicioId={sumando.servicioId} tablero={tablero} excluir={[p.id]} conTarjeta={[]} titulo="En el local"
            evaluar={x => r.ahoraPara(x, sumando.servicioId)} etiqueta={x => `Sumar con ${x.nombre}`} nombreServicio={r.nombreServicio} pendiente={pendiente} elegir={sumar} />}
          {pendiente && <span role="status">Un momento…</span>}
          {error && <p className="alerta error" role="alert">{error}</p>}
          <button type="button" className="secundario" onClick={() => { setSumando(null); setError(null); }}>Cancelar</button>
        </div>}
      </article>;
    })}</div>}
  </>;
}

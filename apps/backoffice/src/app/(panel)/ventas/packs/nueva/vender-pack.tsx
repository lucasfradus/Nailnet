"use client";
import { useActionState, useState } from "react";
import { aCentavos } from "@nailnet/domain/catalogo";
import { textoAjuste, totalesConMedio, type Redondeo } from "@nailnet/domain/medios-pago";
import type { Estado } from "@/components/formulario";

type Pack = { id: string; nombre: string; servicio: string; sesiones: string; precio: string; vigenciaDias: number };
type Medio = { id: string; nombre: string; tipo: string; ajuste: string };
const $ = (c: bigint) => `$${(c / 100n).toLocaleString("es-AR")}${c % 100n ? `,${(c % 100n).toString().padStart(2, "0")}` : ""}`;

/** Elegir el pack y cómo paga. Los totales salen de las mismas funciones que usa el servidor. */
export function VenderPack(p: { accion: (e: Estado, f: FormData) => Promise<Estado>; sedeId: string; clienteId: string; clave: string; packs: Pack[]; medios: Medio[]; redondeo: Redondeo; cajaAbierta: boolean }) {
  const [estado, enviar, pendiente] = useActionState(p.accion, undefined);
  const [packId, setPackId] = useState(p.packs.length === 1 ? p.packs[0]!.id : "");
  const [medioId, setMedioId] = useState("");
  const pack = p.packs.find(x => x.id === packId), elegido = p.medios.find(m => m.id === medioId);
  const total = (m: Medio) => {
    if (!pack) return null;
    const t = totalesConMedio([{ cantidad: 1000n, lista: aCentavos(pack.precio), editado: null }], { id: m.id, ajuste: BigInt(m.ajuste) }, p.redondeo, 0n, 0n);
    return "error" in t ? null : t.aCobrar;
  };
  const sinCaja = elegido?.tipo === "EFECTIVO" && !p.cajaAbierta;
  return <form action={enviar} onReset={e => e.preventDefault()} className="formulario cobro-rapido">
    <input type="hidden" name="sedeId" value={p.sedeId} /><input type="hidden" name="clienteId" value={p.clienteId} /><input type="hidden" name="clave" value={p.clave} /><input type="hidden" name="medio" value={medioId} />
    <section className="cobro-bloque" aria-labelledby="p-pack">
      <h2 id="p-pack" className="cobro-titulo">¿Qué pack?</h2>
      <label className="campo">Pack<select name="packId" value={packId} onChange={e => setPackId(e.target.value)} required>
        <option value="" disabled>Elegí el pack</option>
        {p.packs.map(x => <option key={x.id} value={x.id}>{x.nombre} · {x.sesiones} de {x.servicio}</option>)}
      </select></label>
      {pack && <p className="ayuda">Se usa dentro de los {pack.vigenciaDias} días desde el primer turno. Es personal y solo de esta sede.</p>}
    </section>
    <section className="cobro-bloque" aria-labelledby="p-pago">
      <h2 id="p-pago" className="cobro-titulo">¿Cómo paga?</h2>
      <div className="cobro-medios" role="radiogroup" aria-label="Medio de pago">{p.medios.map(m => { const t = total(m); return <button key={m.id} type="button" role="radio" aria-checked={m.id === medioId} aria-label={`${m.nombre}: ${t === null ? "elegí el pack" : $(t)}`} className={`cobro-medio${m.id === medioId ? " elegido" : ""}`} onClick={() => setMedioId(m.id)}>
        <span className="cobro-medio-nombre">{m.nombre} <small>{textoAjuste(BigInt(m.ajuste))}</small></span>
        <span className="cobro-medio-total">{t === null ? "—" : $(t)}</span>
      </button>; })}</div>
      <label>Referencia <span className="opcional">(opcional)</span><input name="referencia" maxLength={120} autoComplete="off" placeholder="N.º de operación, últimos dígitos…" /></label>
      {sinCaja && <p className="alerta error">No hay caja abierta: para cobrar en efectivo abrí la caja primero.</p>}
      {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
      <button type="submit" disabled={pendiente || !elegido || !pack || sinCaja}>{pendiente ? "Registrando…" : elegido && pack ? `Vender y cobrar ${$(total(elegido) ?? 0n)}` : "Elegí el pack y cómo paga"}</button>
    </section>
  </form>;
}

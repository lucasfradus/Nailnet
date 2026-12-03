"use client";
import { useActionState, useRef, useState } from "react";
import { aCentavos } from "@nailnet/domain/catalogo";
import { MAX_SERVICIOS_GIFT_CARD } from "@nailnet/domain/gift-cards";
import { textoAjuste, totalesConMedio, type LineaPrecio, type Redondeo } from "@nailnet/domain/medios-pago";
import type { Estado } from "@/components/formulario";
import { BuscadorServicio } from "@/components/buscador-servicio";

type Servicio = { id: string; nombre: string; categoria: string; duracionMinutos: number; precioLista: string; fijos: Record<string, string> };
type Medio = { id: string; nombre: string; tipo: string; ajuste: string };

const centavos = (s: string) => aCentavos(s) ?? 0n;
const $ = (c: bigint) => `$${(c / 100n).toLocaleString("es-AR")}${c % 100n ? `,${(c % 100n).toString().padStart(2, "0")}` : ""}`;

/**
 * Venta de una gift card (doc 35). Los servicios se eligen con el buscador; cada botón de «¿Cómo paga?»
 * muestra el total con el precio de ese medio, calculado con las mismas funciones que usa el servidor.
 * Se cobra todo en el acto con el medio elegido.
 */
export function VenderGiftCard(p: { accion: (e: Estado, f: FormData) => Promise<Estado>; sedeId: string; sede: string; clave: string; servicios: Servicio[]; medios: Medio[]; redondeo: Redondeo; cajaAbierta: boolean }) {
  const [estado, enviar, pendiente] = useActionState(p.accion, undefined);
  const contador = useRef(1);
  const [filas, setFilas] = useState([{ clave: 0, servicioId: "" }]);
  const [medioId, setMedioId] = useState<string | null>(null);
  const porId = new Map(p.servicios.map(s => [s.id, s]));
  const elegidos = filas.filter(f => f.servicioId).map(f => porId.get(f.servicioId)!).filter(Boolean);
  const lineas: LineaPrecio[] = elegidos.map(s => ({ cantidad: 1000n, lista: centavos(s.precioLista), fijos: Object.fromEntries(Object.entries(s.fijos).map(([m, v]) => [m, centavos(v)])), editado: null }));
  const total = (m: Medio) => { if (!lineas.length) return null; const t = totalesConMedio(lineas, { id: m.id, ajuste: BigInt(m.ajuste) }, p.redondeo, 0n, 0n); return "error" in t ? null : t.aCobrar; };
  const elegido = p.medios.find(m => m.id === medioId) ?? null;
  const sinCaja = elegido?.tipo === "EFECTIVO" && !p.cajaAbierta;

  return <form action={enviar} className="formulario cobro-rapido">
    <input type="hidden" name="sedeId" value={p.sedeId} /><input type="hidden" name="clave" value={p.clave} />
    {medioId && <input type="hidden" name="medio" value={medioId} />}

    <section className="cobro-bloque" aria-labelledby="g-servicios">
      <h2 id="g-servicios" className="cobro-titulo">¿Qué regala?</h2>
      {filas.map((f, i) => <div key={f.clave} className="producto-linea">
        <BuscadorServicio id={`gc_servicio_${i}`} servicios={p.servicios} valor={f.servicioId} placeholder="Buscá el servicio"
          pista={id => `lista ${$(centavos(porId.get(id)?.precioLista ?? "0"))}`}
          onElegir={id => setFilas(s => s.map(x => x.clave === f.clave ? { ...x, servicioId: id } : x))} />
        {filas.length > 1 && <button type="button" className="quitar" aria-label={`Quitar el servicio ${i + 1}`} onClick={() => setFilas(s => s.filter(x => x.clave !== f.clave))}>×</button>}
      </div>)}
      {filas.length < MAX_SERVICIOS_GIFT_CARD && <button type="button" className="secundario agregar" onClick={() => setFilas(s => [...s, { clave: contador.current++, servicioId: "" }])}>+ Agregar servicio</button>}
      <p className="ayuda">Cada servicio se canjea una vez, en {p.sede}, dentro de los 6 meses. Cubre el servicio aunque después suba de precio.</p>
    </section>

    <section className="cobro-bloque" aria-labelledby="g-datos">
      <h2 id="g-datos" className="cobro-titulo">¿Para quién?</h2>
      <div className="grilla">
        <label>Quién la compra<input name="comprador" required maxLength={80} autoComplete="off" /></label>
        <label><span>Para <span className="opcional">(opcional)</span></span><input name="destinatario" maxLength={80} autoComplete="off" /></label>
        <label><span>Email para mandarle el código <span className="opcional">(opcional)</span></span><input name="email" type="email" maxLength={254} autoComplete="off" /></label>
        <label><span>Mensaje <span className="opcional">(opcional)</span></span><input name="mensaje" maxLength={300} autoComplete="off" placeholder="¡Feliz cumple!" /></label>
      </div>
      <p className="ayuda">Sin email, el código se entrega impreso o se dicta. El código lo puede usar quien lo tenga.</p>
    </section>

    <section className="cobro-bloque" aria-labelledby="g-pago">
      <h2 id="g-pago" className="cobro-titulo">¿Cómo paga?</h2>
      <div className="cobro-medios" role="radiogroup" aria-label="Medio de pago">{p.medios.map(m => { const t = total(m); return <button key={m.id} type="button" role="radio" aria-checked={m.id === medioId} aria-label={`${m.nombre}: ${t === null ? "elegí los servicios" : $(t)}`} className={`cobro-medio${m.id === medioId ? " elegido" : ""}`} onClick={() => setMedioId(m.id)}>
        <span className="cobro-medio-nombre">{m.nombre} <small>{textoAjuste(BigInt(m.ajuste))}</small></span>
        <span className="cobro-medio-total">{t === null ? "—" : $(t)}</span>
      </button>; })}</div>
      <label>Referencia <span className="opcional">(opcional)</span><input name="referencia" maxLength={120} autoComplete="off" placeholder="N.º de operación, últimos dígitos…" /></label>
      {sinCaja && <p className="alerta error">No hay caja abierta: para cobrar en efectivo abrí la caja primero.</p>}
      {estado && "error" in estado && <p className="alerta error" role="alert">{estado.error}</p>}
      <button type="submit" disabled={pendiente || !elegido || !lineas.length || sinCaja}>{pendiente ? "Registrando…" : elegido && lineas.length ? `Vender y cobrar ${$(total(elegido) ?? 0n)}` : "Elegí los servicios y cómo paga"}</button>
    </section>
  </form>;
}

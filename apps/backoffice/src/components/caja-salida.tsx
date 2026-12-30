"use client";
import { useEffect, useRef, useState } from "react";
import { TIPO_CUENTA_ETIQUETA, medioValidoParaCuenta, type TipoCuenta } from "@nailnet/domain/cuentas";
import { MEDIOS_PAGO_GASTO, type MedioPagoGasto } from "@nailnet/domain/gastos";
import { TIPO_MEDIO_ETIQUETA } from "@nailnet/domain/medios-pago";

export type CajaElegible = { id: string; nombre: string; tipo: TipoCuenta };

/**
 * De qué caja sale un gasto, un sueldo o un adelanto (doc 66) y con qué medio: según la caja elegida, quedan los medios
 * posibles. `cuentaId` vacío = no sale de ninguna caja de la sede.
 */
export function CajaSalida(p: { cajas: CajaElegible[]; cajaAbierta: boolean }) {
  // Al guardar, React vacía el formulario: los dos campos vuelven a empezar juntos, sin mostrar una cosa y enviar otra.
  const [vuelta, setVuelta] = useState(0);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = ref.current?.closest("form"), alVaciar = () => setVuelta(v => v + 1);
    form?.addEventListener("reset", alVaciar);
    return () => form?.removeEventListener("reset", alVaciar);
  }, []);
  return <><span ref={ref} hidden /><Campos key={vuelta} {...p} /></>;
}

function Campos({ cajas, cajaAbierta }: { cajas: CajaElegible[]; cajaAbierta: boolean }) {
  // Con la caja de recepción cerrada no se puede sacar de ahí: arranca en «ninguna», como antes.
  const [id, setId] = useState(() => cajaAbierta ? cajas.find(c => c.tipo === "RECEPCION")?.id ?? "" : "");
  const [medio, setMedio] = useState<MedioPagoGasto>("EFECTIVO");
  const caja = cajas.find(c => c.id === id);
  const medios = MEDIOS_PAGO_GASTO.filter(m => !caja || medioValidoParaCuenta(caja.tipo, m));
  return <>
    <label>¿De qué caja sale?<select name="cuentaId" value={id} onChange={e => {
      setId(e.target.value);
      const nueva = cajas.find(c => c.id === e.target.value);
      if (nueva && !medioValidoParaCuenta(nueva.tipo, medio)) setMedio(nueva.tipo === "DIGITAL" ? "TRANSFERENCIA" : "EFECTIVO");
    }}>
      {cajas.map(c => <option key={c.id} value={c.id} disabled={c.tipo === "RECEPCION" && !cajaAbierta}>{c.nombre}{c.tipo === "RECEPCION" ? cajaAbierta ? "" : " (está cerrada)" : ` (${TIPO_CUENTA_ETIQUETA[c.tipo].toLowerCase()})`}</option>)}
      <option value="">Ninguna: no se descuenta de una caja</option>
    </select>{caja && medios.length === 1 && <small>¿Por transferencia? Elegí la cuenta de la que sale, o «Ninguna» si no está cargada.</small>}</label>
    <label>Medio<select name="medioPago" value={medio} onChange={e => setMedio(e.target.value as MedioPagoGasto)}>{medios.map(m => <option key={m} value={m}>{TIPO_MEDIO_ETIQUETA[m]}</option>)}</select></label>
  </>;
}

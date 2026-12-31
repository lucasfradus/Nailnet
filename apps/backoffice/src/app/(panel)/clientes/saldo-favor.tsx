import Link from "next/link";
import type { saldoAFavorDeFicha } from "@nailnet/database/saldo-favor";
import { instante, pesos } from "../ventas/comun";

type Sedes = Awaited<ReturnType<typeof saldoAFavorDeFicha>>;
const MOVIMIENTO: Record<Sedes[number]["movimientos"][number]["tipo"], string> = {
  ACREDITACION: "Seña de un turno cancelado", USO: "Usado en una venta", DEVOLUCION_USO: "Volvió al anularse la venta", RETIRO: "Retirado",
};

/** Saldo a favor de la clienta por sede, con cómo se formó (doc 68). Sin movimientos no se muestra nada. */
export function SaldoAFavor({ sedes, verVentas }: { sedes: Sedes; verVentas: boolean }) {
  if (!sedes.length) return null;
  return <>
    <h2 className="subtitulo">Saldo a favor</h2>
    <p className="ayuda">Señas de turnos que se cancelaron. Se descuentan al cobrarle en la misma sede. Para devolverle la plata, hacelo desde Mercado Pago: el saldo baja solo.</p>
    <div className="tabla">{sedes.map(s => <article key={s.sedeId} className="fila">
      <div className="fila-cabecera"><h2>{s.sede}</h2><span className="tag">{pesos(s.saldo)}</span></div>
      <details><summary>Ver movimientos</summary><ul>{s.movimientos.map(m => <li key={m.id}>
        {instante(m.en, s.timezone)} · {MOVIMIENTO[m.tipo]}{m.turno ? ` (${instante(m.turno, s.timezone)})` : ""}{m.motivo ? `: ${m.motivo}` : ""} · <strong>{pesos(m.monto)}</strong>
        {m.ventaId && verVentas && <> · <Link href={`/ventas/${m.ventaId}`}>Ver venta</Link></>}
      </li>)}</ul></details>
    </article>)}</div>
  </>;
}

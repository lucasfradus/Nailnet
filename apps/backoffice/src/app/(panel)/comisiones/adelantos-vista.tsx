import { formatoPesos } from "@nailnet/domain/ventas";
import type { miSaldo } from "@nailnet/database/liquidaciones";
import type { SolicitudAdelanto } from "@nailnet/database/solicitudes-adelanto";
import { fechaCorta } from "./vista";

// Pedidos de adelanto y saldo a cobrar (doc 55).

type Saldo = NonNullable<Awaited<ReturnType<typeof miSaldo>>>;

export const ESTADO_PEDIDO: Record<SolicitudAdelanto["estado"], { etiqueta: string; clase: string }> = {
  PENDIENTE: { etiqueta: "Espera aprobación", clase: "estado-pendiente" },
  APROBADA: { etiqueta: "Aprobado, a pagar", clase: "estado-pendiente" },
  PAGADA: { etiqueta: "Pagado", clase: "estado-completada" },
  RECHAZADA: { etiqueta: "Rechazado", clase: "estado-anulada" },
  CANCELADA: { etiqueta: "Cancelado", clase: "sin-comision" },
};

const cuando = (d: Date) => new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** Un pedido en una lista: de quién (o cuándo, en los propios), motivo, monto, estado y lo que se le pase (acciones). */
export function FilaPedido({ s, propio = false, mostrarSede = false, detalle, children }: { s: SolicitudAdelanto; propio?: boolean; mostrarSede?: boolean; detalle?: React.ReactNode; children?: React.ReactNode }) {
  const e = ESTADO_PEDIDO[s.estado];
  const cerrado = s.estado === "RECHAZADA" || s.estado === "CANCELADA";
  return <article className={`fila comision-servicio${cerrado ? " apagada" : ""}`}>
    <div>
      <h2>{propio ? `Pedido del ${cuando(s.pedidaEn)}` : s.profesional.nombre}</h2>
      <p>{[propio ? null : `Pedido el ${cuando(s.pedidaEn)}${s.cargadaPorOtro ? " por la administración" : ""}`, mostrarSede ? s.sede : null, s.motivo].filter(Boolean).join(" · ") || "Sin motivo"}</p>
      {s.motivoRechazo && <p>Motivo del rechazo: {s.motivoRechazo}</p>}
      {detalle}
      {children}
    </div>
    <div className="comision-importe">
      <strong>{formatoPesos(s.monto)}</strong>
      <span className={`tag ${e.clase}`}>{e.etiqueta}</span>
    </div>
  </article>;
}

/** Monto y motivo de un pedido, para los dos formularios que lo cargan. */
export const CamposPedido = () => <>
  <label>Monto<input name="monto" inputMode="decimal" required placeholder="Ej.: 20000" /></label>
  <label>Motivo (opcional)<input name="motivo" maxLength={200} placeholder="Ej.: a cuenta de la quincena" /></label>
</>;

/** «Tu saldo a cobrar»: lo generado sin liquidar hasta hoy, menos los adelantos, con la cuenta a la vista por sede. */
export function TarjetaSaldo({ saldo }: { saldo: Saldo }) {
  const varias = saldo.porSede.length > 1;
  return <>
    <div className="comision-total" id="saldo">
      <p>Tu saldo a cobrar</p>
      <strong>{formatoPesos(saldo.aCobrar)}</strong>
      <small>Lo que generaste hasta hoy y todavía no se liquidó, menos tus adelantos</small>
      {saldo.enLiquidacion > 0n && <small>Además tenés {formatoPesos(saldo.enLiquidacion)} en liquidaciones cargadas que falta que te paguen</small>}
    </div>
    <details className="desplegable" open>
      <summary>Cómo se calcula</summary>
      {saldo.porSede.map(s => {
        const lineas: [string, bigint][] = [
          ["Comisiones de servicios cobrados", s.comisiones.monto],
          ["Descuentos de lo ya liquidado (servicios anulados o corregidos)", s.ajustes.monto],
          ["Hasta llegar al mínimo garantizado", s.minimo],
          ["Sueldo", s.sueldo],
          [`Horas trabajadas (${Math.floor(s.minutos / 60)} h ${s.minutos % 60} min)`, s.horas],
          ["Adelantos por descontar", -s.porDescontar],
        ];
        return <div key={s.sedeId} className="saldo-sede">
          <p className="ayuda">{varias ? <><strong>{s.sede}</strong> · </> : null}Desde el {fechaCorta(s.desde)} hasta hoy</p>
          <dl className="cuenta">
            {lineas.filter(([, monto], i) => i === 0 || monto !== 0n).map(([texto, monto]) => <div key={texto}><dt>{texto}</dt><dd>{monto < 0n ? `− ${formatoPesos(-monto)}` : formatoPesos(monto)}</dd></div>)}
            <div className="cuenta-total"><dt>A cobrar</dt><dd>{formatoPesos(s.aCobrar)}</dd></div>
          </dl>
          {s.generado < 0n && <p className="ayuda">Los descuentos superan lo que generaste: {formatoPesos(-s.generado)} quedan para la próxima.</p>}
          {s.porDescontar > 0n && s.porDescontar > s.generado && <p className="ayuda">Tus adelantos superan lo que generaste: {formatoPesos(s.porDescontar - (s.generado > 0n ? s.generado : 0n))} quedan para descontar más adelante.</p>}
          {s.pendientes.comision > 0n && <p className="ayuda">Hay {formatoPesos(s.pendientes.comision)} más de servicios que la clienta todavía no terminó de pagar.</p>}
          {s.sinConfirmar > 0n && <p className="ayuda">Tenés {formatoPesos(s.sinConfirmar)} en adelantos sin confirmar: cuando los confirmes, se restan.</p>}
          {s.presenciasSinSalida > 0 && <p className="ayuda">Hay {s.presenciasSinSalida === 1 ? "un día" : `${s.presenciasSinSalida} días`} sin la salida marcada: esas horas todavía no suman.</p>}
        </div>;
      })}
      <p className="ayuda">Es una cuenta al día de hoy: el importe final es el de la liquidación.</p>
    </details>
  </>;
}

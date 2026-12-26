import Link from "next/link";
import type { EstadoRecibo, TipoObservacion } from "@nailnet/domain/recibos-staff";
import { formatoPesos } from "@nailnet/domain/ventas";
import { resumenPrendas } from "@nailnet/domain/uniformes";
import type { ReciboResumen } from "@nailnet/database/recibos-staff";

export const ESTADO_RECIBO: Record<EstadoRecibo, { etiqueta: string; clase: string }> = {
  PENDIENTE: { etiqueta: "Sin firmar", clase: "estado-pendiente" },
  OBSERVADO: { etiqueta: "Con aviso", clase: "estado-anulada" },
  FIRMADO: { etiqueta: "Firmado", clase: "estado-completada" },
  FIRMADO_PAPEL: { etiqueta: "Firmado en papel", clase: "estado-completada" },
  ANULADO: { etiqueta: "Anulado", clase: "" },
};
export const OBSERVACION: Record<TipoObservacion, string> = { NO_RECIBIDO: "No lo recibí", MONTO_NO_COINCIDE: "El monto no coincide", PRENDAS_NO_COINCIDEN: "Las prendas no coinciden" };
const fecha = (f: string) => f.split("-").reverse().join("/");

/** Recibos de pago (doc 60) y de uniforme (doc 61). `propios`: los de quien mira, sin su nombre. */
export function ListaRecibos({ recibos, propios = false, mostrarSede = false }: { recibos: ReciboResumen[]; propios?: boolean; mostrarSede?: boolean }) {
  return <div className="tabla">{recibos.map(r => <article key={r.id} className="fila comision-servicio">
    <div>
      <h2><Link href={`/recibos/${r.id}`}>{!propios ? r.profesional.nombre : r.tipo === "PAGO" ? `Pago del ${fecha(r.pagadoEl)}` : `Uniforme del ${fecha(r.fecha)}`}</Link></h2>
      <p>{r.tipo === "PAGO" ? `${propios ? "Período" : `Pagado el ${fecha(r.pagadoEl)} · período`} del ${fecha(r.desde)} al ${fecha(r.hasta)}`
        : `${propios ? "" : `Uniforme del ${fecha(r.fecha)} · `}${resumenPrendas(r.prendas)}`}{mostrarSede ? ` · ${r.sede}` : ""}</p>
      {r.aviso && <p className="ayuda">«{OBSERVACION[r.aviso.tipo]}»: {r.aviso.comentario}</p>}
      {!propios && !r.firmadoEn && !r.profesional.conUsuario && <p className="ayuda">No tiene usuario: imprimilo para que lo firme a mano.</p>}
    </div>
    <div className="comision-importe">
      {r.tipo === "PAGO" && <strong>{formatoPesos(r.total)}</strong>}
      <span className={`tag ${ESTADO_RECIBO[r.estado].clase}`}>{ESTADO_RECIBO[r.estado].etiqueta}</span>
    </div>
  </article>)}</div>;
}

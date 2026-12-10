import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { textoPorcentaje } from "@nailnet/domain/comisiones";
import { MEDIOS_PAGO_GASTO } from "@nailnet/domain/gastos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { obtenerLiquidacion } from "@nailnet/database/liquidaciones";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { MEDIOS } from "../../../gastos/comun";
import { Imprimir } from "../../../ventas/gift-cards/[giftCardId]/imprimir";
import { accionAnularLiquidacion, accionPagarLiquidacion } from "../../acciones";
import { ESTADO_LIQUIDACION, fechaCorta } from "../../vista";

export const metadata: Metadata = { title: "Liquidación de comisiones · Sicurella" };

/** L01 etapa 2 (doc 33). Detalle de una liquidación: lo que se paga, cada servicio, y pagarla o anularla. */
export default async function Liquidacion({ params }: { params: Promise<{ liquidacionId: string }> }) {
  const { liquidacionId } = await params;
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  if (!puede.verComisiones && !puede.misComisiones) notFound();
  const l = await obtenerLiquidacion(db(), sesion.usuario.id, organizacion.id, liquidacionId).catch(e => { if (e instanceof AccesoDenegado) notFound(); throw e; });
  const e = ESTADO_LIQUIDACION[l.estado];
  const comisiones = l.lineas.filter(x => x.tipo === "COMISION"), ajustes = l.lineas.filter(x => x.tipo === "AJUSTE");
  const medio = l.medioPago ? MEDIOS[l.medioPago as keyof typeof MEDIOS] ?? l.medioPago : null;

  return <section className="panel comisiones">
    <p className="eyebrow no-imprimir"><Link href="/comisiones">COMISIONES</Link>{l.puede.verVentas && <> · <Link href={`/comisiones/${l.profesional.id}`}>{l.profesional.nombre.toUpperCase()}</Link></>} · LIQUIDACIÓN</p>
    <div className="fila-cabecera">
      <h1>Liquidación de {l.profesional.nombre}</h1>
      <span className={`tag ${e.clase}`}>{e.etiqueta}</span>
    </div>
    <p className="intro">{l.sede} · del {fechaCorta(l.desde)} al {fechaCorta(l.hasta)} · cerrada el {l.cerradaEn.toLocaleDateString("es-AR")}
      {l.pagadaEn ? ` · pagada el ${l.pagadaEn.toLocaleDateString("es-AR")}${medio ? ` (${medio})` : ""}` : ""}</p>
    {l.estado === "ANULADA" && <p className="alerta aviso">Anulada{l.anuladaEn ? ` el ${l.anuladaEn.toLocaleDateString("es-AR")}` : ""}: {l.motivoAnulacion}. Sus servicios quedaron libres para otra liquidación.</p>}

    <div className="comision-total">
      <p>{l.estado === "PAGADA" ? "Pagado" : "A pagar"}</p>
      <strong>{formatoPesos(l.total)}</strong>
      <small>{comisiones.length} {comisiones.length === 1 ? "servicio" : "servicios"} por {formatoPesos(l.comisiones)}{ajustes.length ? ` · ajustes ${formatoPesos(l.ajustes)}` : ""}</small>
    </div>

    <h2 className="subtitulo">Servicios</h2>
    <div className="tabla">{comisiones.map((x, i) => <article key={i} className="fila comision-servicio">
      <div><h2>{x.ventaId ? <Link href={`/ventas/${x.ventaId}`}>{x.servicio}</Link> : x.servicio}</h2><p>{fechaCorta(x.fecha)} · {x.clienta}{x.ventaAnulada ? " · venta anulada después (se descuenta en la próxima)" : ""}</p></div>
      <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong><small>{textoPorcentaje(x.porcentaje)} de {formatoPesos(x.base)}</small></div>
    </article>)}</div>
    {ajustes.length > 0 && <>
      <h2 className="subtitulo">Ajustes por ventas anuladas</h2>
      <div className="tabla">{ajustes.map((x, i) => <article key={i} className="fila comision-servicio apagada">
        <div><h2>{x.ventaId ? <Link href={`/ventas/${x.ventaId}`}>{x.servicio}</Link> : x.servicio}</h2><p>{fechaCorta(x.fecha)} · {x.clienta} · se había liquidado antes</p></div>
        <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong></div>
      </article>)}</div>
    </>}
    {l.gastoId && <p className="ayuda pie-tabla">El pago quedó registrado como gasto «Comisiones» de la sede (Gastos).</p>}

    {l.puede.pagar && <details className="desplegable no-imprimir" open>
      <summary>Marcar pagada</summary>
      <Formulario accion={accionPagarLiquidacion} boton={`Registrar pago de ${formatoPesos(l.total)}`}>
        <input type="hidden" name="liquidacionId" value={l.id} />
        <input type="hidden" name="profesionalId" value={l.profesional.id} />
        <label>Medio<select name="medioPago" defaultValue="EFECTIVO">{MEDIOS_PAGO_GASTO.map(m => <option key={m} value={m}>{MEDIOS[m]}</option>)}</select></label>
        <label className="check"><input type="checkbox" name="desdeCaja" value="si" defaultChecked />En efectivo, sale de la caja abierta de la sede</label>
        <p className="ayuda">Se registra un gasto «Comisiones» en la sede con el medio elegido. En efectivo con la casilla marcada sale de la caja abierta (tiene que estar abierta).</p>
      </Formulario>
    </details>}
    {l.puede.anular && <details className="desplegable no-imprimir">
      <summary>Anular</summary>
      <Formulario accion={accionAnularLiquidacion} boton="Anular liquidación" secundario confirmar="¿Anular la liquidación? Sus servicios quedan libres para liquidarse de nuevo.">
        <input type="hidden" name="liquidacionId" value={l.id} />
        <input type="hidden" name="profesionalId" value={l.profesional.id} />
        <label>Motivo<input name="motivo" required minLength={3} maxLength={200} placeholder="Ej.: faltaba un servicio" /></label>
        <p className="ayuda">Solo mientras no esté pagada. Una pagada no se anula: si hubo un error, anulá su gasto y corregilo en la próxima.</p>
      </Formulario>
    </details>}
    <div className="acciones no-imprimir"><Imprimir /><a className="boton secundario" href={`/comisiones/liquidaciones/${l.id}/csv`} download>Descargar CSV</a></div>
  </section>;
}

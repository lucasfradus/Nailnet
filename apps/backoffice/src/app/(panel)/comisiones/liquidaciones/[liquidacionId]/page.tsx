import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { textoPorcentaje } from "@nailnet/domain/comisiones";
import { textoMinutos } from "@nailnet/domain/sueldos";
import { importe } from "@nailnet/domain/catalogo";
import { formatoPesos } from "@nailnet/domain/ventas";
import { obtenerLiquidacion } from "@nailnet/database/liquidaciones";
import { hayCajaAbierta } from "@nailnet/database/caja";
import { cajasParaElegir } from "@nailnet/database/cuentas";
import { CajaSalida } from "@/components/caja-salida";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { MEDIOS } from "../../../gastos/comun";
import { Imprimir } from "../../../ventas/gift-cards/[giftCardId]/imprimir";
import { accionAprobarLiquidacion, accionPagarLiquidacion, accionRechazarLiquidacion } from "../../acciones";
import { ESTADO_RECIBO } from "../../../recibos/vista";
import { ESTADO_LIQUIDACION, MinimosSemanales, fechaCorta, notaCorreccion } from "../../vista";

export const metadata: Metadata = { title: "Liquidación de sueldos · Sicurella" };

/** L01 etapa 2 (doc 33). Detalle de una liquidación: lo que se paga, cada servicio, y aprobarla, rechazarla o pagarla (doc 42). */
export default async function Liquidacion({ params }: { params: Promise<{ liquidacionId: string }> }) {
  const { liquidacionId } = await params;
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  if (!puede.verComisiones && !puede.misComisiones) notFound();
  const l = await obtenerLiquidacion(db(), sesion.usuario.id, organizacion.id, liquidacionId).catch(e => { if (e instanceof AccesoDenegado) notFound(); throw e; });
  const e = ESTADO_LIQUIDACION[l.estado];
  const comisiones = l.lineas.filter(x => x.tipo === "COMISION"), ajustes = l.lineas.filter(x => x.tipo === "AJUSTE"), adelantos = l.lineas.filter(x => x.tipo === "ADELANTO");
  const sueldo = l.lineas.filter(x => x.tipo === "SUELDO" || x.tipo === "SUELDO_SEMANAL"), minimos = l.lineas.filter(x => x.tipo === "MINIMO"), horas = l.lineas.filter(x => x.tipo === "HORAS"), manuales = l.lineas.filter(x => x.tipo === "AJUSTE_MANUAL");
  const medio = l.medioPago ? MEDIOS[l.medioPago as keyof typeof MEDIOS] ?? l.medioPago : null;
  const falta = l.total - l.pagado;
  const [cajas, cajaAbierta] = l.puede.pagar ? await Promise.all([cajasParaElegir(db(), sesion.usuario.id, organizacion.id, l.sedeId).then(x => x.cuentas), hayCajaAbierta(db(), sesion.usuario.id, organizacion.id, l.sedeId)]) : [[], false];
  const dia = (d: Date) => d.toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
  const por = (nombre: string | null) => nombre ? ` por ${nombre}` : "";

  return <section className="panel comisiones">
    <p className="eyebrow no-imprimir"><Link href="/comisiones">{l.puede.verVentas ? "LIQUIDACIÓN DE SUELDOS" : "MIS COMISIONES"}</Link>{l.puede.verVentas && <> · <Link href={`/comisiones/${l.profesional.id}`}>{l.profesional.nombre.toUpperCase()}</Link></>} · LIQUIDACIÓN</p>
    <div className="fila-cabecera">
      <h1>Liquidación de {l.profesional.nombre}</h1>
      <span className={`tag ${e.clase}`}>{e.etiqueta}</span>
    </div>
    <p className="intro">{l.sede} · del {fechaCorta(l.desde)} al {fechaCorta(l.hasta)} · cargada el {dia(l.cargadaEn)}{por(l.cargadaPor)}
      {l.aprobadaEn ? ` · aprobada el ${dia(l.aprobadaEn)}${por(l.aprobadaPor)}` : ""}
      {l.pagadaEn ? ` · pagada el ${dia(l.pagadaEn)}${medio && l.pagos.length < 2 ? ` (${medio})` : ""}` : ""}</p>
    {l.estado === "PENDIENTE" && !l.puede.aprobar && <p className="alerta aviso no-imprimir">Pendiente de aprobación: la aprueba el dueño de la sede. Después la puede pagar la administración.</p>}
    {l.estado === "RECHAZADA" && <p className="alerta aviso">Rechazada{l.rechazadaEn ? ` el ${dia(l.rechazadaEn)}` : ""}{por(l.rechazadaPor)}: {l.motivoRechazo}. Sus servicios quedaron libres para cargarla de nuevo.</p>}

    {l.recibo && <p className="no-imprimir"><Link className="boton secundario" href={`/recibos/${l.recibo.id}`}>Ver el recibo</Link> <span className={`tag ${ESTADO_RECIBO[l.recibo.estado].clase}`}>{ESTADO_RECIBO[l.recibo.estado].etiqueta}</span></p>}

    <div className="comision-total">
      <p>{l.estado === "PAGADA" ? "Pagado" : l.pagado > 0n ? `Falta pagar de ${formatoPesos(l.total)}` : "A pagar"}</p>
      <strong>{formatoPesos(l.estado === "APROBADA" ? falta : l.total)}</strong>
      <small>{sueldo.length ? `Sueldo ${formatoPesos(l.sueldo)} · ` : ""}{horas.length ? `horas ${formatoPesos(l.horas)} · ` : ""}{comisiones.length || (!sueldo.length && !horas.length) ? `${comisiones.length} ${comisiones.length === 1 ? "servicio" : "servicios"} por ${formatoPesos(l.comisiones)}` : "sin servicios a comisión"}{l.minimo ? ` · mínimo garantizado ${formatoPesos(l.minimo)}` : ""}{manuales.length ? ` · ajuste manual ${formatoPesos(l.ajusteManual)}` : ""}{ajustes.length ? ` · ajustes ${formatoPesos(l.ajustes)}` : ""}{adelantos.length ? ` · adelantos ${formatoPesos(l.adelantos)}` : ""}</small>
    </div>

    <MinimosSemanales lineas={minimos.map(x => ({ desde: x.fecha, hasta: x.hasta!, nota: x.clienta, monto: x.monto }))} />
    {sueldo.length > 0 && <>
      <h2 className="subtitulo">Sueldo</h2>
      <div className="tabla">{sueldo.map((x, i) => <article key={i} className="fila comision-servicio">
        <div><h2>Del {fechaCorta(x.fecha)} al {fechaCorta(x.hasta!)}</h2><p>{x.cantidad} {x.cantidad === 1 ? "día" : "días"}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong><small>sueldo de {formatoPesos(x.base)}{x.tipo === "SUELDO_SEMANAL" ? " por semana" : ""}</small></div>
      </article>)}</div>
    </>}
    {horas.length > 0 && <>
      <h2 className="subtitulo">Horas en el local</h2>
      <div className="tabla">{horas.map((x, i) => <article key={i} className="fila comision-servicio">
        <div><h2>{fechaCorta(x.fecha)}</h2><p>{textoMinutos(x.cantidad ?? 0)}{x.clienta ? ` · ${x.clienta}` : ""}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong><small>{formatoPesos(x.base)} la hora</small></div>
      </article>)}</div>
    </>}
    {manuales.length > 0 && <>
      <h2 className="subtitulo">Ajuste manual</h2>
      <div className="tabla">{manuales.map((x, i) => <article key={i} className="fila comision-servicio">
        <div><h2>{x.servicio}</h2><p>{x.clienta}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong></div>
      </article>)}</div>
    </>}

    {(comisiones.length > 0 || (!sueldo.length && !horas.length)) && <h2 className="subtitulo">Servicios</h2>}
    <div className="tabla">{comisiones.map((x, i) => <article key={i} className="fila comision-servicio">
      <div><h2>{x.ventaId ? <Link href={`/ventas/${x.ventaId}`}>{x.servicio}</Link> : x.servicio}</h2><p>{fechaCorta(x.fecha)} · {x.clienta}{notaCorreccion(x)}</p></div>
      <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong>{x.porcentaje !== null && <small>{textoPorcentaje(x.porcentaje)} de {formatoPesos(x.base)}</small>}</div>
    </article>)}</div>
    {ajustes.length > 0 && <>
      <h2 className="subtitulo">Ajustes de lo ya liquidado</h2>
      <div className="tabla">{ajustes.map((x, i) => <article key={i} className="fila comision-servicio apagada">
        <div><h2>{x.ventaId ? <Link href={`/ventas/${x.ventaId}`}>{x.servicio}</Link> : x.servicio}</h2><p>{fechaCorta(x.fecha)} · {x.clienta}{notaCorreccion(x)}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong></div>
      </article>)}</div>
    </>}
    {adelantos.length > 0 && <>
      <h2 className="subtitulo">Adelantos descontados</h2>
      <div className="tabla">{adelantos.map((x, i) => <article key={i} className="fila comision-servicio apagada">
        <div><h2>Adelanto del {fechaCorta(x.fecha)}</h2><p>{x.clienta || "Sin motivo"}{-x.monto < x.base ? ` · de ${formatoPesos(x.base)} (el resto, en la próxima)` : ""}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(x.monto)}</strong></div>
      </article>)}</div>
    </>}
    {l.adelantosEnEspera.length > 0 && <p className="alerta aviso no-imprimir">Sin descontar: {l.adelantosEnEspera.map(a => `${formatoPesos(a.saldo)} del ${fechaCorta(a.fecha)} (${a.estado === "NO_RECIBIDO" ? "avisó que no lo recibió" : "sin confirmar"})`).join(", ")}. Se descuentan cuando los confirme.</p>}
    {(l.pagos.length > 1 || (l.estado === "APROBADA" && l.pagos.length > 0)) && <>
      <h2 className="subtitulo">Pagos</h2>
      <div className="tabla">{l.pagos.map((p, i) => <article key={i} className="fila"><div className="fila-cabecera"><span>{dia(p.en)} · {MEDIOS[p.medioPago]}{p.caja && l.puede.verVentas ? ` · de ${p.caja}` : ""}</span><strong>{formatoPesos(p.monto)}</strong></div></article>)}</div>
      {l.estado === "APROBADA" && l.puede.verVentas && <p className="ayuda">Si un pago estuvo mal, anulá su gasto en Gastos y vuelve a figurar como pendiente.</p>}
    </>}
    {l.gastoId && <p className="ayuda pie-tabla">El pago quedó registrado como gasto «Comisiones» de la sede (Gastos).</p>}

    {l.puede.aprobar && <div className="acciones no-imprimir">
      <Formulario accion={accionAprobarLiquidacion} boton={`Aprobar ${formatoPesos(l.total)}`} confirmar={`¿Aprobar la liquidación de ${l.profesional.nombre} por ${formatoPesos(l.total)}? Después se paga desde acá.`}>
        <input type="hidden" name="liquidacionId" value={l.id} />
        <input type="hidden" name="profesionalId" value={l.profesional.id} />
      </Formulario>
    </div>}
    {l.puede.pagar && <details className="desplegable no-imprimir" open>
      <summary>Pagar</summary>
      <Formulario accion={accionPagarLiquidacion} boton="Registrar pago">
        <input type="hidden" name="liquidacionId" value={l.id} />
        <input type="hidden" name="profesionalId" value={l.profesional.id} />
        <div className="grilla">
          {falta > 0n && <label>Monto ($)<input key={String(falta)} name="monto" required inputMode="decimal" pattern="\d{1,10}([.,]\d{1,2})?" defaultValue={importe(falta).replace(/\.00$/, "").replace(".", ",")} /></label>}
          <CajaSalida cajas={cajas} cajaAbierta={cajaAbierta} />
        </div>
        <p className="ayuda">Para pagarla en partes o desde varias cajas, bajá el monto y registrá un pago por cada una. Cada pago queda como gasto «Comisiones» de la sede. Al completar el total se genera el recibo para que lo firme {l.profesional.nombre}.</p>
      </Formulario>
    </details>}
    {l.puede.rechazar && <details className="desplegable no-imprimir">
      <summary>Rechazar</summary>
      <Formulario accion={accionRechazarLiquidacion} boton="Rechazar liquidación" secundario confirmar="¿Rechazar la liquidación? Sus servicios quedan libres y la administración la vuelve a cargar.">
        <input type="hidden" name="liquidacionId" value={l.id} />
        <input type="hidden" name="profesionalId" value={l.profesional.id} />
        <label>Motivo<input name="motivo" required minLength={3} maxLength={200} placeholder="Ej.: falta un servicio del sábado" /></label>
        <p className="ayuda">La administración ve el motivo y la carga de nuevo corregida. Solo mientras no esté pagada: si una pagada tenía un error, anulá su gasto y corregilo en la próxima.</p>
      </Formulario>
    </details>}
    <div className="acciones no-imprimir"><Imprimir /><a className="boton secundario" href={`/comisiones/liquidaciones/${l.id}/csv`} download>Descargar CSV</a></div>
  </section>;
}

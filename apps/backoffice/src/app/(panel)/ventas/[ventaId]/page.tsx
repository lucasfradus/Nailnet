import { aAjuste, textoAjuste } from "@nailnet/domain/medios-pago";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { obtenerVenta } from "@nailnet/database/ventas";
import { giftCardDeVenta } from "@nailnet/database/gift-cards";
import { comprobantesDeVenta } from "@nailnet/database/facturacion";
import { quienHizoVenta } from "@nailnet/database/correcciones-profesional";
import { Comprobantes } from "./comprobantes";
import { QuienLoHizo } from "./quien-lo-hizo";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { cantidad } from "../../stock/formato";
import { accionAnularVenta, accionCambiarPrecio, accionRegistrarCobro } from "../acciones";
import { ESTADOS_VENTA, MEDIOS_COBRO_ETIQUETA, fechaCorta, instante, pesos } from "../comun";

export const metadata: Metadata = { title: "Venta · Sicurella" };

/** Detalle de una venta: ítems, seña aplicada, cobros (con sus reversos), cobro del saldo y anulación. */
export default async function Venta({ params, searchParams }: { params: Promise<{ ventaId: string }>; searchParams: Promise<{ precio?: string }> }) {
  const q = await searchParams;
  const { ventaId } = await params;
  const { sesion, organizacion, puede, sedes } = await requerirOrganizacion();
  if (!puede.verVentas) notFound();
  const v = await obtenerVenta(db(), sesion.usuario.id, organizacion.id, ventaId).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!v) notFound();
  const sede = sedes.find(s => s.id === v.sedeId);
  // Doc 35: la gift card que emitió esta venta, para ir a su código.
  const giftCard = v.items.some(i => i.tipo === "GIFT_CARD") ? await giftCardDeVenta(db(), sesion.usuario.id, organizacion.id, v.id) : null;
  const tz = sede?.timezone ?? "America/Argentina/Buenos_Aires";
  // Doc 36: facturas, notas de crédito y recibo.
  const comprobantes = await comprobantesDeVenta(db(), sesion.usuario.id, organizacion.id, v.id);
  const quien = await quienHizoVenta(db(), sesion.usuario.id, organizacion.id, v.id);

  return <section className="panel">
    <p className="eyebrow"><Link href={`/ventas?fecha=${v.fecha}`}>VENTAS</Link> · {sede?.nombre.toUpperCase() ?? ""}</p>
    {q.precio && <p className="alerta ok" role="status">Precio cambiado: la venta anterior quedó anulada y esta la reemplaza.</p>}
    <div className="fila-cabecera"><h1>Venta del {fechaCorta(v.fecha)}</h1><span className={`tag estado-${v.estado.toLowerCase()}`}>{ESTADOS_VENTA[v.estado]}</span></div>
    <p className="intro">{v.cliente ? <Link href={`/clientes/${v.cliente.id}`}>{v.cliente.nombre} {v.cliente.apellido}</Link> : v.clienteProvisional ? <>{v.clienteProvisional} <span className="tag sin-ficha">sin ficha</span></> : "Sin cliente"} · registrada por {v.registradoPor} el {instante(v.creadaEn, tz)}</p>

    <div className="tabla">
      {v.items.map((i, n) => <article key={n} className="fila fila-cabecera">
        <span>{i.descripcion}{i.tipo === "PRODUCTO" && i.unidad ? ` × ${cantidad(i.cantidad, i.unidad)} a ${pesos(i.precioUnitario)}` : ""}{!i.bonificacion && !i.giftCard && !i.sesionPack && i.precioLista && i.precioLista !== i.precioUnitario ? ` (lista ${pesos(i.precioLista)}${i.precioMedio && i.precioMedio !== i.precioUnitario ? `, con ${v.precioAplicado?.nombre ?? "el medio"} ${pesos(i.precioMedio)}: precio editado` : ""})` : ""}
          {i.loHizo && <> <span className="tag">{i.tipo === "PACK" ? "Comisión de" : "Lo hizo"} {i.loHizo}</span></>}
          {i.sesionPack && <> <span className="tag bonificado">Pack</span> <small className="ayuda">{i.sesionPack.pack}: sesión {i.sesionPack.numero} de {i.sesionPack.total}, no se le cobra</small></>}
          {i.bonificacion && <> <span className="tag bonificado">Bonificado</span> <small className="ayuda">{i.bonificacion.motivo}{i.bonificacion.trabajoDe ? ` · trabajo de ${i.bonificacion.trabajoDe}` : ""}</small></>}
          {i.giftCard && <> <span className="tag bonificado">Gift card</span> <small className="ayuda">Canjeado con <Link href={`/ventas/gift-cards/${i.giftCard.id}`}>{i.giftCard.codigo}</Link>: no se le cobra</small></>}
          {i.tipo === "GIFT_CARD" && giftCard && <> <small className="ayuda"><Link href={`/ventas/gift-cards/${giftCard.id}`}>{giftCard.codigo}</Link></small></>}</span>
        <span className="tag">{pesos(i.subtotal)}</span>
      </article>)}
    </div>

    <div className="resumen gastos-totales">
      <article className="fila"><p>Total</p><strong>{pesos(v.total)}</strong><small>{v.precioAplicado ? `Precio de ${v.precioAplicado.nombre}${Number(v.precioAplicado.ajuste) ? ` (${textoAjuste(aAjuste(v.precioAplicado.ajuste)!)})` : ""}` : "Precio de lista"} · subtotal {pesos(v.subtotal)}{v.descuento !== "0.00" ? ` − descuento ${pesos(v.descuento)}` : ""}</small></article>
      {v.anticipo !== "0.00" && <article className="fila"><p>Seña aplicada</p><strong>{pesos(v.anticipo)}</strong><small>Cobrada por Mercado Pago al reservar: no es un ingreso de caja</small></article>}
      {v.saldoAFavor !== "0.00" && <article className="fila"><p>Saldo a favor</p><strong>{pesos(v.saldoAFavor)}</strong><small>{v.estado === "ANULADA" ? "Volvió a la clienta al anular la venta" : "Seña de un turno cancelado: ya se había cobrado"}</small></article>}
      <article className="fila"><p>Cobrado en recepción</p><strong>{pesos(v.cobrado)}</strong><small>Neto de reversos</small></article>
      <article className="fila"><p>Saldo</p><strong>{pesos(v.saldo)}</strong><small>{v.estado === "COMPLETADA" ? "Cobrada por completo" : v.estado === "ANULADA" ? "Venta anulada" : "Falta cobrar"}</small></article>
    </div>

    <QuienLoHizo datos={quien} tz={tz} />

    <h2 className="subtitulo">Cobros</h2>
    <div className="tabla">
      {v.cobros.map(c => <article key={c.id} className={c.revertido ? "fila inactiva" : "fila"}>
        <div className="fila-cabecera">
          <span>{c.tipo === "REVERSO" ? "Reverso · " : ""}{c.medioNombre ?? MEDIOS_COBRO_ETIQUETA[c.medio]}{c.referencia ? ` · ${c.referencia}` : ""}</span>
          <span className={c.tipo === "REVERSO" ? "tag importe-negativo" : c.revertido ? "tag gasto-anulado" : "tag"}>{pesos(c.monto)}</span>
        </div>
        <p className="ayuda">{c.por} · {instante(c.en, tz)}{c.motivo ? ` · ${c.motivo}` : ""}</p>
      </article>)}
      {!v.cobros.length && <p>{v.anticipo !== "0.00" ? "Sin cobros en recepción: solo la seña." : v.saldoAFavor !== "0.00" ? "Sin cobros en recepción: solo el saldo a favor." : "Sin cobros todavía."}</p>}
    </div>

    <Comprobantes ventaId={v.id} datos={comprobantes} />

    {v.opcionesPrecio.length > 0 && <details className="desplegable">
      <summary>Cambiar el precio</summary>
      <p className="ayuda">Hoy tiene {v.precioAplicado ? `el precio de ${v.precioAplicado.nombre}` : "el precio de lista"}. Si la clienta paga con otro medio, se anula esta venta y se registra otra igual con el precio elegido (mismos servicios, productos, descuento y seña). Los precios editados a mano se conservan.</p>
      <div className="en-linea">{v.opcionesPrecio.map(o => <Formulario key={o.medioId ?? "lista"} accion={accionCambiarPrecio} boton={o.total ? `${o.nombre === "Lista" ? "Pasar a la lista" : `Pasar al precio de ${o.nombre}`}: ${pesos(o.total)}` : `${o.nombre}: ${o.error}`} className="en-linea sin-margen" secundario>
        <input type="hidden" name="ventaId" value={v.id} /><input type="hidden" name="medioPrecio" value={o.medioId ?? ""} /><input type="hidden" name="clave" value={randomUUID()} />
      </Formulario>)}</div>
    </details>}

    {v.puede.cobrar && <details className="desplegable" open>
      <summary>+ Registrar cobro</summary>
      <Formulario accion={accionRegistrarCobro} boton="Registrar cobro">
        <input type="hidden" name="ventaId" value={v.id} />
        <input type="hidden" name="clave" value={randomUUID()} />
        <div className="grilla">
          <label>Medio<select name="medio" defaultValue={(v.medios.find(m => m.tipo === "EFECTIVO") ?? v.medios[0])?.id}>{v.medios.map(m => <option key={m.id} value={m.id}>{m.nombre}</option>)}</select></label>
          <label>Monto ($)<input name="monto" required inputMode="decimal" defaultValue={v.saldo.replace(".", ",")} pattern="\d{1,10}([.,]\d{1,2})?" /></label>
          <label>Referencia (opcional)<input name="referencia" maxLength={120} placeholder="N.º de operación, cupón…" /></label>
        </div>
        <p className="ayuda">Hasta {pesos(v.saldo)}. {v.cajaAbierta ? "El efectivo entra en la caja abierta." : "La caja está cerrada: solo se puede cobrar con otros medios."}</p>
      </Formulario>
    </details>}

    {v.anulacion && <p className="alerta error">Anulada por {v.anulacion.por} el {instante(v.anulacion.en, tz)}: {v.anulacion.motivo}</p>}
    {v.puede.anular && <details className="desplegable">
      <summary>Anular venta</summary>
      <Formulario accion={accionAnularVenta} boton="Anular venta" secundario confirmar="¿Anular la venta? Se revierten todos sus cobros y no se puede deshacer.">
        <input type="hidden" name="ventaId" value={v.id} />
        <label>Motivo<input name="motivo" required minLength={5} maxLength={500} placeholder="Por qué se anula" /></label>
        {v.tieneProductos && <label className="check"><input type="checkbox" name="reponerStock" />Los productos vuelven al stock (solo si se devolvieron físicamente)</label>}
        <p className="ayuda">Cada cobro recibe un reverso: el efectivo sale de la caja abierta (tiene que estar abierta), los demás medios se devuelven por fuera del sistema. La seña de Mercado Pago queda libre para volver a cobrar el turno; devolverla es manual.{v.saldoAFavor !== "0.00" ? " El saldo a favor que se usó vuelve a la clienta." : ""}</p>
      </Formulario>
    </details>}
  </section>;
}

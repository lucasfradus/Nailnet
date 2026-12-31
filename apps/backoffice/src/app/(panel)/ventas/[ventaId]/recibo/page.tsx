import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { notFound, redirect } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { formatearCuit } from "@nailnet/domain/fiscal";
import { obtenerVenta } from "@nailnet/database/ventas";
import { encabezadoRecibo } from "@nailnet/database/facturacion";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { cantidad } from "../../../stock/formato";
import { Imprimir } from "../../gift-cards/[giftCardId]/imprimir";
import { MEDIOS_COBRO_ETIQUETA, pesos } from "../../comun";

export const metadata: Metadata = { title: "Recibo · Sicurella" };

/** Recibo sin validez fiscal de una venta (doc 36): el mismo formato que una factura, para imprimir o guardar en PDF. */
export default async function Recibo({ params }: { params: Promise<{ ventaId: string }> }) {
  const { ventaId } = await params;
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  if (!puede.verVentas) notFound();
  const leer = <T,>(p: Promise<T>) => p.catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  const [v, r] = await Promise.all([leer(obtenerVenta(db(), sesion.usuario.id, organizacion.id, ventaId)), leer(encabezadoRecibo(db(), sesion.usuario.id, organizacion.id, ventaId))]);
  if (!v) notFound();
  if (!r) redirect(`/ventas/${ventaId}`);
  const fecha = r.emitido.toLocaleDateString("es-AR", { timeZone: r.timezone, day: "2-digit", month: "2-digit", year: "numeric" });
  const cliente = v.cliente ? `${v.cliente.nombre} ${v.cliente.apellido ?? ""}`.trim() : v.clienteProvisional ?? "Consumidor final";
  const cobros = v.cobros.filter(c => c.tipo === "COBRO" && !c.revertido);

  return <section className="panel">
    <p className="eyebrow no-imprimir"><Link href={`/ventas/${ventaId}`}>VENTA</Link> · RECIBO</p>
    <div className="recibo">
      <header className="recibo-cabecera">
        <div>
          <p className="recibo-marca">{r.emisor?.razonSocial ?? "Sicurella"}</p>
          <p>{r.sede.nombre}{r.sede.direccion ? ` · ${r.sede.direccion}` : ""}</p>
          {r.emisor && <p>CUIT {formatearCuit(r.emisor.cuit)}</p>}
        </div>
        <div className="recibo-letra" title="Documento no válido como factura">X</div>
        <div className="recibo-numero">
          <p className="recibo-titulo">Recibo</p>
          <p>N.º {r.numero}</p>
          <p>Fecha {fecha}</p>
        </div>
      </header>
      <p className="recibo-cliente">Cliente: <strong>{cliente}</strong></p>
      <table className="recibo-items">
        <thead><tr><th>Detalle</th><th>Cant.</th><th>Precio</th><th>Importe</th></tr></thead>
        <tbody>
          {v.items.map((i, n) => <tr key={n}>
            <td>{i.descripcion}{i.bonificacion ? " (bonificado)" : i.giftCard ? ` (gift card ${i.giftCard.codigo})` : i.sesionPack ? ` (sesión ${i.sesionPack.numero} de ${i.sesionPack.total})` : ""}</td>
            <td>{i.tipo === "PRODUCTO" && i.unidad ? cantidad(i.cantidad, i.unidad) : "1"}</td>
            <td>{pesos(i.precioUnitario)}</td>
            <td>{pesos(i.subtotal)}</td>
          </tr>)}
        </tbody>
      </table>
      <dl className="recibo-totales">
        {v.descuento !== "0.00" && <><dt>Subtotal</dt><dd>{pesos(v.subtotal)}</dd><dt>Descuento</dt><dd>− {pesos(v.descuento)}</dd></>}
        <dt><strong>Total</strong></dt><dd><strong>{pesos(v.total)}</strong></dd>
        {v.anticipo !== "0.00" && <><dt>Seña (Mercado Pago)</dt><dd>{pesos(v.anticipo)}</dd></>}
        {v.saldoAFavor !== "0.00" && <><dt>Saldo a favor</dt><dd>{pesos(v.saldoAFavor)}</dd></>}
        {cobros.map(c => <Fragment key={c.id}><dt>{c.medioNombre ?? MEDIOS_COBRO_ETIQUETA[c.medio]}</dt><dd>{pesos(c.monto)}</dd></Fragment>)}
        {v.saldo !== "0.00" && v.estado !== "ANULADA" && <><dt>Saldo</dt><dd>{pesos(v.saldo)}</dd></>}
      </dl>
      {v.estado === "ANULADA" && <p className="recibo-anulado">VENTA ANULADA</p>}
      <p className="recibo-pie">Documento no válido como factura.</p>
    </div>
    <div className="acciones no-imprimir"><Imprimir /><Link className="boton secundario" href={`/ventas/${ventaId}`}>Volver a la venta</Link></div>
  </section>;
}

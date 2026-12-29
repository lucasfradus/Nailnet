import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { nombrePrenda, resumenPrendas } from "@nailnet/domain/uniformes";
import { uniformesDeSede } from "@nailnet/database/uniformes";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { fecha } from "./vista";

export const metadata: Metadata = { title: "Uniformes · Sicurella" };

/** Uniformes de la sede elegida arriba (doc 61): cuánto hay de cada talle y qué tiene cada persona. */
export default async function Uniformes({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const soloSin = (await searchParams).ver === "sin";
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verUniformes) notFound();
  if (!sede) return <section className="panel"><h1>Uniformes</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const u = await uniformesDeSede(db(), sesion.usuario.id, organizacion.id, sede.id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!u) notFound();
  const staff = soloSin ? u.staff.filter(p => p.trabaja && !p.tiene.length) : u.staff;

  return <section className="panel">
    <p className="eyebrow">UNIFORMES · {sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera"><h1>Uniformes</h1><div className="uniforme-acciones">
      {puede.administrarPrendas && <Link href="/uniformes/prendas" className="boton secundario">Prendas y talles</Link>}
      {puede.verStock && <Link href="/stock/compras" className="boton secundario">Cargar una compra</Link>}</div></div>

    <h2 className="subtitulo">Stock</h2>
    {u.stock.map(p => <div key={p.id} className="reporte-tabla uniforme-stock"><table>
      <thead><tr><th scope="col">Talle</th>{p.talles.map(t => <th key={t.talle} scope="col" className="num">{t.talle}</th>)}</tr></thead>
      <tbody><tr><th scope="row">{p.nombre}</th>
        {p.talles.map(t => <td key={t.talle} className={t.cantidad ? "num" : "num sin-stock"}>
          {puede.verStock ? <Link href={`/stock/${t.productoId}`} aria-label={`${nombrePrenda({ prenda: p.nombre, talle: t.talle })}: ${t.cantidad}`}>{t.cantidad}</Link> : t.cantidad}</td>)}
      </tr></tbody>
    </table></div>)}
    {u.stock.length ? puede.verStock && <p className="ayuda pie-tabla">Tocá un número para ver sus movimientos y ajustarlo.</p> : <p className="intro">Todavía no hay prendas con talles.</p>}

    <h2 className="subtitulo">Staff</h2>
    <nav className="pestanas" aria-label="Qué personas ver">
      <Link href="/uniformes" aria-current={soloSin ? undefined : "page"}>Todos</Link>
      <Link href="/uniformes?ver=sin" aria-current={soloSin ? "page" : undefined}>Sin uniforme ({u.sinUniforme})</Link>
    </nav>
    <div className="tabla">
      {staff.map(p => <article key={p.id} className="fila comision-servicio">
        <div>
          <h2><Link href={`/profesionales/${p.id}/uniformes`}>{p.nombre}</Link></h2>
          <p>{p.tiene.length ? resumenPrendas(p.tiene) : "Sin uniforme"}</p>
          {p.ultimaEntrega && <p className="ayuda">Última entrega: {fecha(p.ultimaEntrega)}</p>}
          {!p.trabaja && <p className="ayuda">Ya no trabaja en {sede.nombre} y no devolvió todo.</p>}
        </div>
        {p.sinFirmar.length > 0 && <div className="comision-importe"><Link href={p.sinFirmar.length === 1 ? `/recibos/${p.sinFirmar[0]}` : `/profesionales/${p.id}/uniformes`} className="tag estado-pendiente">{p.sinFirmar.length === 1 ? "1 recibo sin firmar" : `${p.sinFirmar.length} recibos sin firmar`}</Link></div>}
      </article>)}
      {!staff.length && <p>{soloSin ? "Todos tienen uniforme." : "Todavía no hay staff en esta sede."}</p>}
    </div>
    <p className="ayuda pie-tabla">Para entregar, entrá a la ficha de la persona.</p>
  </section>;
}

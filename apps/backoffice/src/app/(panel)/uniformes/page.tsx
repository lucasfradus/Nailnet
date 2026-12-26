import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { NOMBRE_PRENDA, PRENDAS, TALLES, nombrePrenda, resumenPrendas } from "@nailnet/domain/uniformes";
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
    <div className="fila-cabecera"><h1>Uniformes</h1>{puede.verStock && <Link href="/stock/compras" className="boton secundario">Cargar una compra</Link>}</div>

    <h2 className="subtitulo">Stock</h2>
    <div className="reporte-tabla uniforme-stock"><table>
      <thead><tr><th scope="col">Prenda</th>{TALLES.map(t => <th key={t} scope="col" className="num">{t}</th>)}</tr></thead>
      <tbody>{PRENDAS.map(prenda => <tr key={prenda}>
        <th scope="row">{NOMBRE_PRENDA[prenda]}</th>
        {u.stock.filter(s => s.prenda === prenda).map(s => <td key={s.talle} className={s.cantidad ? "num" : "num sin-stock"}>
          {puede.verStock ? <Link href={`/stock/${s.productoId}`} aria-label={`${nombrePrenda(s)}: ${s.cantidad}`}>{s.cantidad}</Link> : s.cantidad}</td>)}
      </tr>)}</tbody>
    </table></div>
    <p className="ayuda pie-tabla">Tocá un número para ver sus movimientos y ajustarlo.</p>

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

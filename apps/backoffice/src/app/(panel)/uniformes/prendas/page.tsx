import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { prendasYTalles } from "@nailnet/database/uniformes";
import { Formulario } from "@/components/formulario";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { accionGuardarPrenda } from "../acciones";

export const metadata: Metadata = { title: "Prendas y talles · Sicurella" };
type PrendaEditable = Awaited<ReturnType<typeof prendasYTalles>>[number];

/** Qué prendas de uniforme hay y en qué talles (doc 61, D40). Valen para todas las sedes: solo el master. */
export default async function PrendasYTalles() {
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  if (!puede.administrarPrendas) notFound();
  const prendas = await prendasYTalles(db(), sesion.usuario.id, organizacion.id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!prendas) notFound();

  return <section className="panel">
    <p className="eyebrow">{puede.verUniformes ? <Link href="/uniformes">UNIFORMES</Link> : "UNIFORMES"} · TODAS LAS SEDES</p>
    <h1>Prendas y talles</h1>
    <p className="intro">Lo que se puede comprar y entregar. Desmarcá un talle para dejar de usarlo: no se borra, y quien lo tiene lo conserva.</p>
    <details className="desplegable"><summary>+ Nueva prenda</summary>
      <Formulario accion={accionGuardarPrenda} boton="Crear prenda" conservar><Campos key={prendas.length} /></Formulario>
    </details>
    <div className="tabla">{prendas.map(p => <article key={p.id} className="fila">
      <div className="fila-cabecera"><h2>{p.nombre}</h2>{!p.talles.some(t => t.activo) && <span className="tag estado-pendiente">{p.talles.length ? "Sin uso" : "Faltan los talles"}</span>}</div>
      {/* Al guardar, los campos se rehacen con lo guardado; si hubo un error, queda lo escrito. */}
      <Formulario accion={accionGuardarPrenda} boton="Guardar" secundario conservar><Campos key={JSON.stringify([p.nombre, p.porJuego, p.talles.map(t => [t.talle, t.activo])])} p={p} /></Formulario>
    </article>)}</div>
  </section>;
}

function Campos({ p }: { p?: PrendaEditable }) {
  return <>
    {p && <input type="hidden" name="prendaId" value={p.id} />}
    <div className="grilla">
      <label>Nombre<input name="nombre" required minLength={2} maxLength={40} defaultValue={p?.nombre} placeholder="Delantal" /></label>
      <label>Cuántas lleva un juego<input name="porJuego" type="number" inputMode="numeric" min={0} max={20} required defaultValue={p?.porJuego ?? 1} /></label>
    </div>
    {p && p.talles.length > 0 && <fieldset className="uniforme-talles"><legend>Talles en uso</legend>
      {p.talles.map(t => <label key={t.productoId} className="check">
        <input type="hidden" name="mostrado" value={t.productoId} />
        <input type="checkbox" name="talle" value={t.productoId} defaultChecked={t.activo} />{t.talle}{t.cantidad > 0 && <small>{t.cantidad} en stock</small>}
      </label>)}
    </fieldset>}
    <label>{p?.talles.length ? "Agregar talles (opcional)" : "Talles"}<input name="nuevos" maxLength={300} required={!p} placeholder="S, M, L o 40, 42, 44" /></label>
  </>;
}

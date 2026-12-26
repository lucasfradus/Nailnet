import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { UNIDADES } from "@nailnet/domain/stock";
import { stockSede } from "@nailnet/database/stock";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionGuardarProducto, accionPrecioProducto } from "../stock/acciones";
import { UNIDADES_ETIQUETA, cantidad, pesos } from "../stock/formato";

export const metadata: Metadata = { title: "Productos · Sicurella" };

const VISTAS = { venta: "Para la venta", interno: "Consumo interno", todos: "Todos" } as const;
type Vista = keyof typeof VISTAS;

/**
 * ABM de productos: alta, edición, baja (inactivar) y precio de venta en la sede elegida arriba. Los
 * productos generales son de la organización (D12, solo master); los propios, de una sede (doc 39), y los
 * crean y editan también el franquiciado y la administración de esa sede. El saldo y los movimientos
 * siguen viviendo en Stock.
 * Nada se borra: un producto con ventas o movimientos se inactiva y deja de ofrecerse en el cobro.
 */
export default async function Productos({ searchParams }: { searchParams: Promise<{ ver?: string; editar?: string; nuevo?: string }> }) {
  const q = await searchParams;
  const vista: Vista = q.ver === "interno" || q.ver === "todos" ? q.ver : "venta";
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verStock) notFound();
  if (!sede) return <section className="panel"><p className="eyebrow">PRODUCTOS</p><h1>Productos</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const stock = await stockSede(db(), sesion.usuario.id, organizacion.id, sede.id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!stock) notFound();
  // Los uniformes son fijos y no se venden: van en su pantalla (doc 61).
  stock.productos = stock.productos.filter(p => !p.uniforme);

  const productos = stock.productos.filter(p => vista === "todos" || (vista === "venta" ? p.vendible : !p.vendible));
  const sinPrecio = stock.productos.filter(p => p.vendible && p.activo && p.precio === null).length;
  const href = (cambios: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries<string | undefined>({ ver: vista === "venta" ? undefined : vista, ...cambios })) if (v) u.set(k, v);
    return `/productos${u.size ? `?${u}` : ""}`;
  };
  const campos = (p?: (typeof productos)[number]) => <>
    {p && <input type="hidden" name="productoId" value={p.id} />}
    <div className="grilla">
      <label>Nombre<input name="nombre" required maxLength={120} defaultValue={p?.nombre} placeholder="Aceite de cutículas 15 ml" /></label>
      <label>Código (opcional)<input name="sku" maxLength={40} defaultValue={p?.sku ?? ""} /></label>
      <label>Unidad de medida<select name="unidad" defaultValue={p?.unidad ?? "UNIDAD"}>{UNIDADES.map(u => <option key={u} value={u}>{UNIDADES_ETIQUETA[u]}</option>)}</select></label>
      {!p && (stock.puede.productoGlobal && stock.puede.productoSede
        ? <label>Para<select name="sedeId" defaultValue={sede.id}><option value={sede.id}>Solo {sede.nombre}</option><option value="">Todas las sedes</option></select></label>
        : !stock.puede.productoGlobal && <input type="hidden" name="sedeId" value={sede.id} />)}
    </div>
    <label className="check"><input type="checkbox" name="vendible" defaultChecked={p ? p.vendible : vista !== "interno"} />Se vende en recepción</label>
    {p && <label className="check"><input type="checkbox" name="activo" defaultChecked={p.activo} />Activo (si lo desmarcás, deja de ofrecerse en el cobro)</label>}
  </>;

  return <section className="panel">
    <p className="eyebrow">PRODUCTOS · {sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera"><h1>Productos</h1>
      {stock.puede.administrarProductos && <Link href={href({ nuevo: "1" })} className="boton" scroll={false}>+ Nuevo producto</Link>}</div>
    <p className="intro">Los productos generales son comunes a todas las sedes; los «propios» existen solo en su sede. El precio de venta es de cada sede (acá, el de <strong>{sede.nombre}</strong>); el stock se carga con compras desde <Link href="/stock">Stock</Link>.</p>
    {sinPrecio > 0 && stock.puede.precio && <p className="alerta aviso">{sinPrecio === 1 ? "Hay 1 producto vendible" : `Hay ${sinPrecio} productos vendibles`} sin precio en {sede.nombre}: no se pueden cobrar hasta que tengan uno.</p>}

    {stock.puede.administrarProductos && q.nuevo && <div className="form-seccion">
      <h2>Nuevo producto</h2>
      <Formulario accion={accionGuardarProducto} boton="Crear producto">{campos()}</Formulario>
      <p className="ayuda">Después de crearlo, cargale el precio de venta en la tabla. La unidad no se puede cambiar una vez que hay movimientos. <Link href={href({})} scroll={false}>Cancelar</Link></p>
    </div>}

    <nav className="pestanas" aria-label="Qué productos ver">{(Object.keys(VISTAS) as Vista[]).map(v =>
      <Link key={v} href={href({ ver: v === "venta" ? undefined : v })} aria-current={v === vista ? "page" : undefined}>{VISTAS[v]}</Link>)}</nav>

    {productos.length ? <div className="reporte-tabla tabla-precios"><table>
      <thead><tr><th scope="col">Producto</th><th scope="col" className="num">Stock en {sede.nombre}</th><th scope="col" className="num">Precio de venta</th><th scope="col">Estado</th>
        {stock.productos.some(p => p.editable) && <th scope="col" aria-label="Acciones" />}</tr></thead>
      <tbody>{productos.map(p => {
        const editando = q.editar === p.id && p.editable;
        return [<tr key={p.id} className={p.activo ? undefined : "apagada"}>
          <th scope="row"><Link href={`/stock/${p.id}`}>{p.nombre}</Link><small>{[p.sku, UNIDADES_ETIQUETA[p.unidad], p.propio ? `propio de ${sede.nombre}` : null].filter(Boolean).join(" · ")}</small></th>
          <td className="num">{cantidad(p.cantidad, p.unidad)}</td>
          <td className="num">{!p.vendible ? <span className="ayuda">no se vende</span>
            : stock.puede.precio ? <Formulario accion={accionPrecioProducto} boton="Guardar" className="en-linea precio-en-linea" secundario>
              <input type="hidden" name="sedeId" value={sede.id} /><input type="hidden" name="productoId" value={p.id} />
              <input name="precio" defaultValue={p.precio ?? ""} inputMode="decimal" placeholder="Sin precio" aria-label={`Precio de ${p.nombre}`} className="corto" />
            </Formulario> : pesos(p.precio)}</td>
          <td><span className={p.activo ? "tag estado-confirmada" : "tag"}>{p.activo ? "Activo" : "Inactivo"}</span></td>
          {stock.productos.some(x => x.editable) && <td>{!p.editable ? null : editando ? <Link href={href({})} scroll={false}>Cerrar</Link> : <Link href={href({ editar: p.id })} scroll={false}>Editar</Link>}</td>}
        </tr>,
        editando && <tr key={`${p.id}-editar`} className="abierta"><td colSpan={5}>
          <Formulario accion={accionGuardarProducto} boton="Guardar cambios">{campos(p)}</Formulario>
        </td></tr>];
      })}</tbody>
    </table></div>
      : <p className="intro">{vista === "venta" ? "Todavía no hay productos para la venta." : vista === "interno" ? "No hay productos de consumo interno." : "La organización todavía no cargó productos."}
        {stock.puede.administrarProductos && <> <Link href={href({ nuevo: "1" })} scroll={false}>Crear el primero</Link>.</>}</p>}
    {!stock.puede.administrarProductos && <p className="ayuda pie-tabla">Crear y editar productos es de la administración; desde acá podés cargar el precio en tu sede.</p>}
    {stock.puede.administrarProductos && !stock.puede.productoGlobal && <p className="ayuda pie-tabla">Los productos que creás quedan solo para {sede.nombre}. Los generales los edita la administración central.</p>}
  </section>;
}

import Link from "next/link";
import { formatoPesos } from "@nailnet/domain/ventas";
import type { Celda } from "@nailnet/domain/reportes";
import type { Tabla as DatosTabla } from "./tablas";

const SECCIONES = [["", "Resultado"], ["/cashflow", "Cashflow"], ["/cajas", "Posición de cajas"], ["/ingresos", "Ingresos"], ["/egresos", "Egresos"], ["/previstos", "Gastos previstos"]] as const;

export function Encabezado({ sede, titulo, actual }: { sede: string; titulo: string; actual: (typeof SECCIONES)[number][0] }) {
  return <>
    <p className="eyebrow">FINANZAS · {sede.toUpperCase()}</p>
    <h1>{titulo}</h1>
    <nav className="pestanas" aria-label="Secciones de finanzas">{SECCIONES.map(([ruta, nombre]) => <Link key={ruta} href={`/finanzas${ruta}`} aria-current={ruta === actual ? "page" : undefined}>{nombre}</Link>)}</nav>
  </>;
}
export const SinSedes = () => <section className="panel"><h1>Finanzas</h1><p className="intro">No tenés sedes asignadas.</p></section>;

export const Dato = ({ titulo, valor, detalle }: { titulo: string; valor: bigint | string; detalle?: React.ReactNode }) =>
  <article className="fila"><p>{titulo}</p><strong className={typeof valor === "bigint" && valor < 0n ? "importe-negativo" : undefined}>{typeof valor === "bigint" ? formatoPesos(valor) : valor}</strong>{detalle && <small>{detalle}</small>}</article>;

const numero = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits: 1 });
const celda = (c: Celda) => c === null ? "—" : typeof c === "bigint" ? formatoPesos(c) : typeof c === "number" ? `${numero(c)} %` : c;

/** La tabla con su CSV: `q` son los mismos filtros de la pantalla. */
export function Tabla({ t, seccion, q, vacio }: { t: DatosTabla; seccion: string; q: Record<string, string | null | undefined>; vacio: string }) {
  const params = new URLSearchParams(Object.entries({ seccion, ...q }).flatMap(([k, v]) => v ? [[k, v]] : []));
  // Una columna es de números si alguna fila tiene un importe o un porcentaje: así el encabezado queda sobre sus valores.
  const esNumero = t.encabezados.map((_, i) => t.filas.some(f => typeof f.celdas[i] === "bigint" || typeof f.celdas[i] === "number"));
  return <>
    <div className="fila-cabecera"><h2 className="reporte-titulo">{t.titulo}</h2>{t.filas.length > 0 && <a className="boton secundario" href={`/finanzas/csv?${params}`} download>Descargar CSV</a>}</div>
    {t.filas.length ? <div className="reporte-tabla finanzas-tabla"><table>
      <thead><tr>{t.encabezados.map((e, i) => <th key={e} scope="col" className={esNumero[i] ? "num" : undefined}>{e}</th>)}</tr></thead>
      <tbody>{t.filas.map((f, k) => <tr key={k} className={f.tono}>{f.celdas.map((c, i) => {
        const clase = [esNumero[i] ? "num" : "", typeof c === "bigint" && c < 0n ? "importe-negativo" : ""].filter(Boolean).join(" ") || undefined;
        return i ? <td key={i} className={clase}>{celda(c)}</td> : <th key={i} scope="row">{f.href ? <Link href={f.href}>{celda(c)}</Link> : celda(c)}</th>;
      })}</tr>)}</tbody>
    </table></div> : <p className="intro">{vacio}</p>}
  </>;
}

export function Periodo({ desde, hasta, ruta, atajos, children }: { desde: string; hasta: string; ruta: string; atajos?: { nombre: string; desde: string; hasta: string }[]; children?: React.ReactNode }) {
  return <form className="en-linea finanzas-filtros">
    <label>Desde<input type="date" name="desde" defaultValue={desde} /></label>
    <label>Hasta<input type="date" name="hasta" defaultValue={hasta} /></label>
    {children}
    <button className="secundario">Ver</button>
    {atajos?.map(a => <Link key={a.nombre} href={`${ruta}?${new URLSearchParams({ desde: a.desde, hasta: a.hasta })}`}>{a.nombre}</Link>)}
  </form>;
}
export const Elegir = ({ name, etiqueta, valor, todos, opciones }: { name: string; etiqueta: string; valor?: string; todos: string; opciones: readonly (readonly [string, string])[] }) =>
  <label>{etiqueta}<select name={name} defaultValue={valor ?? ""}><option value="">{todos}</option>{opciones.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></label>;
export const Error = ({ texto, seMuestra = "el mes en curso" }: { texto: string | null; seMuestra?: string }) => texto && <p className="alerta error" role="alert">{texto}. Se muestra {seMuestra}.</p>;

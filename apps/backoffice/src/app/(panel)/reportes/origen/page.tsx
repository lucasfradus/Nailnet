import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { mesDe, sumarDias } from "@nailnet/domain/gastos";
import { DatosInvalidos } from "@nailnet/database/access";
import { reporteOrigen, type CuentaOrigen, type FilaOrigen } from "@nailnet/database/origen-reserva";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionReservasMeta } from "./acciones";

export const metadata: Metadata = { title: "Origen de las reservas · Sicurella" };

const ORIGEN: Record<FilaOrigen, string> = {
  META_PAGO: "Anuncios de Meta", ORGANICO: "Orgánico", OTRO: "Otro", SIN_IDENTIFICAR: "Sin identificar", SIN_DATOS: "Sin datos (anteriores a la medición)",
};
const fecha = (f: string) => f.split("-").reverse().join("/");
const ENCABEZADOS = ["Reservas", "Nuevos", "Habituales", "Canceladas", "Vencidas sin seña"];
/** Sin datos no se sabe si era nueva: se muestra «—», no cero. */
const celdas = (c: CuentaOrigen, sinTipo = false) => [c.total, sinTipo ? "—" : c.nuevas, sinTipo ? "—" : c.habituales, c.canceladas, c.vencidas];

/** De dónde vino cada reserva web de la sede y comparación con lo que informa Meta (doc 67). */
export default async function OrigenReservas({ searchParams }: { searchParams: Promise<{ desde?: string; hasta?: string }> }) {
  const q = await searchParams;
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verReportes) notFound();
  if (!sede) return <section className="panel"><h1>Origen de las reservas</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const esteMes = mesDe(aLocal(new Date(), sede.timezone).fecha), mesAnterior = mesDe(sumarDias(esteMes.desde, -1));
  const pedir = (desde: string, hasta: string) => reporteOrigen(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, desde, hasta });
  // Un período inválido no rompe la pantalla: avisa y muestra el mes en curso.
  const consulta = await pedir(q.desde || esteMes.desde, q.hasta || esteMes.hasta).then(r => ({ r, error: null }), (e: unknown) => {
    if (e instanceof AccesoDenegado) notFound();
    if (e instanceof DatosInvalidos) return { r: null, error: e.message };
    throw e;
  });
  const r = consulta.r ?? await pedir(esteMes.desde, esteMes.hasta);
  const enlace = (p: { desde: string; hasta: string }) => `/reportes/origen?${new URLSearchParams(p)}`;
  const oculto = <><input type="hidden" name="sedeId" value={sede.id} /><input type="hidden" name="desde" value={r.desde} /><input type="hidden" name="hasta" value={r.hasta} /></>;

  const Tabla = ({ primera, filas }: { primera: string; filas: { clave: string; nombre: string; valores: (string | number)[]; detalle?: boolean }[] }) =>
    <div className="reporte-tabla"><table>
      <thead><tr>{[primera, ...ENCABEZADOS].map((e, i) => <th key={e} scope="col" className={i ? "num" : undefined}>{e}</th>)}</tr></thead>
      <tbody>{filas.map(f => <tr key={f.clave}><th scope="row">{f.detalle ? `↳ ${f.nombre}` : f.nombre}</th>{f.valores.map((v, i) => <td key={i} className="num">{v}</td>)}</tr>)}</tbody>
    </table></div>;

  return <section className="panel">
    <p className="eyebrow">REPORTES · {sede.nombre.toUpperCase()}</p>
    <h1>Origen de las reservas</h1>
    <p className="intro"><Link href="/reportes">Volver a Reportes</Link></p>
    <form className="en-linea">
      <label>Desde<input type="date" name="desde" defaultValue={r.desde} /></label>
      <label>Hasta<input type="date" name="hasta" defaultValue={r.hasta} /></label>
      <button className="secundario">Ver período</button>
      <Link href={enlace(esteMes)}>Este mes</Link>
      <Link href={enlace(mesAnterior)}>Mes anterior</Link>
    </form>
    {consulta.error && <p className="alerta error" role="alert">{consulta.error}. Se muestra el mes en curso.</p>}

    <h2 className="subtitulo">Reservas web por origen</h2>
    <p className="ayuda">Por el día en que se hizo la reserva, no el del turno, {fecha(r.desde)} al {fecha(r.hasta)}. Nuevos y habituales no incluyen las canceladas ni las vencidas. Una reserva reprogramada cuenta una sola vez.</p>
    <Tabla primera="Origen" filas={[
      ...r.origenes.filter(o => o.origen !== "SIN_DATOS" || o.total > 0).map(o => ({ clave: o.origen, nombre: ORIGEN[o.origen], valores: celdas(o, o.origen === "SIN_DATOS") })),
      { clave: "total", nombre: "Total web", valores: celdas(r.total) },
    ]} />
    <p className="ayuda">Además, {r.local} {r.local === 1 ? "turno cargado" : "turnos cargados"} por el local, sin contar a quienes llegaron sin turno.</p>

    <h2 className="subtitulo">Anuncios de Meta por campaña</h2>
    {r.campanas.length ? <Tabla primera="Campaña y anuncio" filas={r.campanas.flatMap(c => [
      { clave: c.clave, nombre: c.nombre, valores: celdas(c) },
      ...c.anuncios.map(a => ({ clave: `${c.clave}·${a.clave}`, nombre: a.nombre, valores: celdas(a), detalle: true })),
    ])} /> : <p className="intro">Ninguna reserva vino de un anuncio de Meta en el período.</p>}

    <h2 className="subtitulo">Comparación con Meta</h2>
    <p className="alerta aviso">Meta puede asignar la reserva a la fecha del anuncio y no a la de la reserva. Compará períodos cerrados de varias semanas. Es normal que los números no coincidan.</p>
    <p className="ayuda">Cargá el número de Ads Manager para este mismo período ({fecha(r.desde)} al {fecha(r.hasta)}), con la columna de 7 días por clic. Queda guardado para ese período; para borrarlo, dejalo vacío. NailNet cuenta todas las creadas, también las que después se cancelaron, igual que Meta.</p>
    {r.comparacion.length > 0 && <div className="reporte-tabla"><table>
      <thead><tr><th scope="col">Campaña</th><th scope="col" className="num">Según NailNet</th><th scope="col" className="num">Según Meta</th><th scope="col" className="num">Diferencia</th><th scope="col">Cargar</th></tr></thead>
      <tbody>{r.comparacion.map(c => <tr key={c.clave}>
        <th scope="row">{c.nombre}</th><td className="num">{c.nailnet}</td><td className="num">{c.meta ?? "—"}</td>
        <td className="num">{c.diferencia === null ? "—" : c.diferencia > 0 ? `+${c.diferencia}` : c.diferencia}</td>
        <td><Formulario key={`${r.desde}${r.hasta}${c.meta}`} accion={accionReservasMeta} boton="Guardar" className="en-linea" secundario>
          {oculto}<input type="hidden" name="campana" value={c.clave} /><input type="hidden" name="nombre" value={c.nombre} />
          <input name="reservas" inputMode="numeric" pattern="[0-9]*" maxLength={6} defaultValue={c.meta ?? ""} aria-label={`Reservas según Meta de ${c.nombre}`} />
        </Formulario></td>
      </tr>)}</tbody>
    </table></div>}
    <h3 className="reporte-titulo">Agregar una campaña que no está en la lista</h3>
    <Formulario accion={accionReservasMeta} boton="Agregar" secundario>
      {oculto}
      <label>Nombre en Meta<input name="nombre" required maxLength={250} /></label>
      <label>Id de la campaña (opcional)<input name="campana" inputMode="numeric" pattern="[0-9]*" maxLength={30} /></label>
      <label>Reservas según Meta<input name="reservas" inputMode="numeric" pattern="[0-9]+" maxLength={6} required /></label>
    </Formulario>
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { textoPorcentaje } from "@nailnet/domain/comisiones";
import { formatoPesos } from "@nailnet/domain/ventas";
import { DatosInvalidos } from "@nailnet/database/access";
import { propuestaLiquidacion } from "@nailnet/database/liquidaciones";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionCargarLiquidacion } from "../../acciones";
import { fechaCorta } from "../../vista";

export const metadata: Metadata = { title: "Liquidar comisiones · Sicurella" };
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/**
 * L01 etapa 2 (doc 33). Vista previa de la liquidación de la profesional en la sede elegida arriba: qué entra,
 * cuánto da y qué queda para la próxima. Cargarla congela todo; el dueño la aprueba y la paga desde su detalle (doc 42).
 */
export default async function Liquidar({ params, searchParams }: { params: Promise<{ profesionalId: string }>; searchParams: Promise<{ desde?: string; hasta?: string }> }) {
  const [{ profesionalId }, q] = await Promise.all([params, searchParams]);
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verComisiones || !sede) notFound();
  const hoy = aLocal(new Date(), sede.timezone).fecha;
  const mes = { desde: `${hoy.slice(0, 8)}01`, hasta: hoy };
  const pedir = (desde: string, hasta: string) => propuestaLiquidacion(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, profesionalId, desde, hasta });
  let error: string | null = null;
  let p = await pedir(q.desde || mes.desde, q.hasta || mes.hasta).catch(async (e: unknown) => {
    if (e instanceof AccesoDenegado) notFound();
    if (e instanceof DatosInvalidos) { error = e.message; return pedir(mes.desde, mes.hasta); }
    throw e;
  });
  // Sin fechas elegidas: el período que sigue a la última liquidación (o el mes en curso si es la primera).
  if (!q.desde && !q.hasta && p.sugerido) p = await pedir(p.sugerido.desde, p.sugerido.hasta);
  const comisiones = p.lineas.filter(l => l.tipo === "COMISION"), ajustes = p.lineas.filter(l => l.tipo === "AJUSTE");
  const puedeCargar = !p.superpuesta && p.lineas.length > 0 && p.total >= 0n;

  return <section className="panel comisiones">
    <p className="eyebrow"><Link href="/comisiones">COMISIONES</Link> · <Link href={`/comisiones/${p.profesional.id}`}>{p.profesional.nombre.toUpperCase()}</Link> · LIQUIDAR</p>
    <h1>Liquidar a {p.profesional.nombre}</h1>
    <p className="intro">En {sede.nombre}. Entran los servicios cobrados del período que van a comisión, y los de períodos ya liquidados que entonces estaban pendientes de cobro. Las ventas anuladas después de liquidarse se descuentan.</p>

    <form className="en-linea" action={`/comisiones/${p.profesional.id}/liquidar`}>
      <label>Desde<input type="date" name="desde" defaultValue={p.desde} max={hoy} /></label>
      <label>Hasta<input type="date" name="hasta" defaultValue={p.hasta} max={hoy} /></label>
      <button className="secundario">Ver</button>
    </form>
    {p.ultima && <p className="ayuda">Última liquidación: del {fechaCorta(p.ultima.desde)} al {fechaCorta(p.ultima.hasta)}. <Link href={`/comisiones/liquidaciones/${p.ultima.id}`}>Ver</Link></p>}
    {error && <p className="alerta error" role="alert">{error}. Se muestra el mes en curso.</p>}
    {p.superpuesta && <p className="alerta error" role="alert">Se pisa con la liquidación del {fechaCorta(p.superpuesta.desde)} al {fechaCorta(p.superpuesta.hasta)}.{p.sugerido ? ` Elegí fechas desde el ${fechaCorta(p.sugerido.desde)}.` : ""}</p>}

    <div className="comision-total">
      <p>A pagar</p>
      <strong>{formatoPesos(p.total)}</strong>
      <small>Del {fechaCorta(p.desde)} al {fechaCorta(p.hasta)} · {plural(p.comisiones.servicios, "servicio", "servicios")}{p.ajustes.servicios ? ` · ${plural(p.ajustes.servicios, "ajuste", "ajustes")} por ventas anuladas (${formatoPesos(p.ajustes.monto)})` : ""}</small>
    </div>
    {(p.adelantos.lineas.length > 0 || p.adelantos.quedan > 0n) && <p className="ayuda">Generó {formatoPesos(p.generado)} · se descuentan {formatoPesos(p.adelantos.descontado)} de adelantos{p.adelantos.quedan > 0n ? ` · quedan ${formatoPesos(p.adelantos.quedan)} para la próxima` : ""}.</p>}
    {p.adelantos.enEspera.length > 0 && <p className="alerta aviso">{p.adelantos.enEspera.length === 1 ? "Un adelanto" : `${p.adelantos.enEspera.length} adelantos`} por {formatoPesos(p.adelantos.enEspera.reduce((s, a) => s + a.saldo, 0n))} no se descuentan: {p.profesional.nombre.split(" ")[0]} todavía no confirmó que los recibió{p.adelantos.enEspera.some(a => a.estado === "NO_RECIBIDO") ? " (o avisó que no)" : ""}.</p>}
    {p.pendientes.servicios > 0 && <p className="alerta aviso">{plural(p.pendientes.servicios, "servicio del período está pendiente", "servicios del período están pendientes")} de cobro ({formatoPesos(p.pendientes.comision)}): quedan para la próxima liquidación.</p>}
    {p.total < 0n && <p className="alerta error" role="alert">Los ajustes superan lo generado: elegí un período más largo.</p>}

    <h2 className="subtitulo">Servicios</h2>
    {!comisiones.length && <p className="intro">No hay servicios cobrados sin liquidar en el período.</p>}
    <div className="tabla">{comisiones.map(l => <article key={l.ventaItemId} className="fila comision-servicio">
      <div><h2><Link href={`/ventas/${l.ventaId}`}>{l.servicio}</Link></h2><p>{fechaCorta(l.fecha)} · {l.clienta}</p></div>
      <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong><small>{textoPorcentaje(l.porcentaje)} de {formatoPesos(l.base)}</small></div>
    </article>)}</div>
    {p.adelantos.lineas.length > 0 && <>
      <h2 className="subtitulo">Adelantos que se descuentan</h2>
      <div className="tabla">{p.adelantos.lineas.map(l => <article key={l.adelantoId} className="fila comision-servicio apagada">
        <div><h2>Adelanto del {fechaCorta(l.fecha)}</h2><p>{l.motivo ?? "Sin motivo"}{-l.monto < l.base ? ` · de ${formatoPesos(l.base)}` : ""}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong></div>
      </article>)}</div>
    </>}
    {ajustes.length > 0 && <>
      <h2 className="subtitulo">Ajustes por ventas anuladas</h2>
      <div className="tabla">{ajustes.map(l => <article key={l.ventaItemId} className="fila comision-servicio apagada">
        <div><h2><Link href={`/ventas/${l.ventaId}`}>{l.servicio}</Link></h2><p>{fechaCorta(l.fecha)} · {l.clienta} · se liquidó antes y la venta se anuló</p></div>
        <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong></div>
      </article>)}</div>
    </>}

    {puedeCargar && <Formulario accion={accionCargarLiquidacion} boton={`Cargar liquidación por ${formatoPesos(p.total)}`}
      confirmar={`¿Cargar la liquidación de ${p.profesional.nombre} del ${fechaCorta(p.desde)} al ${fechaCorta(p.hasta)} por ${formatoPesos(p.total)}? Lo que entra queda congelado y pasa al dueño para aprobar.`}>
      <input type="hidden" name="sedeId" value={sede.id} />
      <input type="hidden" name="profesionalId" value={p.profesional.id} />
      <input type="hidden" name="desde" value={p.desde} />
      <input type="hidden" name="hasta" value={p.hasta} />
      <p className="ayuda">Al cargarla queda congelada y pendiente de aprobación. El dueño de la sede la aprueba y la paga (con el medio y el gasto en la sede) o, si hay un error, la rechaza con el motivo y se vuelve a cargar.</p>
    </Formulario>}
  </section>;
}

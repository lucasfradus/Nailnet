import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { textoPorcentaje } from "@nailnet/domain/comisiones";
import { textoMinutos } from "@nailnet/domain/sueldos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { DatosInvalidos } from "@nailnet/database/access";
import { propuestaLiquidacion } from "@nailnet/database/liquidaciones";
import { periodoParaLiquidar } from "@nailnet/database/sueldos";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionCargarLiquidacion, accionCorregirSalida } from "../../acciones";
import { MinimosSemanales, fechaCorta, notaCorreccion, textoModalidad } from "../../vista";

export const metadata: Metadata = { title: "Liquidar · Sicurella" };
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
/** Diferencia contra la jornada que se marca: un cuarto de hora o más, o un día sin jornada. */
const MARGEN_JORNADA = 15;
const diferencia = (minutos: number, jornada: number) => jornada === 0 ? "sin jornada ese día" : Math.abs(minutos - jornada) < MARGEN_JORNADA ? null : `${minutos > jornada ? "+" : "−"}${textoMinutos(Math.abs(minutos - jornada))} contra la jornada`;

/**
 * L01 etapa 2 (doc 33). Vista previa de la liquidación de la profesional en la sede elegida arriba: qué entra,
 * cuánto da y qué queda para la próxima. Cargarla congela todo; el dueño la aprueba y se paga desde su detalle (doc 42).
 * Sin fechas elegidas propone la semana (o el mes) que falta liquidar (doc 62).
 */
export default async function Liquidar({ params, searchParams }: { params: Promise<{ profesionalId: string }>; searchParams: Promise<{ desde?: string; hasta?: string; ajuste?: string; motivo?: string }> }) {
  const [{ profesionalId }, q] = await Promise.all([params, searchParams]);
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verComisiones || !sede) notFound();
  const hoy = aLocal(new Date(), sede.timezone).fecha;
  const reglas = await periodoParaLiquidar(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, profesionalId }).catch(e => { if (e instanceof AccesoDenegado) notFound(); throw e; });
  if (reglas.arranque && reglas.arranque > hoy) return <section className="panel comisiones">
    <p className="eyebrow"><Link href="/comisiones">LIQUIDACIÓN DE SUELDOS</Link> · LIQUIDAR</p>
    <h1>Todavía no se liquida por sistema</h1>
    <p className="intro">En {sede.nombre} se empieza el {fechaCorta(reglas.arranque)}. <Link href="/comisiones#configuracion">Ver la fecha de arranque</Link></p>
  </section>;
  // Ya liquidado hasta hoy: se muestra el día de hoy, con el aviso de que se pisa.
  const propuesto = reglas.periodo ?? { desde: hoy, hasta: hoy };
  // Un ajuste manual (premio o descuento, con motivo) entra en la vista previa y en la carga.
  let ajuste = { ajusteMonto: q.ajuste ?? "", ajusteMotivo: q.motivo ?? "" };
  const pedir = (desde: string, hasta: string) => propuestaLiquidacion(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, profesionalId, desde, hasta, ...ajuste });
  let error: string | null = null;
  const p = await pedir(q.desde || propuesto.desde, q.hasta || propuesto.hasta).catch(async (e: unknown) => {
    if (e instanceof AccesoDenegado) notFound();
    if (!(e instanceof DatosInvalidos)) throw e;
    error = e.message;
    // Si lo que falló fue el ajuste, se muestra el mismo período sin él; si no, el propuesto.
    ajuste = { ajusteMonto: "", ajusteMotivo: "" };
    return pedir(q.desde || propuesto.desde, q.hasta || propuesto.hasta).catch(() => pedir(propuesto.desde, propuesto.hasta));
  });
  const comisiones = p.lineas.filter(l => l.tipo === "COMISION"), ajustes = p.lineas.filter(l => l.tipo === "AJUSTE");
  const puedeCargar = !p.superpuesta && !p.abiertas.length && (p.lineas.length > 0 || p.sueldo.length > 0 || p.semanal.length > 0 || p.horas.length > 0 || p.minimo.some(l => l.base > 0n || l.monto !== 0n) || !!p.ajuste) && p.generado >= 0n;
  const pagoMinimo = p.minimo.reduce((s, l) => s + l.monto, 0n), pagoSueldo = [...p.sueldo, ...p.semanal].reduce((s, l) => s + l.monto, 0n), pagoHoras = p.horas.reduce((s, l) => s + l.monto, 0n);

  return <section className="panel comisiones">
    <p className="eyebrow"><Link href="/comisiones">LIQUIDACIÓN DE SUELDOS</Link> · <Link href={`/comisiones/${p.profesional.id}`}>{p.profesional.nombre.toUpperCase()}</Link> · LIQUIDAR</p>
    <h1>Liquidar a {p.profesional.nombre}</h1>
    <p className="intro">En {sede.nombre}. Entran los servicios cobrados del período que van a comisión, y los de períodos ya liquidados que entonces estaban pendientes de cobro. Lo ya liquidado se descuenta si después se anuló la venta o se corrigió quién hizo el servicio. Según cómo cobra, entran también el sueldo, las horas en el local o la diferencia hasta su mínimo garantizado.</p>
    <p className="ayuda">Modalidad de pago: <strong>{p.modalidad ? textoModalidad(p.modalidad) : "Comisión"}</strong>{p.conModalidad ? "" : " (no tiene otra cargada)"}. <Link href={`/comisiones/${p.profesional.id}#modalidad`}>Ver o cambiar</Link></p>

    <form className="en-linea" action={`/comisiones/${p.profesional.id}/liquidar`}>
      <label>Desde<input type="date" name="desde" defaultValue={p.desde} max={hoy} /></label>
      <label>Hasta<input type="date" name="hasta" defaultValue={p.hasta} max={hoy} /></label>
      <label>Ajuste manual (opcional)<input name="ajuste" inputMode="decimal" defaultValue={ajuste.ajusteMonto} placeholder="Ej.: 15000 o -2000" /></label>
      <label>Motivo del ajuste<input name="motivo" maxLength={200} defaultValue={ajuste.ajusteMotivo} placeholder="Ej.: premio de diciembre" /></label>
      <button className="secundario">Ver</button>
    </form>
    <p className="ayuda">Un ajuste manual es un premio (importe positivo) o un descuento (con «-»), con su motivo: se suma a la liquidación.</p>
    {p.ultima && <p className="ayuda">Última liquidación: del {fechaCorta(p.ultima.desde)} al {fechaCorta(p.ultima.hasta)}. <Link href={`/comisiones/liquidaciones/${p.ultima.id}`}>Ver</Link></p>}
    {error && <p className="alerta error" role="alert">{error}.</p>}
    {p.abiertas.length > 0 && <div className="alerta error" role="alert">
      <p>Hay {p.abiertas.length === 1 ? "una presencia" : `${p.abiertas.length} presencias`} sin salida en el período: sin la salida no se sabe cuántas horas estuvo. Corregila para poder cargar.</p>
      {p.abiertas.map(a => <Formulario key={a.id} accion={accionCorregirSalida} boton="Corregir salida" className="en-linea">
        <input type="hidden" name="presenciaId" value={a.id} />
        <input type="hidden" name="profesionalId" value={p.profesional.id} />
        <span>{fechaCorta(a.fecha)}: entró a las {a.entrada}</span>
        <label>Salida<input type="time" name="hora" required /></label>
      </Formulario>)}
    </div>}
    {p.superpuesta && <p className="alerta error" role="alert">Se pisa con la liquidación del {fechaCorta(p.superpuesta.desde)} al {fechaCorta(p.superpuesta.hasta)}.{p.sugerido ? ` Elegí fechas desde el ${fechaCorta(p.sugerido.desde)}.` : ""}</p>}

    <div className="comision-total">
      <p>A pagar</p>
      <strong>{formatoPesos(p.total)}</strong>
      <small>Del {fechaCorta(p.desde)} al {fechaCorta(p.hasta)}{pagoSueldo ? ` · sueldo ${formatoPesos(pagoSueldo)}` : ""}{pagoHoras ? ` · horas ${formatoPesos(pagoHoras)}` : ""}{p.comisiones.monto ? ` · comisiones ${formatoPesos(p.comisiones.monto)}` : ""}{pagoMinimo ? ` · mínimo garantizado ${formatoPesos(pagoMinimo)}` : ""}{p.ajuste ? ` · ajuste ${formatoPesos(p.ajuste.monto)}` : ""}{p.comisiones.servicios || (!pagoSueldo && !p.horas.length) ? ` · ${plural(p.comisiones.servicios, "servicio", "servicios")}` : ""}{p.ajustes.servicios ? ` · ${plural(p.ajustes.servicios, "ajuste", "ajustes")} de lo ya liquidado (${formatoPesos(p.ajustes.monto)})` : ""}</small>
    </div>
    {(p.adelantos.lineas.length > 0 || p.adelantos.quedan > 0n) && <p className="ayuda">Generó {formatoPesos(p.generado)} · se descuentan {formatoPesos(p.adelantos.descontado)} de adelantos{p.adelantos.quedan > 0n ? ` · quedan ${formatoPesos(p.adelantos.quedan)} para la próxima` : ""}.</p>}
    {p.adelantos.enEspera.length > 0 && <p className="alerta aviso">{p.adelantos.enEspera.length === 1 ? "Un adelanto" : `${p.adelantos.enEspera.length} adelantos`} por {formatoPesos(p.adelantos.enEspera.reduce((s, a) => s + a.saldo, 0n))} no se descuentan: {p.profesional.nombre.split(" ")[0]} todavía no confirmó que los recibió{p.adelantos.enEspera.some(a => a.estado === "NO_RECIBIDO") ? " (o avisó que no)" : ""}.</p>}
    {p.pendientes.servicios > 0 && <p className="alerta aviso">{plural(p.pendientes.servicios, "servicio del período está pendiente", "servicios del período están pendientes")} de cobro ({formatoPesos(p.pendientes.comision)}): quedan para la próxima liquidación.</p>}
    {p.generado < 0n && <p className="alerta error" role="alert">Los descuentos superan lo generado: revisá el ajuste o elegí un período más largo.</p>}

    <MinimosSemanales lineas={p.minimo} />
    {p.semanal.length > 0 && <>
      <h2 className="subtitulo">Sueldo semanal</h2>
      <div className="tabla">{p.semanal.map(l => <article key={l.desde} className="fila comision-servicio">
        <div><h2>Del {fechaCorta(l.desde)} al {fechaCorta(l.hasta)}</h2><p>{l.dias === 7 ? "Semana completa" : `${l.dias} de 7 días`}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong><small>{formatoPesos(l.base)} por semana</small></div>
      </article>)}</div>
    </>}
    {p.sueldo.length > 0 && <>
      <h2 className="subtitulo">Sueldo</h2>
      <div className="tabla">{p.sueldo.map(l => <article key={l.desde} className="fila comision-servicio">
        <div><h2>Del {fechaCorta(l.desde)} al {fechaCorta(l.hasta)}</h2><p>{l.dias === l.diasMes ? "Mes completo" : `${l.dias} de ${l.diasMes} días`}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong><small>sueldo de {formatoPesos(l.base)}</small></div>
      </article>)}</div>
    </>}
    {p.horas.length > 0 && <>
      <h2 className="subtitulo">Horas en el local</h2>
      <div className="tabla">{p.horas.map(l => { const d = diferencia(l.minutos, l.jornada); return <article key={l.fecha} className="fila comision-servicio">
        <div><h2>{fechaCorta(l.fecha)} · {textoMinutos(l.minutos)}</h2><p>{l.tramos.join(", ")}{l.jornada ? ` · jornada ${textoMinutos(l.jornada)}` : ""}</p>{l.nota && <p>{l.nota}</p>}{d && <span className="tag estado-pendiente">{d}</span>}</div>
        <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong><small>{formatoPesos(l.base)} la hora</small></div>
      </article>; })}</div>
      <p className="ayuda pie-tabla">Las horas salen de la entrada y la salida que marca recepción. Las diferencias de un cuarto de hora o más contra la jornada quedan marcadas para revisarlas.</p>
    </>}
    {p.ajuste && <>
      <h2 className="subtitulo">Ajuste manual</h2>
      <div className="tabla"><article className="fila comision-servicio">
        <div><h2>{p.ajuste.monto < 0n ? "Descuento" : "Premio"}</h2><p>{p.ajuste.motivo}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(p.ajuste.monto)}</strong></div>
      </article></div>
    </>}

    {(comisiones.length > 0 || (!pagoSueldo && !p.horas.length)) && <h2 className="subtitulo">Servicios</h2>}
    {!comisiones.length && !pagoSueldo && !p.horas.length && <p className="intro">No hay servicios cobrados sin liquidar en el período.</p>}
    <div className="tabla">{comisiones.map(l => <article key={`${l.ventaItemId}${l.correccionId ?? ""}`} className="fila comision-servicio">
      <div><h2><Link href={`/ventas/${l.ventaId}`}>{l.servicio}</Link></h2><p>{fechaCorta(l.fecha)} · {l.clienta}{notaCorreccion(l)}</p></div>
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
      <h2 className="subtitulo">Ajustes de lo ya liquidado</h2>
      <div className="tabla">{ajustes.map(l => <article key={`${l.ventaItemId}${l.correccionId ?? ""}`} className="fila comision-servicio apagada">
        <div><h2><Link href={`/ventas/${l.ventaId}`}>{l.servicio}</Link></h2><p>{fechaCorta(l.fecha)} · {l.clienta}{notaCorreccion(l)}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong></div>
      </article>)}</div>
    </>}

    {puedeCargar && <Formulario accion={accionCargarLiquidacion} boton={`Cargar liquidación por ${formatoPesos(p.total)}`}
      confirmar={`¿Cargar la liquidación de ${p.profesional.nombre} del ${fechaCorta(p.desde)} al ${fechaCorta(p.hasta)} por ${formatoPesos(p.total)}? Lo que entra queda congelado y pasa al dueño para aprobar.`}>
      <input type="hidden" name="sedeId" value={sede.id} />
      <input type="hidden" name="profesionalId" value={p.profesional.id} />
      <input type="hidden" name="desde" value={p.desde} />
      <input type="hidden" name="hasta" value={p.hasta} />
      <input type="hidden" name="ajuste" value={ajuste.ajusteMonto} />
      <input type="hidden" name="motivo" value={ajuste.ajusteMotivo} />
      <p className="ayuda">Al cargarla queda congelada y pendiente de aprobación. El dueño de la sede la aprueba o, si hay un error, la rechaza con el motivo y se vuelve a cargar. Aprobada, la pagan el dueño o la administración.</p>
    </Formulario>}
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { periodosRapidos } from "@nailnet/domain/comisiones";
import { formatoPesos } from "@nailnet/domain/ventas";
import { DatosInvalidos } from "@nailnet/database/access";
import { comisionesProfesional, resumenComisionesSede } from "@nailnet/database/comisiones";
import { listarLiquidaciones } from "@nailnet/database/liquidaciones";
import { misAdelantos } from "@nailnet/database/adelantos";
import { Formulario } from "@/components/formulario";
import { accionResponderAdelanto } from "./acciones";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { FilaAdelanto, ListaLiquidaciones, SelectorPeriodo, VistaComisiones, fechaCorta } from "./vista";

export const metadata: Metadata = { title: "Comisiones · Sicurella" };
type Params = { desde?: string; hasta?: string };
const TZ_POR_DEFECTO = "America/Argentina/Buenos_Aires";

/** Un período inválido no rompe la pantalla: avisa y muestra el mes en curso. */
async function conPeriodo<T>(q: Params, hoy: string, pedir: (desde: string, hasta: string) => Promise<T>) {
  const mes = periodosRapidos(hoy).find(p => p.clave === "mes")!;
  try {
    return { r: await pedir(q.desde || mes.desde, q.hasta || mes.hasta), error: null };
  } catch (e) {
    if (e instanceof DatosInvalidos) return { r: await pedir(mes.desde, mes.hasta), error: e.message };
    throw e;
  }
}

/**
 * L01 (doc 33). La administración ve el resumen de la sede elegida arriba: cuánto cobra cada profesional.
 * La profesional que entra con su usuario ve directamente lo suyo.
 */
export default async function Comisiones({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams;
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  const actorId = sesion.usuario.id;

  if (!puede.verComisiones) {
    if (!puede.misComisiones) notFound();
    const hoy = aLocal(new Date(), sede?.timezone ?? TZ_POR_DEFECTO).fecha;
    const consulta = await conPeriodo(q, hoy, (desde, hasta) => comisionesProfesional(db(), actorId, organizacion.id, { desde, hasta })).catch(e => {
      if (e instanceof AccesoDenegado) return null;
      throw e;
    });
    const adelantos = consulta ? await misAdelantos(db(), actorId, organizacion.id) : null;
    return <section className="panel comisiones">
      <p className="eyebrow">MIS COMISIONES</p>
      <h1>{consulta ? `Hola, ${consulta.r.profesional.nombre.split(" ")[0]}` : "Mis comisiones"}</h1>
      {!consulta ? <p className="alerta aviso">Tu usuario todavía no está vinculado a tu ficha del staff. Pedíselo a la administración del local.</p> : <>
        <SelectorPeriodo ruta="/comisiones" hoy={hoy} desde={consulta.r.desde} hasta={consulta.r.hasta} />
        {consulta.error && <p className="alerta error" role="alert">{consulta.error}. Se muestra el mes en curso.</p>}
        {!!adelantos?.porConfirmar && <p className="alerta aviso" role="status">{adelantos.porConfirmar === 1 ? "Tenés un adelanto para confirmar" : `Tenés ${adelantos.porConfirmar} adelantos para confirmar`}: más abajo, en «Mis adelantos».</p>}
        <VistaComisiones c={consulta.r} adelantos={adelantos?.porDescontar ?? 0n} />
        {!!adelantos?.lista.length && <>
          <h2 className="subtitulo" id="adelantos">Mis adelantos</h2>
          <div className="tabla">{adelantos.lista.map(a => <FilaAdelanto key={a.id} a={a} propia mostrarSede>
            {a.estado !== "CONFIRMADO" && <div className="acciones">
              <Formulario accion={accionResponderAdelanto} boton={a.estado === "NO_RECIBIDO" ? "Sí, lo recibí" : "Lo recibí"} className="en-linea">
                <input type="hidden" name="adelantoId" value={a.id} /><input type="hidden" name="recibido" value="si" />
              </Formulario>
              {a.estado === "PENDIENTE" && <Formulario accion={accionResponderAdelanto} boton="No lo recibí" secundario className="en-linea" confirmar="¿Avisar a la administración que no recibiste este adelanto?">
                <input type="hidden" name="adelantoId" value={a.id} /><input type="hidden" name="recibido" value="no" />
              </Formulario>}
            </div>}
          </FilaAdelanto>)}</div>
          <p className="ayuda pie-tabla">Los adelantos que confirmaste se descuentan de tu próxima liquidación, hasta dejarla en 0; lo que no entra queda para la siguiente.</p>
        </>}
        <h2 className="subtitulo">Mis liquidaciones</h2>
        <ListaLiquidaciones liquidaciones={await listarLiquidaciones(db(), actorId, organizacion.id)} mostrar="sede" />
      </>}
    </section>;
  }

  if (!sede) return <section className="panel"><h1>Comisiones</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const hoy = aLocal(new Date(), sede.timezone).fecha;
  const consulta = await conPeriodo(q, hoy, (desde, hasta) => resumenComisionesSede(db(), actorId, organizacion.id, { sedeId: sede.id, desde, hasta })).catch(e => {
    if (e instanceof AccesoDenegado) notFound();
    throw e;
  });
  const r = consulta.r;
  const periodo = new URLSearchParams({ desde: r.desde, hasta: r.hasta }).toString();

  return <section className="panel comisiones">
    <p className="eyebrow">COMISIONES · {sede.nombre.toUpperCase()}</p>
    <h1>Comisiones</h1>
    <SelectorPeriodo ruta="/comisiones" hoy={hoy} desde={r.desde} hasta={r.hasta} />
    {consulta.error && <p className="alerta error" role="alert">{consulta.error}. Se muestra el mes en curso.</p>}

    <div className="resumen indicadores">
      <article className="fila"><p>A pagar</p><strong>{formatoPesos(r.total.aCobrar)}</strong><small>Servicios cobrados del {fechaCorta(r.desde)} al {fechaCorta(r.hasta)}</small></article>
      <article className="fila"><p>Pendiente de cobro</p><strong>{formatoPesos(r.total.pendiente)}</strong><small>Se suma cuando la clienta termine de pagar</small></article>
      <article className="fila"><p>Bonificados</p><strong>{r.total.bonificados}</strong><small>Sin cargo para la clienta: pagan comisión igual</small></article>
    </div>

    <div className="fila-cabecera"><h2 className="subtitulo">Por persona del staff</h2>
      {r.profesionales.length > 0 && <a className="boton secundario" href={`/comisiones/csv?${periodo}`} download>Descargar CSV</a>}</div>
    {r.profesionales.length ? <div className="reporte-tabla"><table>
      <thead><tr>
        <th scope="col">Staff</th><th scope="col" className="num">Servicios</th><th scope="col" className="num">A pagar</th>
        <th scope="col" className="num">Pendiente</th><th scope="col" className="num">Bonificados</th><th scope="col" aria-label="Liquidar"></th>
      </tr></thead>
      <tbody>{r.profesionales.map(p => <tr key={p.id}>
        <th scope="row">
          <Link href={`/comisiones/${p.id}?${periodo}`}>{p.nombre}</Link>
          {!p.reglas && !p.conModalidad && <> <Link className="tag sin-comision" href={`/profesionales/${p.id}#comisiones`}>Sin reglas</Link></>}
          {p.reglas > 0 && !p.conUsuario && <> <span className="tag" title="No tiene usuario para ver sus comisiones">Sin acceso</span></>}
        </th>
        <td className="num">{p.resumen.realizados}</td>
        <td className="num"><strong>{formatoPesos(p.resumen.aCobrar.comision)}</strong></td>
        <td className="num">{formatoPesos(p.resumen.pendientes.comision)}</td>
        <td className="num">{p.resumen.bonificados}</td>
        <td>{(p.reglas > 0 || p.conModalidad) && <Link className="boton secundario" href={`/comisiones/${p.id}/liquidar`}>Liquidar</Link>}</td>
      </tr>)}</tbody>
    </table></div> : <p className="intro">Nadie hizo servicios en el período y nadie del staff de la sede tiene reglas de comisión. Configuralas desde la ficha de cada persona del staff.</p>}

    <h2 className="subtitulo">Liquidaciones de la sede</h2>
    <ListaLiquidaciones liquidaciones={(await listarLiquidaciones(db(), actorId, organizacion.id, { sedeId: sede.id }).catch(e => { if (e instanceof AccesoDenegado) return []; throw e; })).slice(0, 20)} mostrar="profesional" />
    <p className="ayuda pie-tabla">«Liquidar» carga lo que se le debe a alguien del staff por un período (fechas libres, sin pisarse con otra liquidación). El dueño de la sede la aprueba o la rechaza, y la paga: al pagarla se registra un gasto «Comisiones» en la sede.</p>
    <p className="ayuda pie-tabla">Qué servicios van a comisión y con qué porcentaje se configura en la ficha de cada persona del staff (Staff › nombre › Comisiones). La base es el precio en efectivo del servicio al momento de la venta; los bonificados pagan comisión igual.</p>
  </section>;
}

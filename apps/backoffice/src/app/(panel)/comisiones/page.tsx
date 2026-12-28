import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { periodosRapidos } from "@nailnet/domain/comisiones";
import { FRECUENCIAS, NOMBRE_FRECUENCIA } from "@nailnet/domain/sueldos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { DatosInvalidos } from "@nailnet/database/access";
import { comisionesProfesional, resumenComisionesSede } from "@nailnet/database/comisiones";
import { cambiosProfesionalSede } from "@nailnet/database/correcciones-profesional";
import { listarLiquidaciones, miSaldo } from "@nailnet/database/liquidaciones";
import { misAdelantos } from "@nailnet/database/adelantos";
import { misRecibosSinFirmar, recibosDeSede } from "@nailnet/database/recibos-staff";
import { configuracionLiquidacion } from "@nailnet/database/sueldos";
import { avisosAdelantos, misSolicitudesAdelanto } from "@nailnet/database/solicitudes-adelanto";
import { Formulario } from "@/components/formulario";
import { accionCancelarAdelanto, accionGuardarConfiguracionLiquidacion, accionPedirAdelanto, accionResponderAdelanto } from "./acciones";
import { CamposPedido, FilaPedido, TarjetaSaldo } from "./adelantos-vista";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { ListaRecibos } from "../recibos/vista";
import { CambiosProfesional } from "./cambios-profesional";
import { FilaAdelanto, ListaLiquidaciones, SelectorPeriodo, VistaComisiones, fechaCorta } from "./vista";

export const metadata: Metadata = { title: "Liquidación de sueldos · Sicurella" };
type Params = { desde?: string; hasta?: string };
const TZ_POR_DEFECTO = "America/Argentina/Buenos_Aires";

/** Un período inválido no rompe la pantalla: avisa y muestra el de entrada (el mes para el staff; para la administración, según cada cuánto liquida). */
async function conPeriodo<T>(q: Params, hoy: string, pedir: (desde: string, hasta: string) => Promise<T>, clave: "semana" | "mes" = "mes") {
  const mes = periodosRapidos(hoy).find(p => p.clave === clave)!;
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
    const recibos = await misRecibosSinFirmar(db(), actorId, organizacion.id, "PAGO");
    const [adelantos, saldo, pedidos] = consulta ? await Promise.all([misAdelantos(db(), actorId, organizacion.id), miSaldo(db(), actorId, organizacion.id), misSolicitudesAdelanto(db(), actorId, organizacion.id)]) : [null, null, null];
    return <section className="panel comisiones">
      <p className="eyebrow">MIS COMISIONES</p>
      <h1>{consulta ? `Hola, ${consulta.r.profesional.nombre.split(" ")[0]}` : "Mis comisiones"}</h1>
      {!consulta ? <p className="alerta aviso">Tu usuario todavía no está vinculado a tu ficha del staff. Pedíselo a la administración del local.</p> : <>
        {recibos.length > 0 && <>
          <h2 className="subtitulo" id="recibos">Recibos para firmar</h2>
          <ListaRecibos recibos={recibos} propios mostrarSede />
        </>}
        {!!saldo?.porSede.length && <TarjetaSaldo saldo={saldo} />}
        {!!adelantos?.porConfirmar && <p className="alerta aviso" role="status">{adelantos.porConfirmar === 1 ? "Tenés un adelanto para confirmar" : `Tenés ${adelantos.porConfirmar} adelantos para confirmar`}: acá abajo, en «Mis adelantos».</p>}

        <h2 className="subtitulo" id="adelantos">Mis adelantos</h2>
        {!!pedidos?.sedesLibres.length && <details className="desplegable">
          <summary>Pedir un adelanto</summary>
          <Formulario accion={accionPedirAdelanto} boton="Pedir adelanto">
            {pedidos.sedesLibres.length === 1 ? <input type="hidden" name="sedeId" value={pedidos.sedesLibres[0]!.id} />
              : <label>Sede<select name="sedeId">{pedidos.sedesLibres.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select></label>}
            <CamposPedido />
            <p className="ayuda">Lo aprueba el dueño de la sede y te lo paga la administración. Se descuenta de tu próxima liquidación.</p>
          </Formulario>
        </details>}
        {!!pedidos && pedidos.abiertas.length + pedidos.cerradas.length > 0 && <div className="tabla">{[...pedidos.abiertas, ...pedidos.cerradas].map(s => <FilaPedido key={s.id} s={s} propio mostrarSede>
          {(s.estado === "PENDIENTE" || s.estado === "APROBADA") && <Formulario accion={accionCancelarAdelanto} boton="Cancelar el pedido" secundario className="en-linea" confirmar="¿Cancelar este pedido de adelanto?">
            <input type="hidden" name="solicitudId" value={s.id} />
          </Formulario>}
        </FilaPedido>)}</div>}
        {!adelantos?.lista.length ? !pedidos?.abiertas.length && <p className="intro">No tenés adelantos por descontar.</p> : <>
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

        <h2 className="subtitulo" id="servicios">Mis servicios</h2>
        <SelectorPeriodo ruta="/comisiones" hoy={hoy} desde={consulta.r.desde} hasta={consulta.r.hasta} />
        {consulta.error && <p className="alerta error" role="alert">{consulta.error}. Se muestra el mes en curso.</p>}
        <VistaComisiones c={consulta.r} />
        <h2 className="subtitulo">Mis liquidaciones</h2>
        <ListaLiquidaciones liquidaciones={await listarLiquidaciones(db(), actorId, organizacion.id)} mostrar="sede" />
      </>}
    </section>;
  }

  if (!sede) return <section className="panel"><h1>Liquidación de sueldos</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const hoy = aLocal(new Date(), sede.timezone).fecha;
  // Desde cuándo y cada cuánto se liquida en la sede (doc 62).
  const config = await configuracionLiquidacion(db(), actorId, organizacion.id, sede.id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  const mensual = config?.frecuencia === "MENSUAL";
  const consulta = await conPeriodo(q, hoy, (desde, hasta) => resumenComisionesSede(db(), actorId, organizacion.id, { sedeId: sede.id, desde, hasta }), mensual ? "mes" : "semana").catch(e => {
    if (e instanceof AccesoDenegado) notFound();
    throw e;
  });
  const r = consulta.r;
  const periodo = new URLSearchParams({ desde: r.desde, hasta: r.hasta }).toString();
  const [recibos, avisos, cambios] = await Promise.all([
    recibosDeSede(db(), actorId, organizacion.id, { sedeId: sede.id, sinFirmar: true }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }),
    avisosAdelantos(db(), actorId, organizacion.id),
    cambiosProfesionalSede(db(), actorId, organizacion.id, { sedeId: sede.id, desde: r.desde, hasta: r.hasta }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }),
  ]);

  return <section className="panel comisiones">
    <p className="eyebrow">LIQUIDACIÓN DE SUELDOS · {sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera"><h1>Liquidación de sueldos</h1>
      <span className="en-linea">
        {recibos && <Link className="boton secundario" href="/comisiones/recibos">Recibos{recibos.sinFirmar ? ` (${recibos.sinFirmar} sin firmar)` : ""}</Link>}
        {avisos && <Link className="boton secundario" href="/comisiones/adelantos">Adelantos{avisos.porAprobar + avisos.porPagar > 0 ? ` (${avisos.porAprobar + avisos.porPagar})` : ""}</Link>}
      </span></div>
    <SelectorPeriodo ruta="/comisiones" hoy={hoy} desde={r.desde} hasta={r.hasta} />
    {consulta.error && <p className="alerta error" role="alert">{consulta.error}. Se muestra {mensual ? "el mes" : "la semana"} en curso.</p>}

    <div className="resumen indicadores">
      <article className="fila"><p>Comisiones a pagar</p><strong>{formatoPesos(r.total.aCobrar)}</strong><small>Servicios cobrados del {fechaCorta(r.desde)} al {fechaCorta(r.hasta)}</small></article>
      <article className="fila"><p>Pendiente de cobro</p><strong>{formatoPesos(r.total.pendiente)}</strong><small>Se suma cuando la clienta termine de pagar</small></article>
      <article className="fila"><p>Bonificados</p><strong>{r.total.bonificados}</strong><small>Sin cargo para la clienta: pagan comisión igual</small></article>
    </div>

    <div className="fila-cabecera"><h2 className="subtitulo">Por persona del staff</h2>
      {r.profesionales.length > 0 && <a className="boton secundario" href={`/comisiones/csv?${periodo}`} download>Descargar CSV</a>}</div>
    {r.profesionales.length ? <div className="reporte-tabla"><table>
      <thead><tr>
        <th scope="col">Staff</th><th scope="col" className="num">Servicios</th><th scope="col" className="num">Comisiones</th>
        <th scope="col" className="num">Pendiente</th><th scope="col" className="num">Bonificados</th><th scope="col" aria-label="Liquidar"></th>
      </tr></thead>
      <tbody>{r.profesionales.map(p => <tr key={p.id}>
        <th scope="row">
          <Link href={`/comisiones/${p.id}?${periodo}`}>{p.nombre}</Link>
          {!p.reglas && !p.conModalidad && <> <Link className="tag sin-comision" href={`/profesionales/${p.id}/servicios`}>Sin reglas</Link></>}
          {p.reglas > 0 && !p.conUsuario && <> <span className="tag" title="No tiene usuario para ver sus comisiones">Sin acceso</span></>}
        </th>
        <td className="num">{p.resumen.realizados}</td>
        <td className="num"><strong>{formatoPesos(p.resumen.aCobrar.comision)}</strong></td>
        <td className="num">{formatoPesos(p.resumen.pendientes.comision)}</td>
        <td className="num">{p.resumen.bonificados}</td>
        <td>{(p.reglas > 0 || p.conModalidad) && <Link className="boton secundario" href={`/comisiones/${p.id}/liquidar`}>Liquidar</Link>}</td>
      </tr>)}</tbody>
    </table></div> : <p className="intro">Nadie hizo servicios en el período y nadie del staff de la sede tiene reglas de comisión. Configuralas desde la ficha de cada persona del staff.</p>}

    <p className="ayuda pie-tabla">Acá se ven solo las comisiones. Las horas, los sueldos y el mínimo garantizado se suman al abrir «Liquidar».</p>

    {cambios && <CambiosProfesional c={cambios} />}

    <h2 className="subtitulo">Liquidaciones de la sede</h2>
    <ListaLiquidaciones liquidaciones={(await listarLiquidaciones(db(), actorId, organizacion.id, { sedeId: sede.id }).catch(e => { if (e instanceof AccesoDenegado) return []; throw e; })).slice(0, 20)} mostrar="profesional" />
    <p className="ayuda pie-tabla">«Liquidar» carga lo que se le debe a alguien del staff por un período (fechas libres, sin pisarse con otra liquidación). El dueño de la sede la aprueba o la rechaza; una aprobada la paga el dueño o la administración, y queda como gasto «Comisiones» de la sede.</p>
    <p className="ayuda pie-tabla">Qué servicios van a comisión y con qué porcentaje se configura en la ficha de cada persona del staff (Staff › nombre › Comisiones). La base es el precio en efectivo del servicio al momento de la venta; los bonificados pagan comisión igual.</p>

    {config && <>
      <h2 className="subtitulo" id="configuracion">Cuándo se liquida en {sede.nombre}</h2>
      <p className="intro">{NOMBRE_FRECUENCIA[config.frecuencia]}. {config.arranque ? `Se liquida por sistema desde el ${fechaCorta(config.arranque)}.` : "Sin fecha de arranque: se puede liquidar cualquier período."}</p>
      {config.puedeCambiar ? <details className="desplegable">
        <summary>Cambiar</summary>
        <Formulario accion={accionGuardarConfiguracionLiquidacion} boton="Guardar">
          <input type="hidden" name="sedeId" value={sede.id} />
          <label>Cada cuánto<select name="frecuencia" defaultValue={config.frecuencia}>{FRECUENCIAS.map(f => <option key={f} value={f}>{NOMBRE_FRECUENCIA[f]}</option>)}</select></label>
          <label>Se liquida por sistema desde<input type="date" name="arranque" defaultValue={config.arranque ?? ""} /></label>
          <p className="ayuda">Cada cuánto es el período que propone «Liquidar»; las fechas se pueden cambiar. No se puede liquidar nada anterior al arranque: sirve para no volver a pagar lo que ya se pagó a mano y se cargó como gasto.</p>
        </Formulario>
      </details> : <p className="ayuda">Lo define el dueño de la sede.</p>}
    </>}
  </section>;
}

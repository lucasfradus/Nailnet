import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { periodosRapidos } from "@nailnet/domain/comisiones";
import { DatosInvalidos } from "@nailnet/database/access";
import { comisionesProfesional } from "@nailnet/database/comisiones";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { listarLiquidaciones } from "@nailnet/database/liquidaciones";
import { adelantosDeSede } from "@nailnet/database/adelantos";
import { bandejaAdelantos } from "@nailnet/database/solicitudes-adelanto";
import { modalidadesDeSede } from "@nailnet/database/sueldos";
import { NOMBRE_MODALIDAD, TIPOS_MODALIDAD, type Modalidad } from "@nailnet/domain/sueldos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { Formulario } from "@/components/formulario";
import { accionAnularAdelanto, accionGuardarModalidad, accionPedirAdelanto } from "../acciones";
import { CamposPedido, FilaPedido } from "../adelantos-vista";
import { FilaAdelanto, ListaLiquidaciones, SelectorPeriodo, VistaComisiones, fechaCorta } from "../vista";

/** «Sueldo mensual · $ 900.000», «Por hora · $ 5.000 la hora», «Comisión». */
const textoModalidad = (m: Modalidad | null) => !m ? "Comisión (no tiene otra modalidad cargada)"
  : m.tipo === "HORA" ? `${NOMBRE_MODALIDAD.HORA} · ${formatoPesos(m.tarifaHora!)} la hora`
  : m.sueldoMensual ? `${NOMBRE_MODALIDAD[m.tipo]} · ${formatoPesos(m.sueldoMensual)} por mes` : NOMBRE_MODALIDAD[m.tipo];

export const metadata: Metadata = { title: "Comisiones del staff · Sicurella" };

/** L01 (doc 33). La administración ve lo mismo que la profesional, con el vínculo a cada venta. */
export default async function ComisionesProfesional({ params, searchParams }: { params: Promise<{ profesionalId: string }>; searchParams: Promise<{ desde?: string; hasta?: string }> }) {
  const [{ profesionalId }, q] = await Promise.all([params, searchParams]);
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verComisiones && !puede.misComisiones) notFound();
  const hoy = aLocal(new Date(), sede?.timezone ?? "America/Argentina/Buenos_Aires").fecha;
  const mes = periodosRapidos(hoy).find(p => p.clave === "mes")!;
  const pedir = (desde: string, hasta: string) => comisionesProfesional(db(), sesion.usuario.id, organizacion.id, { profesionalId, desde, hasta });
  let error: string | null = null;
  const c = await pedir(q.desde || mes.desde, q.hasta || mes.hasta).catch(async (e: unknown) => {
    if (e instanceof AccesoDenegado) notFound();
    if (e instanceof DatosInvalidos) { error = e.message; return pedir(mes.desde, mes.hasta); }
    throw e;
  });
  // Las de la sede elegida arriba, si el actor la administra (la profesional ve las suyas en Mis comisiones).
  // Adelantos en la sede elegida (doc 42): los registra quien carga liquidaciones.
  const adelantos = !c.propia && sede ? await adelantosDeSede(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, profesionalId: c.profesional.id }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }) : null;
  // Su pedido sin pagar en la sede, si tiene (doc 55): hay a lo sumo uno, y hasta que se cierre no se carga otro.
  const bandeja = adelantos && sede ? await bandejaAdelantos(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id }) : null;
  const pedido = bandeja && [...bandeja.porAprobar, ...bandeja.porPagar].find(s => s.profesional.id === c.profesional.id);
  // Modalidad de pago en la sede (doc 42, etapa 5): la ve quien carga liquidaciones; la cambia el dueño.
  const modalidad = !c.propia && sede ? await modalidadesDeSede(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, profesionalId: c.profesional.id }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }) : null;
  const porDescontar = adelantos?.filter(a => a.estado === "CONFIRMADO").reduce((s, a) => s + a.saldo, 0n) ?? 0n;
  const liquidaciones = !c.propia && sede ? await listarLiquidaciones(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, profesionalId: c.profesional.id }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }) : null;

  return <section className="panel comisiones">
    <p className="eyebrow"><Link href={`/comisiones?${new URLSearchParams({ desde: c.desde, hasta: c.hasta })}`}>COMISIONES</Link></p>
    <div className="fila-cabecera">
      <h1>{c.profesional.nombre}</h1>
      {!c.propia && <span className="en-linea">
        {liquidaciones && <Link className="boton" href={`/comisiones/${c.profesional.id}/liquidar`}>Liquidar</Link>}
        <Link className="boton secundario" href={`/profesionales/${c.profesional.id}#comisiones`}>Configurar comisiones</Link>
      </span>}
    </div>
    <SelectorPeriodo ruta={`/comisiones/${c.profesional.id}`} hoy={hoy} desde={c.desde} hasta={c.hasta} />
    {error && <p className="alerta error" role="alert">{error}. Se muestra el mes en curso.</p>}
    <VistaComisiones c={c} adelantos={porDescontar} />
    {liquidaciones && sede && <>
      <h2 className="subtitulo">Liquidaciones en {sede.nombre}</h2>
      <ListaLiquidaciones liquidaciones={liquidaciones} mostrar="nada" />
    </>}
    {modalidad && sede && <>
      <h2 className="subtitulo" id="modalidad">Modalidad de pago en {sede.nombre}</h2>
      <p className="intro">Hoy: <strong>{textoModalidad(modalidad.vigente)}</strong>.{modalidad.proximas.map(m => ` Desde el ${fechaCorta(m.desde)}: ${textoModalidad(m)}.`).join("")}</p>
      {modalidad.historia.length > 1 && <ul className="ayuda">{modalidad.historia.map(m => <li key={m.id}>Desde el {fechaCorta(m.desde)}: {textoModalidad(m)}</li>)}</ul>}
      {modalidad.puedeCambiar && <details className="desplegable">
        <summary>Cambiar la modalidad</summary>
        <Formulario accion={accionGuardarModalidad} boton="Guardar modalidad">
          <input type="hidden" name="sedeId" value={sede.id} />
          <input type="hidden" name="profesionalId" value={c.profesional.id} />
          <label>Modalidad<select name="tipo" defaultValue={modalidad.vigente?.tipo ?? "COMISION"}>{TIPOS_MODALIDAD.map(t => <option key={t} value={t}>{NOMBRE_MODALIDAD[t]}</option>)}</select></label>
          <label>Sueldo mensual (sueldo, o sueldo + comisión)<input name="sueldoMensual" inputMode="decimal" placeholder="Ej.: 900000" /></label>
          <label>Por hora (por hora)<input name="tarifaHora" inputMode="decimal" placeholder="Ej.: 5000" /></label>
          <label>Desde<input type="date" name="desde" required defaultValue={modalidad.desdeMinimo && modalidad.desdeMinimo > modalidad.hoy ? modalidad.desdeMinimo : modalidad.hoy} min={modalidad.desdeMinimo ?? undefined} /></label>
          <p className="ayuda">Rige desde esa fecha hasta que cargues otra. Con sueldo, cada liquidación paga la parte de los días del período (un mes completo, el sueldo entero). Por hora, se pagan las horas en el local según la entrada y la salida que marca recepción. A sueldo o por hora, sus servicios no suman comisión (salvo «sueldo + comisión»). No puede empezar en un período ya liquidado.</p>
        </Formulario>
      </details>}
      {!modalidad.puedeCambiar && <p className="ayuda">La modalidad y el importe los define el dueño de la sede.</p>}
    </>}
    {adelantos && sede && <>
      <h2 className="subtitulo" id="adelantos">Adelantos en {sede.nombre}</h2>
      {pedido ? <div className="tabla"><FilaPedido s={pedido}><p><Link href={`/comisiones/adelantos#${pedido.estado === "PENDIENTE" ? "por-aprobar" : "por-pagar"}`}>Ver el pedido en Adelantos</Link></p></FilaPedido></div>
      : <details className="desplegable">
        <summary>Pedir un adelanto por esta persona</summary>
        <Formulario accion={accionPedirAdelanto} boton="Pedir adelanto">
          <input type="hidden" name="sedeId" value={sede.id} />
          <input type="hidden" name="profesionalId" value={c.profesional.id} />
          <CamposPedido />
          <p className="ayuda">{c.profesional.nombre.split(" ")[0]} también lo puede pedir desde su usuario, si tiene. Lo aprueba el dueño de la sede y después se paga desde Adelantos.</p>
        </Formulario>
      </details>}
      {!adelantos.length && <p className="intro">No tiene adelantos por descontar.</p>}
      <div className="tabla">{adelantos.map(a => <FilaAdelanto key={a.id} a={a}>
        {a.puedeAnular && <details className="desplegable">
          <summary>Anular</summary>
          <Formulario accion={accionAnularAdelanto} boton="Anular adelanto" secundario confirmar="¿Anular el adelanto? También se anula su gasto; si salió de la caja, el efectivo vuelve a la caja abierta.">
            <input type="hidden" name="adelantoId" value={a.id} />
            <input type="hidden" name="profesionalId" value={c.profesional.id} />
            <label>Motivo<input name="motivo" required minLength={5} maxLength={500} placeholder="Ej.: se cargó dos veces" /></label>
          </Formulario>
        </details>}
      </FilaAdelanto>)}</div>
      <p className="ayuda pie-tabla">Un adelanto ya descontado en una liquidación no se anula: si hay un error, el dueño rechaza esa liquidación (si no está pagada) y se vuelve a cargar.</p>
    </>}
  </section>;
}

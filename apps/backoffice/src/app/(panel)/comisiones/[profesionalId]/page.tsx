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
import { MEDIOS_PAGO_GASTO } from "@nailnet/domain/gastos";
import { Formulario } from "@/components/formulario";
import { MEDIOS } from "../../gastos/comun";
import { accionAnularAdelanto, accionRegistrarAdelanto } from "../acciones";
import { FilaAdelanto, ListaLiquidaciones, SelectorPeriodo, VistaComisiones } from "../vista";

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
    {adelantos && sede && <>
      <h2 className="subtitulo" id="adelantos">Adelantos en {sede.nombre}</h2>
      <details className="desplegable">
        <summary>Registrar un adelanto</summary>
        <Formulario accion={accionRegistrarAdelanto} boton="Registrar adelanto">
          <input type="hidden" name="sedeId" value={sede.id} />
          <input type="hidden" name="profesionalId" value={c.profesional.id} />
          <label>Monto<input name="monto" inputMode="decimal" required placeholder="Ej.: 20000" /></label>
          <label>Medio<select name="medioPago" defaultValue="EFECTIVO">{MEDIOS_PAGO_GASTO.map(m => <option key={m} value={m}>{MEDIOS[m]}</option>)}</select></label>
          <label className="check"><input type="checkbox" name="desdeCaja" value="si" defaultChecked />En efectivo, sale de la caja abierta de la sede</label>
          <label>Motivo (opcional)<input name="motivo" maxLength={200} placeholder="Ej.: a cuenta de la quincena" /></label>
          <p className="ayuda">Se entrega hoy y queda como gasto «Comisiones» de la sede. {c.profesional.nombre.split(" ")[0]} tiene que confirmar desde su usuario que lo recibió: recién ahí se descuenta de su próxima liquidación.</p>
        </Formulario>
      </details>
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

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { TIPOS_CUENTA_NUEVA, TIPO_CUENTA_ETIQUETA } from "@nailnet/domain/cuentas";
import { TIPO_MEDIO_ETIQUETA } from "@nailnet/domain/medios-pago";
import { formatoPesos } from "@nailnet/domain/ventas";
import { condicionesMedios, resumenCuentas } from "@nailnet/database/cuentas";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionAporte, accionCondicionMedio, accionCrearCuenta } from "./acciones";
import { FormularioPase, PATRON_MONTO, PATRON_PORCENTAJE, PestanasCaja, diasTexto, fecha, porcentaje } from "./comun";

export const metadata: Metadata = { title: "Cajas · Sicurella" };

/** Todas las cajas de la sede (doc 66): saldos, pases, aportes y a qué caja entra cada medio de pago. Solo el dueño. */
export default async function Cajas() {
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verCajas) notFound();
  if (!sede) return <section className="panel"><h1>Cajas</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const datos = await Promise.all([
    resumenCuentas(db(), sesion.usuario.id, organizacion.id, sede.id), condicionesMedios(db(), sesion.usuario.id, organizacion.id, sede.id),
  ]).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!datos) notFound();
  const [r, m] = datos;
  const activas = r.cuentas.filter(c => c.activa), inactivas = r.cuentas.filter(c => !c.activa);
  const aportes = activas.filter(c => c.tipo === "APORTES"), digitales = activas.filter(c => c.tipo === "DIGITAL");
  const medios = m.medios.filter(x => x.habilitado || x.vigente);

  return <section className="panel">
    <p className="eyebrow">CAJAS · {sede.nombre.toUpperCase()}</p>
    <h1>Todas las cajas</h1>
    <PestanasCaja actual="todas" />

    <div className="resumen gastos-totales">
      <article className="fila"><p>Disponible en la sede</p><strong>{formatoPesos(r.disponible)}</strong><small>La suma de todas las cajas, hoy</small></article>
      <article className="fila"><p>A acreditar</p><strong>{formatoPesos(r.aAcreditar)}</strong><small>Cobrado, con la comisión ya descontada, que todavía no entró</small></article>
    </div>

    <div className="tabla">
      {activas.map(c => <Link key={c.id} href={c.tipo === "RECEPCION" ? "/caja" : `/cajas/${c.id}`} className="fila fila-enlace">
        <div className="fila-enlace-texto">
          <h2>{c.nombre}</h2>
          <p>{TIPO_CUENTA_ETIQUETA[c.tipo]}{c.tipo === "RECEPCION" ? r.recepcionAbierta ? " · abierta" : " · cerrada, lo contado en el último cierre" : ""}
            {c.aAcreditar !== 0n ? ` · a acreditar ${formatoPesos(c.aAcreditar)}${c.proxima ? `, desde el ${fecha(c.proxima)}` : ""}` : ""}</p>
        </div>
        <strong className={c.disponible < 0n ? "importe-negativo" : undefined}>{formatoPesos(c.disponible)}</strong>
        <span className="boton secundario">Ver</span>
      </Link>)}
    </div>

    {r.puedeOperar && <>
      <details className="desplegable">
        <summary>Pasar plata de una caja a otra</summary>
        <FormularioPase sedeId={sede.id} origenes={activas} destinos={activas} ejemplo="Retiro para pagar proveedores" />
        <p className="ayuda">El total de la sede no cambia. Para mover efectivo de recepción, su caja tiene que estar abierta.</p>
      </details>
      {aportes.length > 0 && <details className="desplegable">
        <summary>Registrar un aporte de un socio</summary>
        <Formulario accion={accionAporte} boton="Registrar aporte">
          <div className="grilla">
            {aportes.length === 1 ? <input type="hidden" name="cuentaId" value={aportes[0]!.id} />
              : <label>Caja<select name="cuentaId">{aportes.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}</select></label>}
            <label>Quién aportó<input name="aportante" required minLength={2} maxLength={80} /></label>
            <label>Monto ($)<input name="monto" required inputMode="decimal" pattern={PATRON_MONTO} /></label>
          </div>
          <label>Detalle (opcional)<input name="motivo" maxLength={300} /></label>
          <p className="ayuda">Un aporte no es una venta ni un ingreso del local: suma a la caja de aportes y desde ahí se gasta o se pasa a otra.</p>
        </Formulario>
      </details>}

      <h2 className="subtitulo">A qué caja entra cada medio de pago</h2>
      <p className="ayuda">El efectivo entra siempre a la caja de recepción. Para los demás, elegí la caja, lo que cobra el proveedor y en cuántos días acredita. Un cambio vale desde la fecha que indiques: lo ya cobrado no se modifica. El descuento o recargo a la clienta se edita en <Link href={`/sedes/${sede.id}`}>Medios de pago de la sede</Link>.</p>
      <div className="tabla">
        {medios.map(x => <article key={x.id} className="fila">
          <div className="fila-cabecera"><h2>{x.nombre}</h2><span className={x.vigente?.cuenta ? "tag estado-completada" : "tag"}>{x.vigente?.cuenta ?? "Sin caja"}</span></div>
          <p>{TIPO_MEDIO_ETIQUETA[x.tipo]}{x.vigente?.cuenta ? ` · comisión ${porcentaje(x.vigente.comisionPct)} % · acredita ${diasTexto(x.vigente.acreditacionDias)}` : " · lo que se cobra no suma en ninguna caja"}</p>
          {x.proximas.map((p, i) => <p key={i} className="ayuda">Desde el {fecha(p.desde)}: {p.cuenta ? `${p.cuenta}, comisión ${porcentaje(p.comisionPct)} %, acredita ${diasTexto(p.acreditacionDias)}` : "sin caja"}</p>)}
          <details><summary>{x.vigente ? "Cambiar" : "Configurar"}</summary>
            {digitales.length ? <Formulario accion={accionCondicionMedio} boton="Guardar">
              <input type="hidden" name="medioPagoId" value={x.id} />
              <div className="grilla">
                <label>Entra a<select name="cuentaId" defaultValue={x.vigente?.cuentaId ?? digitales[0]!.id}>{digitales.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}<option value="">Ninguna caja</option></select></label>
                <label>Comisión del proveedor (%)<input name="comision" inputMode="decimal" pattern={PATRON_PORCENTAJE} placeholder="0" defaultValue={x.vigente ? porcentaje(x.vigente.comisionPct) : ""} /></label>
                <label>Se acredita en (días)<input name="dias" type="number" min={0} max={60} placeholder="0" defaultValue={x.vigente?.acreditacionDias ?? ""} /></label>
                <label>Vale desde<input name="desde" type="date" required min={m.hoy} defaultValue={m.hoy} /></label>
              </div>
            </Formulario> : <p className="ayuda">Primero creá la caja del posnet o de la cuenta, más abajo.</p>}
          </details>
        </article>)}
      </div>

      <details className="desplegable" open={!digitales.length}>
        <summary>+ Agregar una caja</summary>
        <Formulario accion={accionCrearCuenta} boton="Agregar caja">
          <input type="hidden" name="sedeId" value={sede.id} />
          <div className="grilla">
            <label>Nombre<input name="nombre" required maxLength={40} placeholder="Posnet Mercado Pago" /></label>
            <label>Tipo<select name="tipo" defaultValue="DIGITAL">{TIPOS_CUENTA_NUEVA.map(t => <option key={t} value={t}>{TIPO_CUENTA_ETIQUETA[t]}</option>)}</select></label>
          </div>
          <p className="ayuda">Una por cada posnet o cuenta donde entra plata. Después cargale el saldo que ya tiene, con un ajuste desde la caja.</p>
        </Formulario>
      </details>
    </>}

    {inactivas.length > 0 && <><h2 className="subtitulo">Inactivas</h2><div className="tabla">{inactivas.map(c => <Link key={c.id} href={`/cajas/${c.id}`} className="fila fila-enlace inactiva"><div className="fila-enlace-texto"><h2>{c.nombre}</h2><p>{TIPO_CUENTA_ETIQUETA[c.tipo]}</p></div><span className="boton secundario">Ver</span></Link>)}</div></>}
  </section>;
}

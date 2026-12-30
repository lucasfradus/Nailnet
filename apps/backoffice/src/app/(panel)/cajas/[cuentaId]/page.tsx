import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { CASHBACK_SOBRE, CASHBACK_SOBRE_ETIQUETA, MOVIMIENTO_CUENTA_ETIQUETA, TIPO_CUENTA_ETIQUETA } from "@nailnet/domain/cuentas";
import { formatoPesos } from "@nailnet/domain/ventas";
import { obtenerCuenta } from "@nailnet/database/cuentas";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { instante } from "../../ventas/comun";
import { accionAjuste, accionAnularMovimiento, accionAnularPase, accionCondicionCuenta, accionEstadoCuenta, accionRenombrarCuenta } from "../acciones";
import { PATRON_PORCENTAJE, fecha, porcentaje } from "../comun";

export const metadata: Metadata = { title: "Caja · Sicurella" };

/** Una caja que no es la de recepción (doc 66): saldo, movimientos, ajuste y configuración. Solo el dueño. */
export default async function DetalleCuenta({ params }: { params: Promise<{ cuentaId: string }> }) {
  const { cuentaId } = await params;
  const { sesion, organizacion, sedes, puede } = await requerirOrganizacion();
  if (!puede.verCajas) notFound();
  const c = await obtenerCuenta(db(), sesion.usuario.id, organizacion.id, cuentaId).catch(e => { if (e instanceof AccesoDenegado) notFound(); throw e; });
  const sede = sedes.find(s => s.id === c.sedeId), tz = sede?.timezone ?? "America/Argentina/Buenos_Aires";
  const futuras = c.condiciones.filter(x => x.desde > c.hoy);

  return <section className="panel">
    <p className="eyebrow"><Link href="/cajas">CAJAS</Link>{sede ? ` · ${sede.nombre.toUpperCase()}` : ""}</p>
    <div className="fila-cabecera"><h1>{c.nombre}</h1><span className="tag">{TIPO_CUENTA_ETIQUETA[c.tipo]}{c.activa ? "" : " · inactiva"}</span></div>
    <div className="resumen gastos-totales">
      <article className="fila"><p>Disponible</p><strong className={c.disponible < 0n ? "importe-negativo" : undefined}>{formatoPesos(c.disponible)}</strong></article>
      {c.tipo === "DIGITAL" && <article className="fila"><p>A acreditar</p><strong>{formatoPesos(c.aAcreditar)}</strong>{c.proxima && <small>La próxima, el {fecha(c.proxima)}</small>}</article>}
    </div>
    {c.disponible < 0n && <p className="alerta aviso">El saldo quedó en negativo: se anuló algo que ya se había gastado. Compará con la cuenta real y, si hace falta, cargá un ajuste.</p>}

    <h2 className="subtitulo">Movimientos</h2>
    <div className="tabla">
      {c.movimientos.map(m => <article key={m.id} className={m.revertido ? "fila inactiva" : "fila"}>
        <div className="fila-cabecera">
          <span>{MOVIMIENTO_CUENTA_ETIQUETA[m.tipo]}{m.porcentaje !== null ? ` (${porcentaje(m.porcentaje)} %)` : ""}{m.detalle ? ` · ${m.detalle}` : ""}{m.aportante ? ` · ${m.aportante}` : ""}{m.motivo ? ` · ${m.motivo}` : ""}
            {m.ventaId && <> · <Link href={`/ventas/${m.ventaId}`}>ver venta</Link></>}</span>
          <span className={m.monto < 0n ? "tag importe-negativo" : "tag"}>{formatoPesos(m.monto)}</span>
        </div>
        <p className="ayuda">{m.por} · {instante(m.registradoEn, tz)}{m.disponibleDesde > c.hoy ? ` · se acredita el ${fecha(m.disponibleDesde)}` : ""}{m.revertido ? " · anulado" : ""}</p>
        {c.puedeOperar && (m.revertible || m.paseId) && <details><summary>Anular</summary>
          <Formulario accion={m.paseId ? accionAnularPase : accionAnularMovimiento} boton={m.paseId ? "Anular pase" : "Anular"} className="en-linea" secundario confirmar={m.paseId ? "¿Anular el pase? La plata vuelve a la caja de donde salió." : "¿Anular este movimiento? Se registra el movimiento inverso."}>
            <input type="hidden" name={m.paseId ? "paseId" : "movimientoId"} value={m.paseId ?? m.id} />
            <input name="motivo" required minLength={5} maxLength={300} placeholder="Motivo" aria-label="Motivo de la anulación" />
          </Formulario>
        </details>}
      </article>)}
      {!c.movimientos.length && <p>Sin movimientos todavía.</p>}
    </div>
    {c.recortado && <p className="ayuda">Se muestran los últimos {c.movimientos.length}. El saldo cuenta todos.</p>}

    {c.puedeOperar && <>
      {c.activa && <details className="desplegable">
        <summary>Ajustar el saldo</summary>
        <Formulario accion={accionAjuste} boton="Registrar ajuste">
          <input type="hidden" name="cuentaId" value={c.id} />
          <div className="grilla">
            <label>Diferencia ($)<input name="monto" required inputMode="text" pattern="[\-+−]?\d{1,10}([.,]\d{1,2})?" placeholder="150000 o -1500" /></label>
            <label>Motivo<input name="motivo" required minLength={5} maxLength={300} placeholder="Saldo al empezar a usarla" /></label>
          </div>
          <p className="ayuda">Para cargar lo que la caja ya tenía o corregir una diferencia con la cuenta real. Con «-» adelante, resta.</p>
        </Formulario>
      </details>}
      {c.tipo === "DIGITAL" && c.activa && <details className="desplegable">
        <summary>Cashback: {c.condicion && c.condicion.cashbackPct > 0n ? `${porcentaje(c.condicion.cashbackPct)} % sobre ${CASHBACK_SOBRE_ETIQUETA[c.condicion.cashbackSobre]}` : "no tiene"}</summary>
        {futuras.map(x => <p key={x.id} className="ayuda">Desde el {fecha(x.desde)}: {porcentaje(x.cashbackPct)} % sobre {CASHBACK_SOBRE_ETIQUETA[x.cashbackSobre]}</p>)}
        <Formulario accion={accionCondicionCuenta} boton="Guardar cashback">
          <input type="hidden" name="cuentaId" value={c.id} />
          <div className="grilla">
            <label>Porcentaje<input name="cashback" inputMode="decimal" pattern={PATRON_PORCENTAJE} placeholder="0" defaultValue={c.condicion ? porcentaje(c.condicion.cashbackPct) : ""} /></label>
            <label>Sobre<select name="sobre" defaultValue={c.condicion?.cashbackSobre ?? "SALIDAS"}>{CASHBACK_SOBRE.map(s => <option key={s} value={s}>{CASHBACK_SOBRE_ETIQUETA[s]}</option>)}</select></label>
            <label>Vale desde<input name="desde" type="date" required min={c.hoy} defaultValue={c.hoy} /></label>
          </div>
          <p className="ayuda">Lo que sale son los gastos, los pagos y los pases desde esta caja. Cada cashback suma como un movimiento aparte.</p>
        </Formulario>
      </details>}
      <details className="desplegable">
        <summary>Cambiar el nombre o {c.activa ? "desactivarla" : "reactivarla"}</summary>
        <Formulario accion={accionRenombrarCuenta} boton="Guardar nombre" className="en-linea" secundario>
          <input type="hidden" name="cuentaId" value={c.id} />
          <input name="nombre" required maxLength={40} defaultValue={c.nombre} aria-label="Nombre de la caja" />
        </Formulario>
        <Formulario accion={accionEstadoCuenta} boton={c.activa ? "Desactivar" : "Reactivar"} className="en-linea" secundario confirmar={c.activa ? "¿Desactivar la caja? Deja de aparecer para elegir; sus movimientos se conservan." : undefined}>
          <input type="hidden" name="cuentaId" value={c.id} /><input type="hidden" name="activa" value={c.activa ? "false" : "true"} />
        </Formulario>
      </details>
    </>}
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { MAX_MESES_PREVISTO } from "@nailnet/domain/finanzas";
import { formatoPesos } from "@nailnet/domain/ventas";
import { hayCajaAbierta } from "@nailnet/database/caja";
import { cajasParaElegir } from "@nailnet/database/cuentas";
import { listarPrevistos, opcionesFinanzas } from "@nailnet/database/finanzas";
import { CajaSalida } from "@/components/caja-salida";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { PATRON_MONTO } from "../../cajas/comun";
import { accionCrearPrevisto, accionPagarPrevisto, accionQuitarPrevisto } from "../acciones";
import { Dato, Encabezado, SinSedes } from "../comun";
import { contextoFinanzas } from "../consulta";
import { fecha } from "../tablas";

export const metadata: Metadata = { title: "Gastos previstos · Sicurella" };

/** Lo que falta pagar, para proyectar el cashflow (doc 70). Pagarlo registra el gasto real. Solo el dueño. */
export default async function Previstos() {
  const c = await contextoFinanzas();
  if (!c) return <SinSedes />;
  const d = db(), [l, op, cajas, cajaAbierta] = await Promise.all([listarPrevistos(d, c.actor, c.org, c.sede.id), opcionesFinanzas(d, c.actor, c.org, c.sede.id), cajasParaElegir(d, c.actor, c.org, c.sede.id), hayCajaAbierta(d, c.actor, c.org, c.sede.id)]);
  const categorias = op.categorias.filter(x => x.activo);
  return <section className="panel">
    <Encabezado sede={c.sede.nombre} titulo="Gastos previstos" actual="/previstos" />
    <p className="ayuda">Lo que sabés que vas a pagar: alquiler, servicios, impuestos. Sirve para proyectar el <Link href="/finanzas/cashflow">Cashflow</Link>; no es un gasto hasta que lo pagás.</p>
    <div className="resumen indicadores">
      <Dato titulo="Previsto por pagar" valor={l.total} detalle={`${l.previstos.length} ${l.previstos.length === 1 ? "gasto" : "gastos"}`} />
      <Dato titulo="Sueldos aprobados sin pagar" valor={l.totalSueldos} detalle={l.sueldos.length ? <>{l.sueldos.map(s => `${s.nombre} ${formatoPesos(s.monto)}`).join(" · ")}. Se pagan en <Link href="/comisiones">Liquidación de sueldos</Link></> : "Se proyectan solos, no hace falta cargarlos"} />
    </div>
    <details className="desplegable" open={!l.previstos.length}>
      <summary>+ Agregar un gasto previsto</summary>
      {categorias.length ? <Formulario accion={accionCrearPrevisto} boton="Agregar">
        <input type="hidden" name="sedeId" value={c.sede.id} />
        <div className="grilla">
          <label>Fecha en que se paga<input type="date" name="fecha" required min={l.hoy} defaultValue={l.hoy} /></label>
          <label>Monto ($)<input name="monto" required inputMode="decimal" pattern={PATRON_MONTO} /></label>
          <label>Categoría<select name="categoriaId" required>{categorias.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select></label>
          <label>Repetir todos los meses<select name="meses" defaultValue="1">{Array.from({ length: MAX_MESES_PREVISTO }, (_, i) => <option key={i} value={i + 1}>{i ? `${i + 1} meses, contando este` : "No, es una sola vez"}</option>)}</select></label>
        </div>
        <label>Descripción<input name="descripcion" required minLength={3} maxLength={500} placeholder="Alquiler del local" /></label>
      </Formulario> : <p className="ayuda">Primero creá una categoría en <Link href="/gastos/categorias">Gastos → Categorías</Link>.</p>}
    </details>
    <div className="tabla">
      {l.previstos.map(g => <article key={g.id} className="fila">
        <div className="fila-cabecera"><h2>{g.descripcion}</h2><span className="tag">{formatoPesos(g.monto)}</span></div>
        <p>{g.fecha < l.hoy ? <strong className="importe-negativo">Venció el {fecha(g.fecha)}</strong> : `Para el ${fecha(g.fecha)}`} · {g.categoria} · {g.rubro}</p>
        <details><summary>Pagar</summary>
          <Formulario accion={accionPagarPrevisto} boton="Registrar el pago">
            <input type="hidden" name="previstoId" value={g.id} />
            <div className="grilla">
              <label>Monto pagado ($)<input name="monto" required inputMode="decimal" pattern={PATRON_MONTO} defaultValue={`${g.monto / 100n}${g.monto % 100n ? `,${String(g.monto % 100n).padStart(2, "0")}` : ""}`} /></label>
              <CajaSalida cajas={cajas.cuentas} cajaAbierta={cajaAbierta} />
            </div>
            <label>Comprobante (opcional)<input name="comprobante" maxLength={120} /></label>
            <p className="ayuda">Queda registrado en Gastos con la fecha de hoy.</p>
          </Formulario>
        </details>
        <Formulario accion={accionQuitarPrevisto} boton="Quitar" className="en-linea" secundario confirmar="¿Quitar este gasto previsto? Usalo si no va o si ya lo cargaste en Gastos.">
          <input type="hidden" name="previstoId" value={g.id} />
        </Formulario>
      </article>)}
      {!l.previstos.length && <p>No hay gastos previstos.</p>}
    </div>
  </section>;
}

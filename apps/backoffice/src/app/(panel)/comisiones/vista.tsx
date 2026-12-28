import Link from "next/link";
import { periodosRapidos, textoPorcentaje, type EstadoComision } from "@nailnet/domain/comisiones";
import { NOMBRE_MODALIDAD, textoMinutos, type Modalidad } from "@nailnet/domain/sueldos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { ESTADO_RECIBO } from "../recibos/vista";
import type { comisionesProfesional } from "@nailnet/database/comisiones";
import type { EstadoLiquidacion, adelantosConSaldo, listarLiquidaciones } from "@nailnet/database/liquidaciones";

type Comisiones = Awaited<ReturnType<typeof comisionesProfesional>>;

export const fechaCorta = (f: string) => f.split("-").reverse().join("/");
/** «Sueldo mensual · $ 900.000 por mes», «Por hora + comisión · $ 8.000 la hora · tolerancia 1 h», «Comisión». */
export function textoModalidad(m: Modalidad | null): string {
  if (!m) return "Comisión (no tiene otra modalidad cargada)";
  return [NOMBRE_MODALIDAD[m.tipo], m.sueldoMensual ? `${formatoPesos(m.sueldoMensual)} por mes` : null, m.importeSemanal ? `${formatoPesos(m.importeSemanal)} por semana` : null,
    m.tarifaHora ? `${formatoPesos(m.tarifaHora)} la hora` : null, m.toleranciaMinutos ? `tolerancia ${textoMinutos(m.toleranciaMinutos)}` : null, m.hasta ? `hasta el ${fechaCorta(m.hasta)}` : null].filter(Boolean).join(" · ");
}

/** El mínimo garantizado de cada semana (doc 62): las dos cuentas y cuál se pagó. */
export function MinimosSemanales({ lineas }: { lineas: { desde: string; hasta: string; nota: string; monto: bigint }[] }) {
  if (!lineas.length) return null;
  return <>
    <h2 className="subtitulo">Mínimo garantizado por semana</h2>
    <div className="tabla">{lineas.map(l => <article key={`${l.desde}${l.nota}`} className="fila comision-servicio">
      <div><h2>Semana del {fechaCorta(l.desde)} al {fechaCorta(l.hasta)}</h2><p>{l.nota}</p></div>
      <div className="comision-importe"><strong>{formatoPesos(l.monto)}</strong><small>{l.monto > 0n ? "se suma a sus comisiones" : l.monto < 0n ? "ya estaba pagado con el mínimo" : "no suma nada"}</small></div>
    </article>)}</div>
  </>;
}

const DIAS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const diaLargo = (f: string) => {
  const d = new Date(`${f}T00:00:00Z`);
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
};
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

const ESTADO: Record<EstadoComision, { etiqueta: string; clase: string }> = {
  A_COBRAR: { etiqueta: "Cobrado", clase: "estado-completada" },
  PENDIENTE: { etiqueta: "Pendiente de cobro", clase: "estado-pendiente" },
  SIN_COMISION: { etiqueta: "Sin comisión", clase: "sin-comision" },
};

/** Estados de la liquidación (doc 42): la carga la administración; el dueño la aprueba o la rechaza; la paga él o la administración (doc 62). */
export const ESTADO_LIQUIDACION: Record<EstadoLiquidacion, { etiqueta: string; clase: string }> = {
  PENDIENTE: { etiqueta: "Para aprobar", clase: "estado-pendiente" },
  APROBADA: { etiqueta: "A pagar", clase: "estado-pendiente" },
  PAGADA: { etiqueta: "Pagada", clase: "estado-completada" },
  RECHAZADA: { etiqueta: "Rechazada", clase: "sin-comision" },
};

type Liquidacion = Awaited<ReturnType<typeof listarLiquidaciones>>[number];

/** Liquidaciones (etapa 2): período, profesional o sede, estado y total, con el vínculo al detalle. */
export function ListaLiquidaciones({ liquidaciones, mostrar }: { liquidaciones: Liquidacion[]; mostrar: "profesional" | "sede" | "ambos" | "nada" }) {
  if (!liquidaciones.length) return <p className="intro">Todavía no hay liquidaciones.</p>;
  return <div className="tabla">{liquidaciones.map(l => <article key={l.id} className={`fila comision-servicio${l.estado === "RECHAZADA" ? " apagada" : ""}`}>
    <div>
      <h2><Link href={`/comisiones/liquidaciones/${l.id}`}>Del {fechaCorta(l.desde)} al {fechaCorta(l.hasta)}</Link></h2>
      {mostrar !== "nada" && <p>{mostrar === "profesional" ? l.profesional.nombre : mostrar === "sede" ? l.sede : `${l.profesional.nombre} · ${l.sede}`}</p>}
    </div>
    <div className="comision-importe">
      <strong>{formatoPesos(l.total)}</strong>
      <span className={`tag ${ESTADO_LIQUIDACION[l.estado].clase}`}>{ESTADO_LIQUIDACION[l.estado].etiqueta}</span>
      {l.recibo && <Link className={`tag ${ESTADO_RECIBO[l.recibo.estado].clase}`} href={`/recibos/${l.recibo.id}`}>Recibo: {ESTADO_RECIBO[l.recibo.estado].etiqueta.toLowerCase()}</Link>}
    </div>
  </article>)}</div>;
}

type Corregido = { de: string; a: string; motivo: string } | null;
/**
 * Por qué una línea de liquidación cambió de persona (doc 57), para sumar a su detalle. En un ajuste, `reemplazo` es el
 * motivo del descuento; sin él, se anuló la venta.
 */
export const notaCorreccion = (l: { tipo: string; ventaAnulada: boolean; recibido: Corregido; reemplazo: Corregido }) =>
  l.tipo === "AJUSTE" ? l.reemplazo ? ` · se había liquidado antes; se corrigió: lo hizo ${l.reemplazo.a} (${l.reemplazo.motivo})` : " · se había liquidado antes y la venta se anuló"
  : [l.recibido ? ` · corregido: figuraba ${l.recibido.de} (${l.recibido.motivo})` : "",
    l.reemplazo ? ` · se corrigió después: lo hizo ${l.reemplazo.a} (se descuenta en la próxima)` : l.ventaAnulada ? " · venta anulada después (se descuenta en la próxima)" : ""].join("");

type Adelanto = Awaited<ReturnType<typeof adelantosConSaldo>>[number];

/** Cómo está un adelanto (doc 42): esperando que el staff responda, confirmado (con lo que falta descontar) o «no lo recibí». */
export function estadoAdelanto(a: Adelanto, propia = false): { etiqueta: string; clase: string } {
  if (a.estado === "PENDIENTE") return { etiqueta: propia ? "Confirmá que lo recibiste" : "Sin confirmar", clase: "estado-pendiente" };
  if (a.estado === "NO_RECIBIDO") return { etiqueta: "No lo recibió", clase: "estado-anulada" };
  if (a.saldo === 0n) return { etiqueta: "Descontado", clase: "estado-completada" };
  return { etiqueta: a.descontado > 0n ? `Faltan ${formatoPesos(a.saldo)}` : "Por descontar", clase: "estado-pendiente" };
}

/** Un adelanto en una lista: fecha, monto, sede y motivo, su estado y, a la derecha, lo que se le pase (acciones). */
export function FilaAdelanto({ a, propia = false, mostrarSede = false, children }: { a: Adelanto; propia?: boolean; mostrarSede?: boolean; children?: React.ReactNode }) {
  const e = estadoAdelanto(a, propia);
  return <article className={`fila comision-servicio${a.saldo === 0n ? " apagada" : ""}`}>
    <div>
      <h2>Adelanto del {fechaCorta(a.fecha)}</h2>
      <p>{[mostrarSede ? a.sede : null, a.motivo].filter(Boolean).join(" · ") || "Sin motivo"}</p>
      {children}
    </div>
    <div className="comision-importe">
      <strong>{formatoPesos(a.monto)}</strong>
      <span className={`tag ${e.clase}`}>{e.etiqueta}</span>
    </div>
  </article>;
}

/** Atajos de período y fechas a mano. `ruta` es la página a la que vuelven. */
export function SelectorPeriodo({ ruta, hoy, desde, hasta }: { ruta: string; hoy: string; desde: string; hasta: string }) {
  const enlace = (d: string, h: string) => `${ruta}?${new URLSearchParams({ desde: d, hasta: h })}`;
  const rapidos = periodosRapidos(hoy);
  // Si dos atajos dan el mismo rango (el día 1, quincena y mes), se marca solo el primero.
  const elegido = rapidos.find(p => p.desde === desde && p.hasta === hasta)?.clave;
  return <>
    <nav className="pestanas periodo" aria-label="Período">
      {rapidos.map(p => <Link key={p.clave} href={enlace(p.desde, p.hasta)} aria-current={p.clave === elegido ? "page" : undefined}>{p.etiqueta}</Link>)}
    </nav>
    <details className="desplegable" open={!elegido}>
      <summary>Otras fechas</summary>
      <form className="en-linea" action={ruta}>
        <label>Desde<input type="date" name="desde" defaultValue={desde} /></label>
        <label>Hasta<input type="date" name="hasta" defaultValue={hasta} /></label>
        <button className="secundario">Ver</button>
      </form>
    </details>
  </>;
}

/**
 * Lo que ve la profesional (y la administración cuando abre a una profesional): cuánto va a cobrar en el
 * período, lo pendiente, los bonificados y el detalle por día.
 */
export function VistaComisiones({ c, adelantos = 0n }: { c: Comisiones; adelantos?: bigint }) {
  const r = c.resumen;
  const porDia = new Map<string, Comisiones["servicios"]>();
  for (const s of c.servicios) porDia.set(s.fecha, [...porDia.get(s.fecha) ?? [], s]);
  const variasSedes = new Set(c.servicios.map(s => s.sede)).size > 1;

  return <>
    <div className="comision-total">
      <p>{c.propia ? "Tus comisiones del período" : "A cobrar"}</p>
      <strong>{formatoPesos(r.porCobrar.comision)}</strong>
      <small>{r.pagado.servicios && !r.porCobrar.servicios
        ? `Del ${fechaCorta(c.desde)} al ${fechaCorta(c.hasta)} no queda nada por cobrar`
        : `Por ${plural(r.porCobrar.servicios, "servicio cobrado", "servicios cobrados")} del ${fechaCorta(c.desde)} al ${fechaCorta(c.hasta)}${r.pagado.servicios ? " que todavía no se pagaron" : ""}`}</small>
      {r.pagado.servicios > 0 && <small>{c.propia ? "Ya cobraste" : "Ya cobró"} {formatoPesos(r.pagado.comision)} por {plural(r.pagado.servicios, "servicio", "servicios")} en liquidaciones pagadas</small>}
      {adelantos > 0n && <small>{c.propia ? "Generaste" : "Generó"} {formatoPesos(r.porCobrar.comision)} · adelantos por descontar {formatoPesos(adelantos)} · {c.propia ? "vas a cobrar" : "cobraría"} {formatoPesos(r.porCobrar.comision > adelantos ? r.porCobrar.comision - adelantos : 0n)}</small>}
    </div>
    <div className="resumen indicadores comision-datos">
      <article className="fila"><p>Servicios realizados</p><strong>{r.realizados}</strong><small>En el período, sin las ventas anuladas</small></article>
      <article className="fila"><p>Pendiente de cobro</p><strong>{formatoPesos(r.pendientes.comision)}</strong><small>{r.pendientes.servicios ? `${plural(r.pendientes.servicios, "servicio", "servicios")}: la clienta todavía debe parte. Se suma cuando se cobre.` : "Nada pendiente"}</small></article>
      <article className="fila"><p>Bonificados</p><strong>{r.bonificados}</strong><small>Sin cargo para la clienta: la comisión se suma igual</small></article>
      {r.sinComision > 0 && <article className="fila"><p>Sin comisión</p><strong>{r.sinComision}</strong><small>Servicios que no van a comisión</small></article>}
    </div>

    {c.correcciones.length > 0 && <>
      <h2 className="subtitulo" id="correcciones">Servicios corregidos</h2>
      <div className="tabla">{c.correcciones.map(x => <article key={x.id} className="fila comision-servicio">
        <div>
          <h2>{x.ventaId ? <Link href={`/ventas/${x.ventaId}`}>{x.servicio}</Link> : x.servicio}</h2>
          <p>{fechaCorta(x.fecha)} · {x.clienta}{variasSedes ? ` · ${x.sede}` : ""}</p>
          <p className="ayuda">{x.motivo} · corregido el {fechaCorta(x.corregidaEl)}</p>
        </div>
        <div className="comision-importe"><span className={`tag ${x.suma ? "estado-completada" : "estado-anulada"}`}>{x.suma ? `Se sumó: figuraba ${x.de}` : `Pasó a ${x.a}`}</span></div>
      </article>)}</div>
      <p className="ayuda pie-tabla">La administración corrigió quién hizo estos servicios. Lo que ya se había liquidado se descuenta o se suma en la próxima liquidación.</p>
    </>}

    <h2 className="subtitulo">Detalle por día</h2>
    {!c.servicios.length && <p className="intro">No hay servicios en el período.</p>}
    {[...porDia].map(([fecha, servicios]) => {
      const delDia = servicios.reduce((s, x) => s + (x.estado === "A_COBRAR" ? x.comision : 0n), 0n);
      return <section key={fecha} className="comision-dia" aria-label={diaLargo(fecha)}>
        <div className="fila-cabecera comision-dia-titulo"><h3>{diaLargo(fecha)}</h3><span>{formatoPesos(delDia)}</span></div>
        <div className="tabla">{servicios.map(s => <article key={s.id} className={`fila comision-servicio${s.estado === "SIN_COMISION" ? " apagada" : ""}`}>
          <div>
            <h2>{s.ventaId ? <Link href={`/ventas/${s.ventaId}`}>{s.servicio}</Link> : s.servicio}</h2>
            <p>{s.clienta}{variasSedes ? ` · ${s.sede}` : ""}</p>
            {s.bonificado && <p className="ayuda">{s.motivo}{s.trabajoDe ? ` · trabajo original de ${s.trabajoDe}` : ""}</p>}
          </div>
          <div className="comision-importe">
            <strong>{formatoPesos(s.comision)}</strong>
            {s.porcentaje !== null && s.base !== null && <small>{textoPorcentaje(s.porcentaje)} de {formatoPesos(s.base)}</small>}
            {s.bonificado && <span className="tag bonificado">Bonificado</span>}
            <span className={`tag ${ESTADO[s.estado].clase}`}>{ESTADO[s.estado].etiqueta}</span>
            {s.estado === "A_COBRAR" && s.liquidacion && s.liquidacion !== "RECHAZADA" && <span className={`tag ${s.liquidacion === "PAGADA" ? "estado-completada" : "estado-pendiente"}`}>{s.liquidacion === "PAGADA" ? "Pagado en liquidación" : "En liquidación"}</span>}
          </div>
        </article>)}</div>
      </section>;
    })}
    <p className="ayuda pie-tabla">La comisión se calcula sobre el precio en efectivo del servicio, aunque la clienta haya pagado con otro medio o con descuento. Cuenta cuando la venta queda cobrada por completo; si se anula, deja de contar.</p>
  </>;
}

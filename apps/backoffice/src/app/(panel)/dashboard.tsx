import Link from "next/link";
import type { Universo } from "@nailnet/domain/catalogo";
import { diferenciaPuntos, variacion } from "@nailnet/domain/reportes";
import { formatoPesos } from "@nailnet/domain/ventas";
import type { DashboardSede } from "@nailnet/database/dashboard";
import { UNIVERSO, UNIVERSO_SLUG } from "@/lib/etiquetas";
import { MEDIOS_COBRO_ETIQUETA } from "./ventas/comun";

// Dashboard de la sede (doc 48) en Inicio: ahora, hoy, el mes contra el mismo tramo del anterior y lo que
// queda por resolver. Cada bloque lleva a la pantalla donde se trabaja ese dato.

const numero = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits: 1 });
const pct = (n: number | null) => (n === null ? "—" : `${numero(n)} %`);
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const mesDe = (fecha: string) => MESES[Number(fecha.slice(5, 7)) - 1]!;
const diaDe = (fecha: string) => Number(fecha.slice(8, 10));
const hora = (d: Date, tz: string) => d.toLocaleTimeString("es-AR", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fechaCorta = (d: Date, tz: string) => d.toLocaleDateString("es-AR", { timeZone: tz, day: "2-digit", month: "2-digit" });

function Dato({ titulo, valor, detalle, href, tono }: { titulo: string; valor: string; detalle?: React.ReactNode; href?: string; tono?: "alerta" }) {
  const cuerpo = <><p>{titulo}</p><strong>{valor}</strong>{detalle && <small className={tono === "alerta" ? "variacion baja" : undefined}>{detalle}</small>}</>;
  return href ? <Link href={href} className="fila dato-enlace">{cuerpo}</Link> : <article className="fila">{cuerpo}</article>;
}

/**
 * «+14 % · antes $ 10.900» en verde o rojo según si subir es bueno (en ausentismo, subir es malo). Sin base
 * en el mes anterior no hay variación que mostrar: lo dice y no repite el «antes».
 */
function Variacion({ valor, antes, unidad = "%", subirEsBueno = true }: { valor: number | null; antes?: string; unidad?: "%" | "pts"; subirEsBueno?: boolean }) {
  if (valor === null) return <span className="variacion">Sin dato del mes anterior</span>;
  const signo = valor > 0 ? "+" : valor < 0 ? "−" : "";
  const clase = valor === 0 ? "" : (valor > 0) === subirEsBueno ? " sube" : " baja";
  return <><span className={`variacion${clase}`}>{signo}{numero(Math.abs(valor))} {unidad === "%" ? "%" : "pts"}</span>{antes && ` · antes ${antes}`}</>;
}

/** Ventas por día: el mes en curso (línea llena) contra el anterior (punteada), alineados por número de día. */
function Serie({ actual, anterior, mes, mesAnterior }: { actual: bigint[]; anterior: bigint[]; mes: string; mesAnterior: string }) {
  const dias = Math.max(actual.length, anterior.length, 2);
  const max = [...actual, ...anterior].reduce((m, v) => (v > m ? v : m), 0n);
  if (max === 0n) return null;
  const ancho = 600, alto = 90;
  const puntos = (xs: bigint[]) => xs.map((v, i) => `${(i / (dias - 1)) * ancho},${alto - (Number(v) / Number(max)) * (alto - 4) - 2}`).join(" ");
  const total = (xs: bigint[]) => xs.reduce((m, v) => m + v, 0n);
  return <figure className="serie-ventas">
    <svg viewBox={`0 0 ${ancho} ${alto}`} preserveAspectRatio="none" role="img" aria-label={`Ventas por día: ${mes} ${formatoPesos(total(actual))}, ${mesAnterior} ${formatoPesos(total(anterior))} en el mismo tramo`}>
      <polyline points={puntos(anterior)} className="anterior" vectorEffect="non-scaling-stroke" />
      <polyline points={puntos(actual)} className="actual" vectorEffect="non-scaling-stroke" />
    </svg>
    <figcaption><span className="clave actual" />{mes} <span className="clave anterior" />{mesAnterior}, mismos días</figcaption>
  </figure>;
}

export function Dashboard({ d, timezone, enlaceUniverso }: { d: DashboardSede; timezone: string; enlaceUniverso: (u: Universo | null) => string }) {
  const { actual, anterior } = d.mes;
  const mes = mesDe(actual.desde), mesAnterior = mesDe(anterior.desde);
  const cobros = d.dia.cobros?.filter(c => c.neto !== 0n) ?? [];
  const cobradoHoy = cobros.reduce((m, c) => m + c.neto, 0n);
  const medios = cobradoHoy > 0n ? cobros.slice(0, 3).map(c => `${Math.round(Number((c.neto * 100n) / cobradoHoy))} % ${MEDIOS_COBRO_ETIQUETA[c.medio].toLowerCase()}`).join(" · ") : undefined;
  const pendientes = d.pendientes;

  return <>
    {d.universos.length > 1 && <nav className="pestanas" aria-label="Universo">
      <Link href={enlaceUniverso(null)} aria-current={!d.universo ? "page" : undefined}>Toda la sede</Link>
      {d.universos.map(x => <Link key={x} href={enlaceUniverso(x)} aria-current={x === d.universo ? "page" : undefined}>{UNIVERSO[x]}</Link>)}
    </nav>}

    {d.ahora && <>
      <h2 className="subtitulo">Ahora <span className="ayuda">· {hora(new Date(), timezone)}</span></h2>
      <div className="resumen indicadores tablero-inicio">
        <Dato titulo="En el local" valor={numero(d.ahora.enLocal)} detalle={`${d.ahora.atendiendo} atendiendo · ${d.ahora.libres} libres`} href={d.universo ? `/recepcion?universo=${UNIVERSO_SLUG[d.universo]}` : "/recepcion"} />
        <Dato titulo="Esperando" valor={numero(d.ahora.esperando)} detalle={d.ahora.esperaMasLargaMinutos === null ? "Nadie en espera" : `La que más: ${d.ahora.esperaMasLargaMinutos} min`}
          tono={d.ahora.esperaMasLargaMinutos !== null && d.ahora.esperaMasLargaMinutos >= 15 ? "alerta" : undefined} href="/recepcion" />
        <Dato titulo="Por cobrar" valor={numero(d.ahora.porCobrar)} detalle="Turnos atendidos sin venta" href="/recepcion" />
        <Dato titulo="Caja" valor={d.caja.abierta ? "Abierta" : "Cerrada"} detalle={d.caja.efectivo !== null ? `Efectivo esperado ${formatoPesos(d.caja.efectivo)}` : "Abrila para cobrar en efectivo"} href="/caja" />
      </div>
    </>}

    <h2 className="subtitulo">Hoy</h2>
    <div className="resumen indicadores tablero-inicio">
      <Dato titulo="Turnos" valor={numero(d.dia.turnos.total)} detalle={`${d.dia.turnos.atendidos} atendidos · ${d.dia.turnos.porAtender} por atender · ${d.dia.turnos.ausentes} ${d.dia.turnos.ausentes === 1 ? "ausente" : "ausentes"}`} href="/agenda" />
      <Dato titulo="Vendido" valor={formatoPesos(d.dia.vendido)} detalle={d.dia.cobros === null ? `Solo ${UNIVERSO[d.universo!]}` : medios ?? "Sin cobros todavía"} href="/ventas" />
      <Dato titulo="Ocupación" valor={pct(d.dia.ocupacion)} detalle="De la jornada del staff" />
      {d.dia.reservasWebSinVer !== null && <Dato titulo="Reservas web sin ver" valor={numero(d.dia.reservasWebSinVer)} detalle="Turnos nuevos o cancelados desde el portal" href="/reservas-web" />}
    </div>

    <h2 className="subtitulo">{mes[0]!.toUpperCase() + mes.slice(1)} al día {diaDe(actual.hasta)} <span className="ayuda">· contra {mesAnterior} al día {diaDe(anterior.hasta)}</span></h2>
    <div className="resumen indicadores tablero-inicio">
      <Dato titulo={d.universo ? `Vendido en ${UNIVERSO[d.universo]}` : "Ventas netas"} valor={formatoPesos(actual.vendido)} detalle={<Variacion valor={variacion(actual.vendido, anterior.vendido)} antes={formatoPesos(anterior.vendido)} />} href="/reportes" />
      {!d.universo && <Dato titulo="Ticket promedio" valor={actual.ticketPromedio === null ? "—" : formatoPesos(actual.ticketPromedio)} detalle={<Variacion valor={variacion(actual.ticketPromedio, anterior.ticketPromedio)} antes={anterior.ticketPromedio === null ? undefined : formatoPesos(anterior.ticketPromedio)} />} />}
      <Dato titulo="Atendidos" valor={numero(actual.atendidos)} detalle={<Variacion valor={variacion(actual.atendidos, anterior.atendidos)} antes={numero(anterior.atendidos)} />} />
      <Dato titulo="Ocupación" valor={pct(actual.ocupacion)} detalle={<Variacion valor={diferenciaPuntos(actual.ocupacion, anterior.ocupacion)} unidad="pts" antes={pct(anterior.ocupacion)} />} />
      <Dato titulo="Ausentismo" valor={pct(actual.ausentismo)} detalle={<Variacion valor={diferenciaPuntos(actual.ausentismo, anterior.ausentismo)} unidad="pts" subirEsBueno={false} antes={pct(anterior.ausentismo)} />} />
      <Dato titulo="Clientas nuevas" valor={numero(actual.clientasNuevas)} detalle={<Variacion valor={variacion(actual.clientasNuevas, anterior.clientasNuevas)} antes={numero(anterior.clientasNuevas)} />} />
    </div>
    <Serie actual={d.mes.serie.actual} anterior={d.mes.serie.anterior} mes={mes} mesAnterior={mesAnterior} />

    {(pendientes.cajasConDiferencia.length > 0 || pendientes.giftCardsPorVencer > 0) && <>
      <h2 className="subtitulo">Para resolver</h2>
      <div className="tabla">
        {pendientes.cajasConDiferencia.map(c => <div key={c.id} className="fila fila-cabecera">
          <span>Caja del {fechaCorta(c.cerradaEn, timezone)} cerró con {c.diferencia < 0n ? "faltante" : "sobrante"} de {formatoPesos(c.diferencia < 0n ? -c.diferencia : c.diferencia)}</span>
          <Link href={`/caja/${c.id}`}>Ver caja</Link>
        </div>)}
        {pendientes.giftCardsPorVencer > 0 && <div className="fila fila-cabecera">
          <span>{pendientes.giftCardsPorVencer === 1 ? "1 gift card vence" : `${pendientes.giftCardsPorVencer} gift cards vencen`} en los próximos 15 días con servicios sin canjear</span>
          <Link href="/ventas/gift-cards">Ver gift cards</Link>
        </div>}
      </div>
    </>}
  </>;
}

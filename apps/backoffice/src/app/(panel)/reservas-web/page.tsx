import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { enlaceWhatsapp, whatsappDeTelefono } from "@nailnet/domain/sedes";
import { formatoPesos } from "@nailnet/domain/ventas";
import {
  FILTROS_RESERVAS_WEB, VENTANA_AVISOS_DIAS, esFiltroReservasWeb, filtrarReservasWeb, listarReservasWeb, listarSenasPendientesWeb,
  pendientesOtrasSedes, separarProximas, type GrupoReservasWeb, type ItemReservaWeb, type ReservaWeb, type SenaPendienteWeb,
} from "@nailnet/database/avisos-web";
import { Refresco } from "@/components/refresco";
import { CambiarProfesional } from "@/components/cambiar-profesional";
import { SumarServicio } from "@/components/sumar-servicio";
import { CambiarServicio } from "@/components/cambiar-servicio";
import { CancelarTurno, QuitarServicio } from "@/components/quitar-servicio";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { elegirContexto } from "../acciones";
import { marcarAvisosVistos, marcarVistosAlAtender } from "./acciones";
import { PreferenciasAvisos } from "./preferencias";
import { BotonWhatsapp } from "./whatsapp";

export const metadata: Metadata = { title: "Reservas web · Sicurella" };
/** Reservas todavía vigentes, a las que se les puede cambiar la profesional (doc 43). */
const CAMBIABLE = ["CONFIRMADA", "PENDIENTE_PAGO", "PAGO_EN_REVISION"];

type Params = { ver?: string; filtro?: string };

/** Formatos de fecha y hora en la zona de la sede, y el texto de los mensajes de WhatsApp (doc 48). */
function herramientas(timezone: string, local: string) {
  const formato = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("es-AR", { timeZone: timezone, hourCycle: "h23", ...o });
  const fecha = (d: Date) => formato({ weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
  const hora = (d: Date) => formato({ hour: "2-digit", minute: "2-digit" }).format(d);
  const diaTurno = (d: Date) => formato({ weekday: "long", day: "numeric", month: "long" }).format(d);
  /** AAAA-MM-DD del instante en la zona de la sede. */
  const diaSede = (d: Date) => aLocal(d, timezone).fecha;
  // El día del grupo viene como AAAA-MM-DD de la sede: se formatea al mediodía UTC para no correrlo.
  const dia = (d: string) => new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${d}T12:00:00Z`));
  const pesos = (centavos: number) => formatoPesos(BigInt(centavos));
  const turno = (r: { inicio: Date | null; items: ItemReservaWeb[] }) =>
    `${r.inicio ? `del ${diaTurno(r.inicio)} a las ${hora(r.inicio)} ` : ""}(${r.items.map(i => i.servicio).join(", ")})`;

  /** wa.me con el mensaje armado según lo que pasó; null si el teléfono no se puede entender. */
  const whatsapp = (telefono: string | null, nombre: string, r: { inicio: Date | null; items: ItemReservaWeb[] }, caso: "nueva" | "cancelada" | { sena: number; expira: Date | null }) => {
    const numero = whatsappDeTelefono(telefono);
    if (!numero) return null;
    const saludo = `Hola ${nombre}! Te escribimos de ${local}`;
    const texto = caso === "nueva" ? `${saludo} por tu turno ${turno(r)}.`
      : caso === "cancelada" ? `${saludo}. Vimos que cancelaste tu turno ${turno(r)}. ¿Querés que te busquemos otro horario?`
      : `${saludo} por tu turno ${turno(r)}. Para confirmarlo falta la seña de ${pesos(caso.sena)}${caso.expira ? `, que se puede pagar hasta las ${hora(caso.expira)}` : ""}. ¿Te ayudamos con el pago?`;
    return enlaceWhatsapp(numero, texto);
  };
  return { fecha, hora, dia, diaSede, pesos, whatsapp };
}
type Herramientas = ReturnType<typeof herramientas>;
type Contexto = { h: Herramientas; sedeId: string; hoy: string; manana: string; ahora: Date; verClientes: boolean };

/**
 * Bandeja de reservas web (doc 41) de la sede elegida: turnos que las clientas sacaron, señaron o cancelaron en
 * el portal. Doc 45: una fila por reserva (con todos sus servicios), agrupadas por clienta y día del turno, así
 * se ve de un vistazo si una clienta reservó varias veces para el mismo día. "Vista" es de la sede: la marca una
 * persona y deja de estar pendiente para todas. Doc 48: lo de hoy y mañana arriba, WhatsApp con el mensaje
 * armado, ficha, montos y alergias en la fila, filtros, horario liberado, señas sin pagar y las otras sedes.
 */
export default async function ReservasWeb({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams;
  const { sesion, organizacion, sede, sedes, puede } = await requerirOrganizacion();
  if (!sede) notFound();
  const actor = sesion.usuario.id;
  const ver = q.ver === "todas" || q.ver === "senas" ? q.ver : "sin-ver";
  const filtro = esFiltroReservasWeb(q.filtro) ? q.filtro : null;
  const ahora = new Date();

  const datos = await Promise.all([
    listarReservasWeb(db(), actor, organizacion.id, sede.id, { soloPendientes: ver === "sin-ver" }, ahora),
    listarSenasPendientesWeb(db(), actor, organizacion.id, sede.id, ahora),
    pendientesOtrasSedes(db(), actor, organizacion.id, sede.id, ahora),
  ]).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!datos) notFound();
  const [todosLosGrupos, senas, otras] = datos;

  const hoy = aLocal(ahora, sede.timezone).fecha;
  const manana = new Date(Date.parse(`${hoy}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const grupos = filtro ? filtrarReservasWeb(todosLosGrupos, filtro, hoy, manana, sede.timezone) : todosLosGrupos;
  // Doc 48: cuántas reservas tuvieron novedad hoy (en la pestaña actual), para el chip «Entraron hoy».
  const entraronHoy = filtrarReservasWeb(todosLosGrupos, "hoy", hoy, manana, sede.timezone).reduce((n, g) => n + g.reservas.length, 0);
  const { proximas, resto } = separarProximas(grupos, hoy, manana);
  const pendientes = todosLosGrupos.some(g => g.pendientes.length);
  const local = sede.nombre.toLowerCase().includes(organizacion.nombre.toLowerCase()) ? sede.nombre : `${organizacion.nombre} ${sede.nombre}`;
  const c: Contexto = { h: herramientas(sede.timezone, local), sedeId: sede.id, hoy, manana, ahora, verClientes: puede.verClientes };
  const nombreSede = new Map(sedes.map(s => [s.id, s.nombre]));
  const enlace = (cambios: Params) => {
    const u = new URLSearchParams(Object.entries({ ver: ver === "sin-ver" ? undefined : ver, filtro: filtro ?? undefined, ...cambios }).filter((e): e is [string, string] => !!e[1]));
    return `/reservas-web${u.size ? `?${u}` : ""}`;
  };

  return <section className="panel">
    <Refresco segundos={30} />
    <p className="eyebrow">{sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera">
      <h1>Reservas web</h1>
      {pendientes && ver !== "senas" && <form action={marcarAvisosVistos}>
        <input type="hidden" name="sedeId" value={sede.id} /><input type="hidden" name="todos" value="1" />
        <button className="secundario">Marcar todas como vistas</button>
      </form>}
    </div>

    {otras.length > 0 && <div className="alerta aviso otras-sedes">
      <span>También hay reservas sin ver en</span>
      {otras.map(o => <form key={o.sedeId} action={elegirContexto}>
        <input type="hidden" name="sedeId" value={o.sedeId} />
        <button className="enlace">{nombreSede.get(o.sedeId) ?? "otra sede"} ({o.pendientes})</button>
      </form>)}
    </div>}

    <details className="ayuda-pagina">
      <summary>¿Cómo funciona esta pantalla?</summary>
      <p>Turnos que las clientas sacaron, señaron o cancelaron desde la web en los últimos {VENTANA_AVISOS_DIAS} días, una fila por reserva y agrupados por clienta y día. Los turnos de hoy y mañana van primero. «Entraron hoy» muestra lo que llegó hoy por la web, sea para cuando sea el turno: reservas nuevas, señas acreditadas y cancelaciones. Cuando alguien de la sede marca una reserva como vista (o le escribe por WhatsApp, o le cambia la profesional), deja de figurar como pendiente para todo el equipo. Las reservas con seña aparecen acá recién cuando la seña se acredita; mientras tanto están en «Señas sin pagar», que no suena.</p>
    </details>
    <PreferenciasAvisos />

    <nav className="pestanas" aria-label="Bandeja">
      <Link href={enlace({ ver: undefined })} aria-current={ver === "sin-ver" ? "page" : undefined}>Sin ver</Link>
      <Link href={enlace({ ver: "todas" })} aria-current={ver === "todas" ? "page" : undefined}>Todas</Link>
      <Link href="/reservas-web?ver=senas" aria-current={ver === "senas" ? "page" : undefined}>Señas sin pagar{senas.length ? ` (${senas.length})` : ""}</Link>
    </nav>

    {ver === "senas" ? <SenasSinPagar senas={senas} c={c} /> : <>
      <nav className="filtros-web" aria-label="Mostrar">
        <Link className={filtro ? "chip" : "chip activo"} href={enlace({ filtro: undefined })}>Todo</Link>
        {Object.entries(FILTROS_RESERVAS_WEB).map(([clave, texto]) =>
          <Link key={clave} className={filtro === clave ? "chip activo" : "chip"} href={enlace({ filtro: clave })}>{texto}{clave === "hoy" && entraronHoy ? ` (${entraronHoy})` : ""}</Link>)}
      </nav>

      {proximas.length > 0 && <>
        {filtro !== "proximas" && <h2 className="subtitulo seccion-web">Para hoy y mañana</h2>}
        {proximas.map(g => <Grupo key={g.clave} g={g} c={c} />)}
      </>}
      {resto.length > 0 && <>
        {proximas.length > 0 && <h2 className="subtitulo seccion-web">Más adelante</h2>}
        {resto.map(g => <Grupo key={g.clave} g={g} c={c} />)}
      </>}
      {!grupos.length && <div className="tabla"><p className="fila">{
        filtro ? `No hay reservas ${ver === "sin-ver" ? "sin ver " : ""}en «${FILTROS_RESERVAS_WEB[filtro]}».`
        : ver === "todas" ? `No entraron reservas web en los últimos ${VENTANA_AVISOS_DIAS} días.` : "No hay reservas web sin ver."
      }</p></div>}
    </>}
  </section>;
}

function Marcar({ sedeId, ids, texto }: { sedeId: string; ids: string[]; texto: string }) {
  return <form action={marcarAvisosVistos}>
    <input type="hidden" name="sedeId" value={sedeId} />
    {ids.map(id => <input key={id} type="hidden" name="id" value={id} />)}
    <button>{texto}</button>
  </form>;
}

/** Nombre de la clienta: enlace a su ficha si tiene y quien mira puede ver clientes. */
function Clienta({ clienteId, nombre, verClientes }: { clienteId: string | null; nombre: string; verClientes: boolean }) {
  return clienteId && verClientes ? <Link href={`/clientes/${clienteId}`}>{nombre}</Link> : <>{nombre}</>;
}

function Grupo({ g, c }: { g: GrupoReservasWeb; c: Contexto }) {
  // El mensaje de WhatsApp habla del turno vigente; si todas se cancelaron, de la cancelación.
  const vigente = g.reservas.find(r => !r.cancelada);
  const wa = c.h.whatsapp(g.telefono, g.nombreCliente, vigente ?? g.reservas[0]!, vigente ? "nueva" : "cancelada");
  return <article className="grupo-web">
    <header className="grupo-web-cabecera">
      <div>
        <h2><Clienta clienteId={g.clienteId} nombre={g.cliente} verClientes={c.verClientes} />
          {g.primeraVez && <span className="tag primera-vez" title="No tiene ningún turno atendido: conviene confirmarle el turno">Primera vez</span>}
          {g.telefono && <span className="ayuda">{g.telefono}</span>}</h2>
        <p>{g.dia ? <>Turnos del <strong>{c.h.dia(g.dia)}</strong></> : "Sin horario"}
          {g.dia === c.hoy && <span className="tag urgente">Hoy</span>}
          {g.dia === c.manana && <span className="tag pronto">Mañana</span>}
          {g.reservas.length > 1 && <span className="tag">{g.reservas.length} reservas ese día</span>}</p>
      </div>
      <div className="en-linea">
        {wa && <BotonWhatsapp href={wa} alAbrir={g.pendientes.length ? marcarVistosAlAtender.bind(null, c.sedeId, g.pendientes) : undefined} />}
        {g.pendientes.length > 0 && g.reservas.length > 1 && <Marcar sedeId={c.sedeId} ids={g.pendientes} texto="Marcar todo visto" />}
      </div>
    </header>
    <div className="tabla">
      {g.reservas.map(r => <FilaReserva key={r.reservaId} r={r} c={c} />)}
    </div>
  </article>;
}

/** Montos de la reserva: lo pactado al reservar (el medio de pago puede ajustarlo en caja) y la seña. */
function Montos({ total, sena, pagada, h }: { total: number; sena: number | null; pagada: boolean; h: Herramientas }) {
  if (!total) return null;
  return <p className="ayuda montos-web" title="Precio de lista al reservar; el medio de pago puede ajustarlo al cobrar">
    Total {h.pesos(total)}
    {sena ? pagada ? <> · seña {h.pesos(sena)} pagada · <strong>resta {h.pesos(Math.max(total - sena, 0))}</strong></> : <> · seña {h.pesos(sena)}</> : null}
  </p>;
}

function Avisos({ avisos, notas }: { avisos: string[]; notas: string | null }) {
  return <>
    {avisos.map(a => <p key={a} className="aviso-turno">{a}</p>)}
    {notas && <p className="ayuda">Nota: {notas}</p>}
  </>;
}

function FilaReserva({ r, c }: { r: ReservaWeb; c: Contexto }) {
  const { h } = c;
  // Doc 43: pasar un servicio a otra profesional en el mismo horario (sobre todo si eligió «cualquiera»).
  const cambiable = !r.cancelada && CAMBIABLE.includes(r.estadoReserva);
  // Doc 54: la canceló recepción (no la clienta desde el portal, y no es una reprogramación).
  const canceladaEnRecepcion = !r.cancelada && r.estadoReserva === "CANCELADA" && !r.reprogramada;
  const alAtender = r.pendientes.length ? marcarVistosAlAtender.bind(null, c.sedeId, r.pendientes) : undefined;
  const dia = r.inicio ? h.diaSede(r.inicio) : null;
  const primerItem = r.items[0];
  // «Ver en agenda» lleva al turno (ancla de la fila en la agenda); los cancelados están ocultos por defecto.
  const agenda = dia && primerItem ? `/agenda?fecha=${dia}${r.cancelada ? "&cerrados=1" : ""}#t-${primerItem.itemId}` : null;
  // Si la clienta canceló un turno que todavía no pasó, el hueco quedó libre: se le puede dar a otra.
  const liberado = r.cancelada && r.estadoReserva === "CANCELADA" && dia && r.inicio && r.inicio > c.ahora;
  const ofrecer = liberado
    ? `/agenda/nuevo?${new URLSearchParams([["fecha", dia], ["inicio", r.inicio!.toISOString()], ...r.items.flatMap(i => [["s", i.servicioId], ["p", i.profesionalId]])])}`
    : null;

  return <div className={r.pendientes.length ? "fila aviso-fila" : "fila aviso-fila inactiva"}>
    <div className="aviso-fila-cuerpo">
      <h2>{r.cancelada ? "Cancelada por la clienta" : r.items.length > 1 ? `Reserva de ${r.items.length} servicios` : "Nueva reserva"}
        {r.cancelada ? <span className="tag estado-cancelada">Cancelado</span>
          : canceladaEnRecepcion ? <span className="tag estado-cancelada">Cancelado por recepción</span>
          : r.reprogramada ? <span className="tag">Reprogramado</span> : r.conSena ? <span className="tag estado-confirmada">Seña pagada</span> : <span className="tag">Sin seña</span>}
        {r.inicio && <span className="ayuda">{h.hora(r.inicio)}{r.fin && `–${h.hora(r.fin)}`}</span>}
      </h2>
      <ul className="servicios-web">
        {r.items.map(i => <li key={i.itemId}>
          <span><strong>{h.hora(i.inicio)}</strong> {i.servicio} · {i.profesional}
            {i.eligioCualquiera && !r.cancelada && <span className="tag cualquiera" title="La clienta no eligió profesional: la asignó el sistema y se puede cambiar sin avisarle">Eligió cualquiera</span>}</span>
          {cambiable && <CambiarProfesional itemId={i.itemId} servicio={r.items.length > 1 ? i.servicio : undefined} alCambiar={alAtender} />}
          {/* Doc 49: la clienta se equivocó de servicio y lo avisa por WhatsApp. */}
          {!r.cancelada && r.estadoReserva === "CONFIRMADA" && <CambiarServicio reservaId={r.reservaId} itemId={i.itemId} servicio={r.items.length > 1 ? i.servicio : undefined} />}
          {/* Doc 54: la clienta avisa que al final no se hace uno de los servicios. */}
          {!r.cancelada && r.estadoReserva === "CONFIRMADA" && r.items.length > 1 && <QuitarServicio itemId={i.itemId} servicio={i.servicio} />}
        </li>)}
      </ul>
      {/* Doc 49: la clienta pide sumar algo (por WhatsApp, por teléfono) a lo que reservó online. */}
      {!r.cancelada && r.estadoReserva === "CONFIRMADA" && <SumarServicio reservaId={r.reservaId} />}
      {/* Doc 54: la clienta pide cancelar por WhatsApp o teléfono (desde el portal lo hace ella). */}
      {!r.cancelada && r.estadoReserva === "CONFIRMADA" && <CancelarTurno reservaId={r.reservaId} />}
      {/* Cancelado por la clienta o por recepción: sin montos (la seña a devolver queda en Incidencias). */}
      {!r.cancelada && !canceladaEnRecepcion && <Montos total={r.total} sena={r.sena} pagada={r.conSena} h={h} />}
      {!r.cancelada && !canceladaEnRecepcion && <Avisos avisos={r.avisos} notas={r.notas} />}
      {liberado && <p className="liberado">Se liberó {h.hora(r.inicio!)}{r.fin && `–${h.hora(r.fin)}`} con {[...new Set(r.items.map(i => i.profesional))].join(" y ")}.
        {ofrecer && <> <Link href={ofrecer}>Dar ese horario a otra clienta</Link></>}</p>}
      <p className="ayuda">Entró {h.fecha(r.creado)}{r.ultimo > r.creado && ` · última novedad ${h.fecha(r.ultimo)}`}{r.visto && ` · vista por ${r.visto.por} el ${h.fecha(r.visto.en)}`}</p>
    </div>
    <div className="en-linea">
      {agenda && <Link className="boton secundario" href={agenda}>Ver en agenda</Link>}
      {r.pendientes.length > 0 && <Marcar sedeId={c.sedeId} ids={r.pendientes} texto="Marcar visto" />}
    </div>
  </div>;
}

/** Doc 48: turnos sacados en el portal con la seña todavía sin pagar (o en revisión). No suenan ni se marcan. */
function SenasSinPagar({ senas, c }: { senas: SenaPendienteWeb[]; c: Contexto }) {
  const { h } = c;
  if (!senas.length) return <div className="tabla"><p className="fila">No hay turnos web esperando la seña.</p></div>;
  return <>
    <p className="intro">Turnos que una clienta sacó en la web y todavía no pagó. Si no paga a tiempo, el turno vence solo y el horario se libera; mientras tanto se le puede escribir para ayudarla.</p>
    <div className="tabla">{senas.map(s => {
      const wa = h.whatsapp(s.telefono, s.nombreCliente, s, { sena: s.sena ?? 0, expira: s.expiraEn });
      return <div key={s.reservaId} className="fila aviso-fila">
        <div className="aviso-fila-cuerpo">
          <h2><Clienta clienteId={s.clienteId} nombre={s.cliente} verClientes={c.verClientes} />
            {s.expiraEn ? <span className="tag pronto">Vence {h.fecha(s.expiraEn)}</span> : <span className="tag">Pago en revisión</span>}
            {s.telefono && <span className="ayuda">{s.telefono}</span>}</h2>
          <ul className="servicios-web">{s.items.map(i => <li key={i.itemId}><span><strong>{h.fecha(i.inicio)}</strong> {i.servicio} · {i.profesional}</span></li>)}</ul>
          <Montos total={s.total} sena={s.sena} pagada={false} h={h} />
          <Avisos avisos={s.avisos} notas={s.notas} />
          <p className="ayuda">Reservó {h.fecha(s.creado)}</p>
        </div>
        <div className="en-linea">{wa && <BotonWhatsapp href={wa} />}</div>
      </div>;
    })}</div>
  </>;
}

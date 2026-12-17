import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { VENTANA_AVISOS_DIAS, listarReservasWeb, type ReservaWeb } from "@nailnet/database/avisos-web";
import { Refresco } from "@/components/refresco";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { marcarAvisosVistos } from "./acciones";
import { PreferenciasAvisos } from "./preferencias";
import { CambiarProfesional } from "@/components/cambiar-profesional";

export const metadata: Metadata = { title: "Reservas web · Sicurella" };
/** Reservas todavía vigentes, a las que se les puede cambiar la profesional (doc 43). */
const CAMBIABLE = ["CONFIRMADA", "PENDIENTE_PAGO", "PAGO_EN_REVISION"];

/**
 * Bandeja de reservas web (doc 41) de la sede elegida: turnos que las clientas sacaron, señaron o cancelaron en
 * el portal. Doc 45: una fila por reserva (con todos sus servicios), agrupadas por clienta y día del turno, así
 * se ve de un vistazo si una clienta reservó varias veces para el mismo día. "Vista" es de la sede: la marca una
 * persona y deja de estar pendiente para todas.
 */
export default async function ReservasWeb({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const q = await searchParams;
  const { sesion, organizacion, sede } = await requerirOrganizacion();
  if (!sede) notFound();
  const todas = q.ver === "todas";
  const grupos = await listarReservasWeb(db(), sesion.usuario.id, organizacion.id, sede.id, { soloPendientes: !todas })
    .catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!grupos) notFound();
  const pendientes = grupos.some(g => g.pendientes.length);
  const formato = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("es-AR", { timeZone: sede.timezone, hourCycle: "h23", ...o });
  const fecha = (d: Date) => formato({ weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
  const hora = (d: Date) => formato({ hour: "2-digit", minute: "2-digit" }).format(d);
  // El día del grupo viene como AAAA-MM-DD de la sede: se formatea al mediodía UTC para no correrlo.
  const dia = (d: string) => new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${d}T12:00:00Z`));
  const marcar = (ids: string[], texto: string) => <form action={marcarAvisosVistos}>
    <input type="hidden" name="sedeId" value={sede.id} />
    {ids.map(id => <input key={id} type="hidden" name="id" value={id} />)}
    <button>{texto}</button>
  </form>;

  return <section className="panel">
    <Refresco segundos={30} />
    <p className="eyebrow">{sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera">
      <h1>Reservas web</h1>
      {pendientes && <form action={marcarAvisosVistos}>
        <input type="hidden" name="sedeId" value={sede.id} /><input type="hidden" name="todos" value="1" />
        <button className="secundario">Marcar todas como vistas</button>
      </form>}
    </div>
    <p className="intro">Turnos que las clientas sacaron, señaron o cancelaron desde la web en los últimos {VENTANA_AVISOS_DIAS} días, una fila por reserva y agrupados por clienta y día. Cuando alguien de la sede marca una como vista, deja de figurar como pendiente para todo el equipo. Las reservas con seña aparecen recién cuando la seña se acredita.</p>
    <PreferenciasAvisos />

    <nav className="pestanas" aria-label="Filtro">
      <Link href="/reservas-web" aria-current={todas ? undefined : "page"}>Sin ver</Link>
      <Link href="/reservas-web?ver=todas" aria-current={todas ? "page" : undefined}>Todas</Link>
    </nav>

    {grupos.map(g => <article key={g.clave} className="grupo-web">
      <header className="grupo-web-cabecera">
        <div>
          <h2>{g.cliente}{g.telefono && <span className="ayuda"> · {g.telefono}</span>}</h2>
          <p>{g.dia ? <>Turnos del <strong>{dia(g.dia)}</strong></> : "Sin horario"}
            {g.reservas.length > 1 && <span className="tag">{g.reservas.length} reservas ese día</span>}</p>
        </div>
        <div className="en-linea">
          {g.dia && <Link className="boton secundario" href={`/agenda?fecha=${g.dia}`}>Ver en agenda</Link>}
          {g.pendientes.length > 0 && g.reservas.length > 1 && marcar(g.pendientes, "Marcar todo visto")}
        </div>
      </header>
      <div className="tabla">
        {g.reservas.map(r => <FilaReserva key={r.reservaId} r={r} fecha={fecha} hora={hora} marcar={marcar} />)}
      </div>
    </article>)}
    {!grupos.length && <div className="tabla"><p className="fila">{todas ? `No entraron reservas web en los últimos ${VENTANA_AVISOS_DIAS} días.` : "No hay reservas web sin ver."}</p></div>}
  </section>;
}

function FilaReserva({ r, fecha, hora, marcar }: {
  r: ReservaWeb; fecha: (d: Date) => string; hora: (d: Date) => string; marcar: (ids: string[], texto: string) => React.ReactNode;
}) {
  // Doc 43: pasar un servicio a otra profesional en el mismo horario (sobre todo si eligió «cualquiera»).
  const cambiable = !r.cancelada && CAMBIABLE.includes(r.estadoReserva);
  return <div className={r.pendientes.length ? "fila aviso-fila" : "fila aviso-fila inactiva"}>
    <div>
      <h2>{r.cancelada ? "Cancelada por la clienta" : r.items.length > 1 ? `Reserva de ${r.items.length} servicios` : "Nueva reserva"}
        {r.cancelada ? <span className="tag estado-cancelada">Cancelado</span> : r.conSena ? <span className="tag estado-confirmada">Seña pagada</span> : <span className="tag">Sin seña</span>}
        {r.inicio && <span className="ayuda">{hora(r.inicio)}{r.fin && `–${hora(r.fin)}`}</span>}
      </h2>
      <ul className="servicios-web">
        {r.items.map(i => <li key={i.itemId}>
          <span><strong>{hora(i.inicio)}</strong> {i.servicio} · {i.profesional}
            {i.eligioCualquiera && <span className="tag cualquiera" title="La clienta no eligió profesional: la asignó el sistema y se puede cambiar sin avisarle">Eligió cualquiera</span>}</span>
          {cambiable && <CambiarProfesional itemId={i.itemId} servicio={r.items.length > 1 ? i.servicio : undefined} />}
        </li>)}
      </ul>
      <p className="ayuda">Entró {fecha(r.creado)}{r.ultimo > r.creado && ` · última novedad ${fecha(r.ultimo)}`}{r.visto && ` · vista por ${r.visto.por} el ${fecha(r.visto.en)}`}</p>
    </div>
    {r.pendientes.length > 0 && <div className="en-linea">{marcar(r.pendientes, "Marcar visto")}</div>}
  </div>;
}

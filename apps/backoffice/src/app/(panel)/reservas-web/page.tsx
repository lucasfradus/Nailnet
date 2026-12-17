import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { VENTANA_AVISOS_DIAS, listarAvisosWeb } from "@nailnet/database/avisos-web";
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
 * Bandeja de reservas web (doc 41) de la sede elegida: turnos que las clientas sacaron, señaron o
 * cancelaron en el portal. "Vista" es de la sede: la marca una persona y deja de estar pendiente para todas.
 */
export default async function ReservasWeb({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const q = await searchParams;
  const { sesion, organizacion, sede } = await requerirOrganizacion();
  if (!sede) notFound();
  const todas = q.ver === "todas";
  const avisos = await listarAvisosWeb(db(), sesion.usuario.id, organizacion.id, sede.id, { soloPendientes: !todas })
    .catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!avisos) notFound();
  const pendientes = avisos.filter(a => !a.visto).length;
  const fecha = (d: Date) => new Intl.DateTimeFormat("es-AR", { timeZone: sede.timezone, weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

  return <section className="panel">
    <Refresco segundos={30} />
    <p className="eyebrow">{sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera">
      <h1>Reservas web</h1>
      {pendientes > 0 && <form action={marcarAvisosVistos}>
        <input type="hidden" name="sedeId" value={sede.id} /><input type="hidden" name="todos" value="1" />
        <button className="secundario">Marcar todas como vistas</button>
      </form>}
    </div>
    <p className="intro">Turnos que las clientas sacaron, señaron o cancelaron desde la web en los últimos {VENTANA_AVISOS_DIAS} días. Cuando alguien de la sede marca uno como visto, deja de figurar como pendiente para todo el equipo. Las reservas con seña aparecen recién cuando la seña se acredita.</p>
    <PreferenciasAvisos />

    <nav className="pestanas" aria-label="Filtro">
      <Link href="/reservas-web" aria-current={todas ? undefined : "page"}>Sin ver</Link>
      <Link href="/reservas-web?ver=todas" aria-current={todas ? "page" : undefined}>Todas</Link>
    </nav>

    <div className="tabla">
      {avisos.map(a => <div key={a.id} className={a.visto ? "fila aviso-fila inactiva" : "fila aviso-fila"}>
        <div>
          <h2>{a.tipo === "CANCELADA" ? "Turno cancelado por la clienta" : "Nueva reserva"}
            {a.tipo === "CANCELADA" ? <span className="tag estado-cancelada">Cancelado</span> : a.conSena ? <span className="tag estado-confirmada">Seña pagada</span> : <span className="tag">Sin seña</span>}
            {a.eligioCualquiera && <span className="tag cualquiera" title="La clienta no eligió profesional: la asignó el sistema y se puede cambiar sin avisarle">Eligió cualquiera</span>}
          </h2>
          <p><strong>{a.cliente}</strong>{a.telefono && ` · ${a.telefono}`} · {a.items.map(i => `${i.servicio} con ${i.eligioCualquiera ? `${i.profesional} (asignada)` : i.profesional}`).join(" + ")}</p>
          <p>Turno <strong>{a.inicio ? fecha(a.inicio) : "sin horario"}</strong> · <span className="ayuda">entró {fecha(a.creado)}{a.visto && ` · visto por ${a.visto.por} el ${fecha(a.visto.en)}`}</span></p>
          {/* Doc 43: pasar un servicio a otra profesional en el mismo horario (sobre todo si eligió «cualquiera»). */}
          {a.tipo === "NUEVA" && CAMBIABLE.includes(a.estadoReserva) && a.items.map(i =>
            <CambiarProfesional key={i.itemId} itemId={i.itemId} servicio={a.items.length > 1 ? i.servicio : undefined} />)}
        </div>
        <div className="en-linea">
          {a.inicio && <Link className="boton secundario" href={`/agenda?fecha=${aLocal(a.inicio, sede.timezone).fecha}`}>Ver en agenda</Link>}
          {!a.visto && <form action={marcarAvisosVistos}>
            <input type="hidden" name="sedeId" value={sede.id} /><input type="hidden" name="id" value={a.id} />
            <button>Marcar visto</button>
          </form>}
        </div>
      </div>)}
      {!avisos.length && <p>{todas ? `No entraron reservas web en los últimos ${VENTANA_AVISOS_DIAS} días.` : "No hay reservas web sin ver."}</p>}
    </div>
  </section>;
}

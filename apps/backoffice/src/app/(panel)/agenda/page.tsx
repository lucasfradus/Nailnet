import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { listarProfesionales } from "@nailnet/database/profesionales";
import { agendaSede } from "@nailnet/database/reservas";
import { ocupacionSede } from "@nailnet/database/disponibilidad";
import { ventasDeReservas } from "@nailnet/database/ventas";
import { agendaDia } from "@nailnet/database/agenda-dia";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionAtendida, accionAusente, accionCancelarReserva } from "../acciones";
import { LineaDeTiempo } from "./linea-tiempo";
import { FotoReferencia } from "@/components/foto-referencia";
import { AccionesTurno } from "@/components/acciones-turno";

export const metadata: Metadata = { title: "Agenda · Sicurella" };
type Params = { fecha?: string; vista?: string; profesional?: string; cerrados?: string; ok?: string };
const ESTADOS: Record<string, string> = { PENDIENTE_PAGO: "Pendiente de seña", PAGO_EN_REVISION: "Pago en revisión", CONFIRMADA: "Confirmado", ATENDIDA: "Atendido", AUSENTE: "Ausente", CANCELADA: "Cancelado", EXPIRADA: "Vencido" };
/** Doc 43: turnos reservados y sin empezar, a los que se les puede cambiar la profesional sin moverlos. */
const CAMBIABLE = ["CONFIRMADA", "PENDIENTE_PAGO", "PAGO_EN_REVISION"];
const sumar = (f: string, n: number) => new Date(Date.parse(`${f}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default async function Agenda({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams;
  const { sesion, organizacion, sede: sedeActual, puede } = await requerirOrganizacion();
  if (!puede.verSedes) notFound();
  const actorId = sesion.usuario.id;
  if (!sedeActual) return <section className="panel"><h1>Agenda</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const sedeId = sedeActual.id;

  const tz = sedeActual.timezone;
  const ahora = new Date();
  const hoy = aLocal(ahora, tz).fecha;
  const fecha = q.fecha ?? hoy;
  const semana = q.vista === "semana";
  const agenda = await agendaSede(db(), actorId, organizacion.id, { sedeId, desde: fecha, dias: semana ? 7 : 1, profesionalId: q.profesional || null, incluirCerrados: q.cerrados === "1" })
    .catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!agenda) notFound();
  const profesionales = await listarProfesionales(db(), actorId, organizacion.id, { sedeId }).catch(() => []);
  const ocupacion = semana ? [] : (await ocupacionSede(db(), actorId, organizacion.id, sedeId, fecha)).filter(o => !q.profesional || o.profesional.id === q.profesional);
  // Vista día: la línea de tiempo por profesional (sin cancelados ni vencidos, como la grilla de recepción).
  const linea = semana ? null : await agendaDia(db(), actorId, organizacion.id, { sedeId, fecha }, ahora);
  const horas = (m: number) => `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ""}`;
  // O01: los turnos atendidos se cobran desde aquí; si ya tienen venta, se enlaza.
  // Por reserva, no por su primer servicio: con el filtro de staff puede no verse el de la posición 0.
  const atendidas = [...new Set(agenda.items.filter(i => i.estado === "ATENDIDA").map(i => i.reservaId))];
  const ventas = puede.verVentas ? await ventasDeReservas(db(), actorId, organizacion.id, sedeId, atendidas) : new Map<string, { ventaId: string; estado: string }>();
  const hora = (d: Date) => d.toLocaleTimeString("es-AR", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dia = (d: Date) => d.toLocaleDateString("es-AR", { timeZone: tz, weekday: "long", day: "numeric", month: "long" });
  const porDia = new Map<string, typeof agenda.items>();
  for (const i of agenda.items) { const k = aLocal(i.inicio, tz).fecha; porDia.set(k, [...(porDia.get(k) ?? []), i]); }
  type Item = (typeof agenda.items)[number];
  // Doc 50: los servicios de una reserva van juntos, en el orden de la agenda (por el primero que aparece).
  const porReserva = (items: Item[]) => { const m = new Map<string, Item[]>(); for (const i of items) m.set(i.reservaId, [...(m.get(i.reservaId) ?? []), i]); return [...m.values()]; };
  // Doc 50: qué dice la columna de estado. Lo que está pendiente (cobrar, seña) va en ámbar; lo cerrado, atenuado.
  const estadoDe = (i: Item): { texto: string; tono: "marca" | "ok" | "aviso" | "gris"; atenuar?: boolean } => {
    if (i.estado === "ATENDIDA") {
      if (!puede.verVentas) return { texto: "Atendido", tono: "ok", atenuar: true };
      const v = ventas.get(i.reservaId);
      if (v?.estado === "COMPLETADA") return { texto: "Cobrado", tono: "ok", atenuar: true };
      return { texto: v ? "Venta pendiente de cobro" : "Atendido, sin cobrar", tono: "aviso" };
    }
    if (i.estado === "CONFIRMADA") return i.iniciadaEn ? { texto: "En atención", tono: "aviso" } : { texto: ESTADOS.CONFIRMADA!, tono: "marca" };
    if (i.estado === "PENDIENTE_PAGO" || i.estado === "PAGO_EN_REVISION") return { texto: ESTADOS[i.estado]!, tono: "aviso" };
    return { texto: ESTADOS[i.estado] ?? i.estado, tono: "gris", atenuar: i.estado === "AUSENTE" };
  };
  /** Doc 63: servicios que se sumaron al cobrar ese turno, sin horario. */
  const agregadosDe = (reservaId: string) => agenda.agregados.filter(a => a.reservaId === reservaId);
  const enlace = (extra: Record<string, string>) => `/agenda?${new URLSearchParams({ fecha, vista: semana ? "semana" : "dia", ...(q.profesional ? { profesional: q.profesional } : {}), ...extra })}`;

  return <section className="panel">
    <p className="eyebrow">AGENDA · {sedeActual.nombre.toUpperCase()}</p>
    <div className="fila-cabecera"><h1>{semana ? `Semana del ${fecha}` : dia(new Date(`${fecha}T12:00:00Z`))}</h1>
      {puede.verSedes && <div className="en-linea"><Link className="boton" href="/agenda/ahora">Atender ahora</Link> <Link className="boton secundario" href={`/agenda/nuevo?fecha=${fecha}`}>Nuevo turno</Link></div>}</div>
    {q.ok && <p className="alerta ok">{q.ok === "reprogramado" ? "Turno reprogramado." : q.ok === "ahora" ? "Cliente en atención: el turno empezó ahora. Al terminar, marcalo atendido y cobralo." : "Turno reservado."}</p>}
    <nav className="en-linea">
      <Link href={enlace({ fecha: sumar(fecha, semana ? -7 : -1) })}>← Anterior</Link>
      <Link href={enlace({ fecha: hoy })}>Hoy</Link>
      <Link href={enlace({ fecha: sumar(fecha, semana ? 7 : 1) })}>Siguiente →</Link>
      <Link href={enlace({ vista: semana ? "dia" : "semana" })}>{semana ? "Ver día" : "Ver semana"}</Link>
    </nav>
    <form className="en-linea">
      <input type="hidden" name="fecha" value={fecha} /><input type="hidden" name="vista" value={semana ? "semana" : "dia"} />
      <select name="profesional" defaultValue={q.profesional ?? ""} aria-label="Staff"><option value="">Todo el staff</option>{profesionales.map(p => <option key={p.id} value={p.id}>{p.nombre} {p.apellido}</option>)}</select>
      <label className="check"><input type="checkbox" name="cerrados" value="1" defaultChecked={q.cerrados === "1"} />Incluir cancelados y vencidos</label>
      <button className="secundario">Filtrar</button>
    </form>
    {ocupacion.length > 0 && <div className="en-linea" aria-label="Ocupación del día">{ocupacion.map(o =>
      <span key={o.profesional.id} className="tag" title={`${horas(o.ocupadoMinutos)} con turnos de ${horas(o.disponibleMinutos)} disponibles`}>
        {o.profesional.nombre} {Math.round(100 * o.ocupadoMinutos / o.disponibleMinutos)}% · {horas(o.ocupadoMinutos)} de {horas(o.disponibleMinutos)}
      </span>)}</div>}

    {linea && <LineaDeTiempo dia={linea} ahora={ahora} profesionalId={q.profesional || null} />}

    {!agenda.items.length && <p className="intro">Sin turnos{semana ? " esta semana" : " este día"}.</p>}
    {[...porDia.entries()].map(([d, items]) => <div key={d}>
      {semana && <h2 className="subtitulo">{dia(new Date(`${d}T12:00:00Z`))}</h2>}
      {/* Doc 50: una fila por reserva (sus servicios adentro), el botón que toca en ese momento y el resto en «Más». */}
      <div className="tabla turnos">{porReserva(items).map(r => {
        const p = r[0]!, estado = estadoDe(p), multiple = r.length > 1;
        const confirmada = p.estado === "CONFIRMADA", sinEmpezar = !p.iniciadaEn;
        const venta = ventas.get(p.reservaId);
        const etiquetas = [...new Set(r.flatMap(i => i.recursos))];
        const avisos = [...new Set(r.flatMap(i => i.avisos))];
        const agregados = agregadosDe(p.reservaId);
        const notas = r.find(i => i.notas)?.notas;
        return <article key={p.reservaId} className={["turno", ["CANCELADA", "EXPIRADA"].includes(p.estado) ? "inactiva" : "", estado.atenuar ? "atenuada" : ""].filter(Boolean).join(" ")}>
          {r.map(i => <span key={i.itemId} id={`t-${i.itemId}`} className="ancla" />)}
          <span id={`r-${p.reservaId}`} className="ancla" />
          <div className="turno-hora">{hora(p.inicio)}<small>{hora(new Date(Math.max(...r.map(i => i.fin.getTime()))))}</small></div>
          <div className="turno-cuerpo">
            <h2>{multiple ? `${r.length} servicios` : p.servicio}</h2>
            <p className="turno-quien">{p.cliente ? <Link href={`/clientes/${p.cliente.id}`}>{p.cliente.nombre} {p.cliente.apellido}</Link> : <>{p.clienteProvisional ?? "Clienta"} <span className="sin-ficha-texto">(sin ficha)</span></>}
              {!multiple && <> · con {p.profesional.nombre} {p.profesional.apellido}</>}</p>
            {multiple && <ul className="turno-servicios">{r.map((i, k) => <li key={i.itemId}>
              <span>{hora(i.inicio)}–{hora(i.fin)}</span>
              <span>{i.servicio}{k > 0 && i.inicio.getTime() === r[k - 1]!.inicio.getTime() && <span className="etiqueta">a la vez</span>}</span>
              <span>{i.profesional.nombre} {i.profesional.apellido}</span>
            </li>)}</ul>}
            {agregados.length > 0 && <ul className="turno-agregados" aria-label="Agregado al cobrar">{agregados.map(a => <li key={a.id}>
              <span>{a.servicio}{a.cantidad > 1 ? ` × ${a.cantidad}` : ""}</span>{a.profesional && <span className="ayuda">{a.profesional}</span>}<span className="etiqueta">Agregado al cobrar</span>
            </li>)}</ul>}
            <div className="turno-etiquetas">
              {p.vieneConOtra && <span className="etiqueta">Viene con otra persona</span>}
              {etiquetas.map(e => <span key={e} className="etiqueta">{e}</span>)}
              {p.canal === "ONLINE" && <span className="etiqueta">Online</span>}
              {p.sinTurnoPrevio && <span className="etiqueta">Sin turno previo</span>}
              {r.some(i => i.eligioCualquiera) && <span className="etiqueta" title="La clienta reservó con «cualquier profesional»: se puede pasar a otra sin avisarle">Eligió cualquiera</span>}
              {p.estado === "PENDIENTE_PAGO" && p.expiraEn && <span className="etiqueta aviso">Vence {hora(p.expiraEn)}</span>}
              {avisos.map(a => <span key={a} className="etiqueta aviso">{a}</span>)}
            </div>
            {r.map(i => i.fotoReferenciaId && <FotoReferencia key={i.itemId} imagenId={i.fotoReferenciaId} />)}
            {notas && <p className="ayuda">{notas}</p>}
          </div>
          <div className={`turno-estado tono-${estado.tono}`}><i aria-hidden="true" />{estado.texto}</div>
          <AccionesTurno reservaId={p.reservaId}
            principal={p.estado === "ATENDIDA" && puede.verVentas
              ? venta ? <Link className="boton fantasma" href={`/ventas/${venta.ventaId}`}>Ver venta</Link> : <Link className="boton" href={`/ventas/nueva?reserva=${p.reservaId}`}>Cobrar</Link>
              : confirmada ? <Formulario accion={accionAtendida} boton="Atendido" className="en-linea" secundario><input type="hidden" name="reservaId" value={p.reservaId} /></Formulario> : null}
            reprogramar={confirmada ? `/agenda/nuevo?fecha=${aLocal(p.inicio, tz).fecha}&reprogramar=${p.reservaId}` : null}
            sumar={confirmada && sinEmpezar}
            items={r.map(i => ({ itemId: i.itemId, servicio: `${i.servicio} (${hora(i.inicio)})`, cambiarServicio: confirmada && sinEmpezar, cambiarProfesional: CAMBIABLE.includes(i.estado) && sinEmpezar, quitar: confirmada && sinEmpezar }))}
            conOtra={["CANCELADA", "EXPIRADA"].includes(p.estado) ? undefined : p.vieneConOtra}
            ausente={confirmada ? <Formulario accion={accionAusente} boton="Marcar ausente" className="menu-form" secundario confirmar="¿Marcar ausente?"><input type="hidden" name="reservaId" value={p.reservaId} /></Formulario> : null}
            cancelar={CAMBIABLE.includes(p.estado) ? <Formulario accion={accionCancelarReserva} boton="Cancelar turno" className="en-linea" secundario confirmar="¿Cancelar el turno? El horario se libera en el acto.">
              <input type="hidden" name="reservaId" value={p.reservaId} />
              <input name="motivo" placeholder="Motivo" required maxLength={300} aria-label="Motivo de la cancelación" />
            </Formulario> : null} />
        </article>;
      })}</div>
    </div>)}
  </section>;
}

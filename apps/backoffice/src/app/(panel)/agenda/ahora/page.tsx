import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { MAXIMO_SERVICIOS_RECEPCION } from "@nailnet/domain/disponibilidad";
import { catalogoSede } from "@nailnet/database/catalogo";
import { listarClientes, obtenerCliente } from "@nailnet/database/clientes";
import { disponiblesAhora } from "@nailnet/database/disponibilidad";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionCrearCliente } from "../../acciones";
import { accionAtenderAhora } from "./acciones";
import { ServiciosAhora } from "./servicios";

export const metadata: Metadata = { title: "Atender ahora · Sicurella" };

/**
 * «Atender ahora»: cliente que llega sin turno. Se elige (o se crea con nombre y un contacto) el cliente,
 * la profesional y los servicios, y el turno arranca en este momento ocupando la agenda de la profesional.
 * Al terminar, se marca atendido y se cobra con la comanda, como cualquier turno.
 */
export default async function AtenderAhora({ searchParams }: { searchParams: Promise<{ cliente?: string; buscar?: string; profesional?: string; servicio?: string | string[]; volver?: string; espera?: string; nombre?: string }> }) {
  const q = await searchParams;
  // Desde el tablero de recepción (doc 29) llegan la profesional y el servicio elegidos, y se vuelve ahí.
  const desdeTablero = q.volver === "recepcion";
  // Una espera con varios servicios los trae todos (doc 64).
  const pedidos = (Array.isArray(q.servicio) ? q.servicio : q.servicio ? [q.servicio] : []).filter(Boolean).slice(0, MAXIMO_SERVICIOS_RECEPCION);
  const contexto = new URLSearchParams([...(desdeTablero ? [["volver", "recepcion"]] : []), ...(q.profesional ? [["profesional", q.profesional]] : []), ...pedidos.map(s => ["servicio", s]), ...(q.espera ? [["espera", q.espera]] : [])]);
  const aqui = (extra: Record<string, string> = {}) => `/agenda/ahora?${new URLSearchParams([...contexto, ...Object.entries(extra)])}`;
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verSedes) notFound();
  if (!sede) return <section className="panel"><h1>Atender ahora</h1><p className="intro">No tenés sedes asignadas.</p></section>;
  const actorId = sesion.usuario.id;
  const [catalogo, disponibles] = await Promise.all([
    catalogoSede(db(), actorId, organizacion.id, sede.id),
    disponiblesAhora(db(), actorId, organizacion.id, sede.id).catch(e => { if (e instanceof AccesoDenegado) return { timezone: "UTC", profesionales: [] }; throw e; }),
  ]);
  const hora = (d: Date) => d.toLocaleTimeString("es-AR", { timeZone: disponibles.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const cliente = q.cliente ? await obtenerCliente(db(), actorId, organizacion.id, q.cliente).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }) : null;
  const candidatos = !cliente && q.buscar?.trim() ? await listarClientes(db(), actorId, organizacion.id, { texto: q.buscar }).catch(e => { if (e instanceof AccesoDenegado) return []; throw e; }) : [];
  const habilitados = catalogo.servicios.filter(s => s.efectivo.habilitado);
  const sugerido = q.buscar?.trim() ?? "";
  // Desde la lista de espera llega también el nombre, para el alta rápida.
  const valores: { nombre?: string; telefono?: string; email?: string } = { ...(sugerido.includes("@") ? { email: sugerido } : /^[\d\s+()-]+$/.test(sugerido) ? { telefono: sugerido } : { nombre: sugerido }), ...(q.nombre ? { nombre: q.nombre } : {}) };

  return <section className="panel">
    <p className="eyebrow">{desdeTablero ? <Link href="/recepcion">RECEPCIÓN</Link> : <Link href="/agenda">AGENDA</Link>} · {sede.nombre.toUpperCase()}</p>
    <h1>Atender ahora</h1>
    {q.espera && <p className="alerta ok">Clienta de la lista de espera: al empezar sale de la lista.</p>}
    <p className="intro">Para un cliente que llegó sin turno. El turno empieza ahora y ocupa la agenda de quien lo atiende: el portal deja de ofrecer ese horario. Solo se puede elegir a quien puede empezar ahora; el resto del staff aparece con el motivo.</p>

    <h2 className="subtitulo">1. Cliente</h2>
    {cliente ? <p className="alerta ok">{cliente.nombre} {cliente.apellido ?? ""}{cliente.telefono ? ` · ${cliente.telefono}` : ""} <Link href={aqui()}>Cambiar</Link></p> : <>
      <form className="en-linea" action="/agenda/ahora">
        {[...contexto].map(([k, v], i) => <input key={i} type="hidden" name={k} value={v} />)}
        <input name="buscar" defaultValue={q.buscar ?? ""} placeholder="Nombre, teléfono o email" aria-label="Buscar cliente" />
        <button className="secundario">Buscar</button>
      </form>
      {candidatos.length > 0 && <div className="tabla">{candidatos.slice(0, 10).map(c => <Link key={c.id} className="fila fila-enlace" href={aqui({ cliente: c.id })}>
        <div className="fila-enlace-texto"><h2>{c.nombre} {c.apellido ?? ""}</h2><p>{[c.telefono, c.email].filter(Boolean).join(" · ") || "Sin contacto"}</p></div>
        <span className="boton secundario">Elegir</span>
      </Link>)}</div>}
      {q.buscar && <details className="desplegable" open={!candidatos.length}>
        <summary>+ Cliente nuevo (datos mínimos)</summary>
        <Formulario accion={accionCrearCliente} boton="Crear y seguir">
          <input type="hidden" name="sedeId" value={sede.id} />
          <input type="hidden" name="volver" value={aqui()} />
          <div className="grilla">
            <label>Nombre<input name="nombre" required maxLength={80} defaultValue={valores.nombre ?? ""} autoComplete="off" /></label>
            <label>Teléfono<input name="telefono" inputMode="tel" defaultValue={valores.telefono ?? ""} autoComplete="off" /></label>
            <label>Email (opcional si hay teléfono)<input name="email" type="email" defaultValue={valores.email ?? ""} autoComplete="off" /></label>
          </div>
          <p className="ayuda">Alcanza con el nombre y un teléfono o email. El resto se completa después en la ficha.</p>
        </Formulario>
      </details>}
    </>}

    {cliente && <>
      <h2 className="subtitulo">2. Staff y servicios</h2>
      <Formulario accion={accionAtenderAhora} boton="Empezar ahora">
        <input type="hidden" name="sedeId" value={sede.id} />
        <input type="hidden" name="clienteId" value={cliente.id} />
        {desdeTablero && <input type="hidden" name="volver" value="recepcion" />}
        {q.espera && <input type="hidden" name="esperaId" value={q.espera} />}
        <ServiciosAhora maximo={MAXIMO_SERVICIOS_RECEPCION} clienteId={cliente.id} inicial={{ servicios: pedidos, profesional: q.profesional }}
          servicios={habilitados.map(s => ({ id: s.id, nombre: s.nombre, categoria: s.categoria, duracionMinutos: s.efectivo.duracionMinutos }))}
          profesionales={disponibles.profesionales.map(p => ({ ...p, hasta: p.hasta && hora(p.hasta) }))} />
        <label className="check"><input type="checkbox" name="vieneConOtra" value="1" />Viene con otra persona</label>
        <label>Notas (opcional)<input name="notas" maxLength={1000} /></label>
        <p className="ayuda">Al terminar, tocá «Terminó» en el tablero de recepción (o marcalo atendido en la agenda) y cobralo con la comanda (podés agregar o quitar servicios y ajustar precios).</p>
      </Formulario>
    </>}
  </section>;
}

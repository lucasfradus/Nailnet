import { AccesoDenegado, tienePermiso, type Permiso, type PermisoComision, type PermisoGasto, type PermisoReporte, type PermisoVenta, type Rol } from "@nailnet/domain";
import type { Database } from "./client.ts";
import { aHora, aLocal, formatearRangos, type Rango } from "@nailnet/domain/agenda";
import type { Universo } from "@nailnet/domain/catalogo";
import { DatosInvalidos, asignacionesActor, exigirIds, listarSedes, sedesConPermiso } from "./access.ts";
import { agendaDia } from "./agenda-dia.ts";
import { catalogoSede } from "./catalogo.ts";
import { listarClientes, obtenerCliente } from "./clientes.ts";
import { calendarioSede, listarProfesionales, obtenerProfesional } from "./profesionales.ts";

// Datos de las tools del conector MCP (D24, doc 38). Ninguna decide permisos: leen lo que ya da access.ts.

const ROLES: Record<Rol, string> = { MASTER_FRANQUICIADOR: "Master franquiciador", FRANQUICIADO: "Franquiciado", ADMIN_SEDE: "Administración de sede", RECEPCIONISTA: "Recepción", PROFESIONAL: "Profesional" };

// Qué se puede hacer en el sistema, en el lenguaje del manual. El orden es el de la operación del día.
const CAPACIDADES: readonly [Permiso | PermisoGasto | PermisoVenta | PermisoReporte | PermisoComision, string][] = [
  ["sede:leer", "Ver las sedes, el catálogo, las profesionales y la agenda"],
  ["reserva:gestionar", "Dar, mover y cancelar turnos"],
  ["caja:operar", "Abrir y cerrar la caja"],
  ["venta:registrar", "Cobrar y registrar ventas"],
  ["venta:anular", "Anular ventas"],
  ["cliente:leer", "Ver las fichas de las clientas"],
  ["cliente:editar", "Editar datos de contacto y observaciones de las clientas"],
  ["gasto:registrar", "Registrar gastos de la sede"],
  ["stock:consumir", "Registrar consumo interno de productos"],
  ["stock:gestionar", "Registrar compras, ajustes y transferencias de stock"],
  ["catalogo:precios", "Cambiar precio, duración y seña de los servicios en la sede"],
  ["catalogo:sede", "Crear servicios propios de la sede"],
  ["catalogo:administrar", "Administrar el catálogo general de servicios"],
  ["profesional:administrar", "Cargar francos, licencias, vacaciones y jornadas de las profesionales"],
  ["sede:administrar", "Cambiar datos, horarios y feriados de la sede"],
  ["reporte:leer", "Ver los reportes"],
  ["comision:leer", "Ver las comisiones de las profesionales"],
  ["comision:propia", "Ver tus propias comisiones"],
  ["incidencia:gestionar", "Revisar incidencias de pagos, emails y trabajos"],
  ["usuario:administrar", "Dar de alta personas del equipo y asignarles roles"],
];

/**
 * `mis_permisos`: rol, sedes y qué puede hacer el usuario en la organización de la conexión. Lanza
 * AccesoDenegado si la membresía ya no vale.
 */
export async function misPermisos(db: Database, usuarioId: string, organizacionId: string) {
  const actor = await asignacionesActor(db, usuarioId, organizacionId);
  const [organizacion, asignaciones, { sedes }] = await Promise.all([
    db.organizacion.findUniqueOrThrow({ where: { id: organizacionId }, select: { nombre: true } }),
    db.asignacionRol.findMany({ where: { usuarioId, organizacionId }, select: { rol: true, alcance: true, sede: { select: { nombre: true } }, franquiciado: { select: { nombre: true } } }, orderBy: { rol: "asc" } }),
    sedesConPermiso(db, usuarioId, organizacionId, "sede:leer"),
  ]);
  const roles = asignaciones.map(a => ({
    rol: ROLES[a.rol],
    alcance: a.alcance === "ORGANIZACION" ? "toda la organización" : a.alcance === "FRANQUICIADO" ? `las sedes de ${a.franquiciado?.nombre ?? "su franquiciado"}` : a.alcance === "SEDE" ? `la sede ${a.sede?.nombre ?? ""}`.trim() : "lo propio",
  }));
  const puede: string[] = [];
  const noPuede: string[] = [];
  for (const [permiso, texto] of CAPACIDADES) (actor.some(a => tienePermiso(a, permiso)) ? puede : noPuede).push(texto);
  return { organizacion: organizacion.nombre, roles, sedes: sedes.map(s => s.nombre).sort((a, b) => a.localeCompare(b, "es")), puede, noPuede };
}

// ── Tools de lectura (etapa 3) ───────────────────────────────────────────────
// Cada una llama a la función que usa el panel y la recorta a lo que le sirve a Claude: sin ids internos
// que no se puedan usar en otra tool, horas en la zona de la sede y el texto libre marcado como dato.

/** Qué permiso exige la función que llama cada tool. La tool se lista si el usuario lo tiene en algún alcance. */
export const TOOLS_LECTURA = {
  mis_sedes: "sede:leer",
  catalogo_sede: "sede:leer",
  listar_profesionales: "sede:leer",
  ver_profesional: "sede:leer",
  calendario_sede: "sede:leer",
  agenda_dia: "reserva:gestionar",
  buscar_clientas: "cliente:leer",
  ver_clienta: "cliente:leer",
} as const satisfies Record<string, Permiso>;
export type ToolLectura = keyof typeof TOOLS_LECTURA;

export async function toolsLecturaVisibles(db: Database, usuarioId: string, organizacionId: string): Promise<ToolLectura[]> {
  const actor = await asignacionesActor(db, usuarioId, organizacionId);
  return (Object.keys(TOOLS_LECTURA) as ToolLectura[]).filter(t => actor.some(a => tienePermiso(a, TOOLS_LECTURA[t])));
}

/** Texto cargado por personas (nombres de clientas aparte): recortado y entre « » para que se lea como dato. */
export function libre(t: string | null | undefined, max = 300): string | null {
  const s = t?.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return `«${s.length > max ? `${s.slice(0, max)}…` : s}»`;
}

const DIAS_TEXTO = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const semanaTexto = (semana: Partial<Record<number, Rango[]>>) =>
  Object.fromEntries([1, 2, 3, 4, 5, 6, 0].filter(d => semana[d]?.length).map(d => [DIAS_TEXTO[d]!, formatearRangos(semana[d]!)]));
const horaLocal = (d: Date, tz: string) => aHora(aLocal(d, tz).minutos);
const fechaHoraLocal = (d: Date, tz: string) => { const l = aLocal(d, tz); return `${l.fecha} ${aHora(l.minutos)}`; };

/**
 * La sede de la tool: la pedida (la función que se llama después valida el alcance) o, si el usuario tiene
 * una sola con ese permiso, esa. Con varias y sin pedido, DatosInvalidos con la lista para que Claude pregunte.
 */
export async function sedeDeLaTool(db: Database, usuarioId: string, organizacionId: string, permiso: Permiso, sedeId?: string | null) {
  const { sedes } = await sedesConPermiso(db, usuarioId, organizacionId, permiso);
  // sedesConPermiso ya trae solo sedes activas.
  const activas = sedes;
  if (sedeId) {
    const s = sedes.find(x => x.id === sedeId);
    if (!s) throw new AccesoDenegado();
    return s;
  }
  if (activas.length === 1) return activas[0]!;
  if (!activas.length) throw new AccesoDenegado();
  throw new DatosInvalidos(`Tenés varias sedes; indicá cuál (sedeId): ${activas.map(s => `${s.nombre} = ${s.id}`).join("; ")}`);
}

export async function mcpMisSedes(db: Database, usuarioId: string, organizacionId: string) {
  const sedes = await listarSedes(db, usuarioId, organizacionId);
  return sedes.map(s => ({ sedeId: s.id, nombre: s.nombre, direccion: s.direccion, whatsapp: s.whatsapp, zonaHoraria: s.timezone, franquiciado: s.franquiciado.nombre }));
}

export async function mcpCatalogoSede(db: Database, usuarioId: string, organizacionId: string, sedeId?: string | null) {
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "sede:leer", sedeId);
  const c = await catalogoSede(db, usuarioId, organizacionId, sede.id);
  return {
    sede: sede.nombre, sedeId: sede.id,
    servicios: c.servicios.filter(s => s.activo).map(s => ({
      servicioId: s.id, nombre: s.nombre, categoria: s.categoria, universo: s.universo, propioDeLaSede: s.propio,
      habilitadoEnLaSede: s.enSede?.habilitado ?? false,
      precioLista: s.enSede?.precio ?? null,
      duracionMinutos: s.enSede?.duracionMinutos ?? s.duracionBase,
      sena: s.enSede ? (s.enSede.sena ?? s.senaBase) : s.senaBase,
      reservableOnline: s.enSede?.reservableOnline ?? false,
      preciosPorMedio: s.preciosMedio.map(p => ({ medios: p.nombres, ajuste: p.ajuste, precio: p.fijo ?? p.calculado, fijo: p.fijo !== null })),
    })),
  };
}

export async function mcpListarProfesionales(db: Database, usuarioId: string, organizacionId: string, sedeId?: string | null) {
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "sede:leer", sedeId);
  const ps = await listarProfesionales(db, usuarioId, organizacionId, { sedeId: sede.id });
  return { sede: sede.nombre, profesionales: ps.map(p => ({ profesionalId: p.id, nombre: [p.nombre, p.apellido].filter(Boolean).join(" "), activa: p.activo, sedes: p.sedes.map(s => s.nombre), habilidades: p.skills })) };
}

export async function mcpVerProfesional(db: Database, usuarioId: string, organizacionId: string, profesionalId: string) {
  const p = await obtenerProfesional(db, usuarioId, organizacionId, profesionalId);
  const tz = p.sedes[0] ? (await db.sede.findUniqueOrThrow({ where: { id: p.sedes[0].sedeId }, select: { timezone: true } })).timezone : "America/Argentina/Buenos_Aires";
  return {
    profesionalId: p.id, nombre: [p.nombre, p.apellido].filter(Boolean).join(" "), activa: p.activo,
    sedes: p.sedes.map(s => ({ sede: s.nombre, activaEnLaSede: s.activo, jornada: semanaTexto(s.semana), fueraDelHorarioDeLaSede: semanaTexto(s.fueraDelHorario) })),
    otrasSedesFueraDeTuAlcance: p.otrasSedes,
    francosYAusenciasProximos: p.bloqueos.map(b => ({ bloqueoId: b.id, desde: fechaHoraLocal(b.inicio, tz), hasta: fechaHoraLocal(b.fin, tz), motivo: libre(b.motivo, 120) })),
  };
}

export async function mcpCalendarioSede(db: Database, usuarioId: string, organizacionId: string, sedeId?: string | null) {
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "sede:leer", sedeId);
  const c = await calendarioSede(db, usuarioId, organizacionId, sede.id);
  return {
    sede: sede.nombre, sedeId: sede.id,
    horario: semanaTexto(c.semana),
    feriadosYFechasEspeciales: c.excepciones.map(e => ({
      excepcionId: e.id, fecha: e.fecha, deToda: e.deOrganizacion ? "la organización" : "la sede",
      horario: e.cerrado ? "cerrado" : `${aHora(e.inicio!)}-${aHora(e.fin!)}`, motivo: libre(e.motivo, 120),
    })),
    recursos: c.recursos.filter(r => r.activo).map(r => ({ nombre: r.nombre, tipo: r.tipo })),
  };
}

const ESTADOS: Record<string, string> = { PENDIENTE_PAGO: "esperando la seña", CONFIRMADA: "confirmado", EN_SESION: "en atención", POR_COBRAR: "atendido, falta cobrar", COBRADA: "atendido y cobrado", AUSENTE: "ausente" };

export async function mcpAgendaDia(db: Database, usuarioId: string, organizacionId: string, filtro: { sedeId?: string | null; fecha: string; universo?: Universo | null }) {
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "reserva:gestionar", filtro.sedeId);
  const a = await agendaDia(db, usuarioId, organizacionId, { sedeId: sede.id, fecha: filtro.fecha, universo: filtro.universo ?? null });
  const tz = a.timezone;
  const nombreProf = new Map(a.profesionales.map(p => [p.id, p.nombre]));
  return {
    sede: sede.nombre, fecha: a.fecha, esHoy: a.esHoy,
    sedeAbierta: a.apertura.map(r => `${horaLocal(r.desde, tz)}-${horaLocal(r.hasta, tz)}`),
    profesionales: a.profesionales.map(p => ({
      nombre: p.nombre,
      jornada: p.jornada.map(r => `${horaLocal(r.desde, tz)}-${horaLocal(r.hasta, tz)}`),
      ausencias: p.ausencias.map(x => ({ desde: fechaHoraLocal(x.desde, tz), hasta: fechaHoraLocal(x.hasta, tz), motivo: libre(x.motivo, 120) })),
    })),
    turnos: a.turnos.map(t => ({
      hora: `${horaLocal(t.inicio, tz)}-${horaLocal(t.fin, tz)}`, servicio: t.servicio, profesional: nombreProf.get(t.profesionalId) ?? null,
      clienta: t.cliente ? { clienteId: t.cliente.id, nombre: [t.cliente.nombre, t.cliente.apellido].filter(Boolean).join(" ") } : null,
      estado: ESTADOS[t.estado] ?? t.estado, reservoOnline: t.canal === "ONLINE", avisos: t.avisos, notas: libre(t.notas, 200),
    })),
  };
}

export async function mcpBuscarClientas(db: Database, usuarioId: string, organizacionId: string, filtro: { sedeId?: string | null; texto: string }) {
  const cs = await listarClientes(db, usuarioId, organizacionId, { sedeId: filtro.sedeId ?? undefined, texto: filtro.texto });
  return cs.slice(0, 20).map(c => ({ clienteId: c.id, nombre: [c.nombre, c.apellido].filter(Boolean).join(" "), telefono: c.telefono, email: c.email, sedes: c.sedes }));
}

export async function mcpVerClienta(db: Database, usuarioId: string, organizacionId: string, clienteId: string) {
  exigirIds(clienteId);
  const c = await obtenerCliente(db, usuarioId, organizacionId, clienteId);
  return {
    clienteId: c.id, nombre: [c.nombre, c.apellido].filter(Boolean).join(" "), telefono: c.telefono, email: c.email,
    documento: c.documento ? `${c.tipoDocumento ?? ""} ${c.documento}`.trim() : null,
    alergias: c.alergias, alergiasDetalle: libre(c.alergiasDetalle, 300),
    sedes: c.sedes.map(s => ({ sede: s.sede, observaciones: libre(s.observaciones, 500) })),
    consentimientos: c.consentimientos.map(x => ({ titulo: x.titulo, estado: x.estado })),
    clientaDesde: c.createdAt.toISOString().slice(0, 10),
  };
}

import { AccesoDenegado, cubreSede, tienePermiso, type Permiso, type PermisoComision, type PermisoGasto, type PermisoReporte, type PermisoVenta, type Rol } from "@nailnet/domain";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { redactar } from "@nailnet/domain/secretos";
import { aHora, aLocal, aMinutos, aUtc, formatearRangos, parsearRangos, validarFecha, type Rango } from "@nailnet/domain/agenda";
import { describirExcepcion } from "@nailnet/domain/disponibilidad";
import { sumarDias, validarPeriodo } from "@nailnet/domain/gastos";
import { aCentavos, importe, type Sena, type TipoSena, type Universo } from "@nailnet/domain/catalogo";
import type { DatosCliente } from "@nailnet/domain/clientes";
import { AJUSTE_MAX, AJUSTE_MIN, aAjuste, precioConAjuste, textoAjuste } from "@nailnet/domain/medios-pago";
import { DatosInvalidos, asignacionesActor, exigirIds, listarSedes, sedesConPermiso } from "./access.ts";
import { agendaDia } from "./agenda-dia.ts";
import { catalogoSede, guardarPreciosSede, guardarServicio, guardarServicioSede } from "./catalogo.ts";
import { comisionesProfesional } from "./comisiones.ts";
import { reporteSede } from "./reportes.ts";
import { actualizarCliente, actualizarObservaciones, listarClientes, obtenerCliente } from "./clientes.ts";
import { historialCliente } from "./historial-cliente.ts";
import { redondeoSede } from "./medios-pago.ts";
import { calendarioSede, crearBloqueo, crearExcepcion, eliminarBloqueo, eliminarExcepcion, guardarHorarioProfesional, listarProfesionales, obtenerProfesional } from "./profesionales.ts";

// Datos de las tools del conector MCP (D24, doc 38). Ninguna decide permisos: leen lo que ya da access.ts.

const ROLES: Record<Rol, string> = { MASTER_FRANQUICIADOR: "Master franquiciador", FRANQUICIADO: "Franquiciado", ADMIN_SEDE: "Administración de sede", RECEPCIONISTA: "Recepción", PROFESIONAL: "Staff" };

// Qué se puede hacer en el sistema, en el lenguaje del manual. El orden es el de la operación del día.
const CAPACIDADES: readonly [Permiso | PermisoGasto | PermisoVenta | PermisoReporte | PermisoComision, string][] = [
  ["sede:leer", "Ver las sedes, el catálogo, el staff y la agenda"],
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
  ["profesional:administrar", "Cargar francos, licencias, vacaciones y jornadas del staff"],
  ["sede:administrar", "Cambiar datos, horarios y feriados de la sede"],
  ["reporte:leer", "Ver los reportes"],
  ["comision:leer", "Ver las comisiones del staff"],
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
  reservas_ingresadas: "reserva:gestionar",
  buscar_clientas: "cliente:leer",
  ver_clienta: "cliente:leer",
  reporte_sede: "reporte:leer",
  mis_comisiones: "comision:propia",
} as const satisfies Record<string, Permiso | PermisoReporte | PermisoComision>;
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
export async function sedeDeLaTool(db: Database, usuarioId: string, organizacionId: string, permiso: Permiso | PermisoReporte, sedeId?: string | null) {
  // Mismo criterio que sedesConPermiso (solo sedes activas), para cualquier familia de permisos.
  const actor = await asignacionesActor(db, usuarioId, organizacionId);
  const todas = await db.sede.findMany({ where: { organizacionId, activo: true }, select: { id: true, franquiciadoId: true, nombre: true }, orderBy: { nombre: "asc" } });
  const franquiciado = new Map(todas.map(s => [s.id, s.franquiciadoId]));
  const sedes = todas.filter(s => actor.some(a => tienePermiso(a, permiso) && cubreSede(a, s.id, id => franquiciado.get(id))));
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
      horario: e.cerrado ? "cerrado" : e.cierreParcial ? describirExcepcion(e) : `${aHora(e.inicio!)}-${aHora(e.fin!)}`, motivo: libre(e.motivo, 120),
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

const ESTADOS_RESERVA: Record<string, string> = {
  PENDIENTE_PAGO: "esperando la seña", PAGO_EN_REVISION: "seña en revisión", CONFIRMADA: "confirmada", ATENDIDA: "atendida",
  AUSENTE: "ausente", CANCELADA: "cancelada", EXPIRADA: "venció sin seña",
};
const MAX_DETALLE = 200;

/**
 * `reservas_ingresadas`: las reservas que se tomaron (se crearon) en un período, mirando el día y la hora de la
 * sede en que se cargaron, no el día del turno. Sirve para medir la captación diaria. Las reprogramaciones (la
 * reserva nueva que reemplaza a otra) y las atenciones sin turno previo («Atender ahora») se cuentan aparte: no son
 * turnos nuevos tomados. Canceladas y vencidas sin seña sí entran (se tomaron) y se informan además por separado.
 */
export async function mcpReservasIngresadas(db: Database, usuarioId: string, organizacionId: string, filtro: { sedeId?: string | null; desde: string; hasta: string }) {
  const error = validarPeriodo(filtro.desde, filtro.hasta);
  if (error) throw new DatosInvalidos(error);
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "reserva:gestionar", filtro.sedeId);
  const { timezone: tz } = await db.sede.findUniqueOrThrow({ where: { id: sede.id }, select: { timezone: true } });
  const reservas = await db.reserva.findMany({
    where: { organizacionId, sedeId: sede.id, createdAt: { gte: aUtc(filtro.desde, 0, tz), lt: aUtc(sumarDias(filtro.hasta, 1), 0, tz) } },
    orderBy: { createdAt: "asc" },
    select: {
      canal: true, estado: true, createdAt: true, clienteId: true, clienteProvisional: true, reemplazaId: true, sinTurnoPrevio: true,
      cliente: { select: { nombre: true, apellido: true } },
      items: { orderBy: { posicion: "asc" }, select: { inicio: true, servicio: { select: { nombre: true } } } },
    },
  });

  type Cuenta = { reservas: number; clientas: Set<string>; servicios: number; online: number; recepcion: number; canceladas: number; vencidasSinSena: number; reprogramaciones: number; atencionesSinTurno: number };
  const nueva = (): Cuenta => ({ reservas: 0, clientas: new Set(), servicios: 0, online: 0, recepcion: 0, canceladas: 0, vencidasSinSena: 0, reprogramaciones: 0, atencionesSinTurno: 0 });
  const total = nueva();
  const porDia = new Map<string, Cuenta>();
  for (let d = filtro.desde; d <= filtro.hasta; d = sumarDias(d, 1)) porDia.set(d, nueva());
  const paraElDia = new Map<string, number>();
  const detalle: object[] = [];

  for (const r of reservas) {
    const dia = aLocal(r.createdAt, tz).fecha;
    const cuentas = [total, porDia.get(dia)].filter((c): c is Cuenta => !!c);
    if (r.reemplazaId) { for (const c of cuentas) c.reprogramaciones++; continue; }
    if (r.sinTurnoPrevio) { for (const c of cuentas) c.atencionesSinTurno++; continue; }
    const clienta = r.clienteId ?? (r.clienteProvisional ? `provisional:${r.clienteProvisional.trim().toLowerCase()}` : null);
    for (const c of cuentas) {
      c.reservas++;
      c.servicios += r.items.length;
      if (clienta) c.clientas.add(clienta);
      if (r.canal === "ONLINE") c.online++; else c.recepcion++;
      if (r.estado === "CANCELADA") c.canceladas++;
      if (r.estado === "EXPIRADA") c.vencidasSinSena++;
    }
    const primero = r.items[0];
    const turno = primero ? aLocal(primero.inicio, tz).fecha : null;
    if (turno) paraElDia.set(turno, (paraElDia.get(turno) ?? 0) + 1);
    if (detalle.length < MAX_DETALLE) detalle.push({
      tomada: fechaHoraLocal(r.createdAt, tz),
      turno: primero ? fechaHoraLocal(primero.inicio, tz) : null,
      clienta: r.cliente ? { clienteId: r.clienteId, nombre: [r.cliente.nombre, r.cliente.apellido].filter(Boolean).join(" ") } : r.clienteProvisional ? { nombre: r.clienteProvisional } : null,
      servicios: r.items.map(i => i.servicio.nombre),
      canal: r.canal === "ONLINE" ? "online" : "recepción",
      estado: ESTADOS_RESERVA[r.estado] ?? r.estado,
    });
  }

  const resumen = ({ clientas, ...c }: Cuenta) => ({ ...c, clientasUnicas: clientas.size });
  return {
    sede: sede.nombre, desde: filtro.desde, hasta: filtro.hasta, zonaHoraria: tz,
    criterio: "Cuenta las reservas por el día y la hora de la sede en que se tomaron, no por el día del turno. «reservas» son turnos nuevos (online o en recepción), incluidas las que después se cancelaron o vencieron sin seña. Las reprogramaciones y las atenciones sin turno previo no son turnos nuevos y se cuentan aparte.",
    total: resumen(total),
    porDia: [...porDia].map(([fecha, c]) => ({ fecha, ...resumen(c) })),
    paraQueDiaSonLosTurnos: [...paraElDia].sort(([a], [b]) => a.localeCompare(b)).map(([fecha, reservas]) => ({ fecha, reservas })),
    reservas: detalle,
    ...(total.reservas > MAX_DETALLE ? { aviso: `Hay ${total.reservas} reservas; el detalle muestra las primeras ${MAX_DETALLE}. Los totales son completos.` } : {}),
  };
}

export async function mcpBuscarClientas(db: Database, usuarioId: string, organizacionId: string, filtro: { sedeId?: string | null; texto: string }) {
  const cs = await listarClientes(db, usuarioId, organizacionId, { sedeId: filtro.sedeId ?? undefined, texto: filtro.texto });
  return cs.slice(0, 20).map(c => ({ clienteId: c.id, nombre: [c.nombre, c.apellido].filter(Boolean).join(" "), telefono: c.telefono, email: c.email, sedes: c.sedes }));
}

const VISITAS_MCP = 10;
export async function mcpVerClienta(db: Database, usuarioId: string, organizacionId: string, clienteId: string) {
  exigirIds(clienteId);
  const [c, h] = await Promise.all([obtenerCliente(db, usuarioId, organizacionId, clienteId), historialCliente(db, usuarioId, organizacionId, clienteId)]);
  return {
    clienteId: c.id, nombre: [c.nombre, c.apellido].filter(Boolean).join(" "), telefono: c.telefono, email: c.email,
    documento: c.documento ? `${c.tipoDocumento ?? ""} ${c.documento}`.trim() : null,
    alergias: c.alergias, alergiasDetalle: libre(c.alergiasDetalle, 300),
    sedes: c.sedes.map(s => ({ sede: s.sede, observaciones: libre(s.observaciones, 500) })),
    consentimientos: c.consentimientos.map(x => ({ titulo: x.titulo, estado: x.estado })),
    clientaDesde: c.createdAt.toISOString().slice(0, 10),
    // Doc 65: el resumen cuenta todo; el detalle, las últimas visitas.
    historial: {
      ...h.resumen,
      ultimasVisitas: h.visitas.slice(0, VISITAS_MCP).map(v => ({
        fecha: v.fecha, sede: v.sede, servicios: v.turnos.flatMap(t => t.servicios.map(({ servicio, profesional, precio, sinCargo }) => ({ servicio, profesional, precio, sinCargo }))),
        notas: v.turnos.flatMap(t => libre(t.nota?.texto, 500) ?? []),
      })),
    },
  };
}

// ── Reportes y comisiones (etapa 5) ──────────────────────────────────────────

/** Los importes (bigint, en centavos) pasan a pesos «12345.67»; las fechas, a texto. */
export function enPesos(x: unknown): unknown {
  if (typeof x === "bigint") return importe(x);
  if (x instanceof Date) return x.toISOString();
  if (Array.isArray(x)) return x.map(enPesos);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, enPesos(v)]));
  return x;
}

export async function mcpReporteSede(db: Database, usuarioId: string, organizacionId: string, filtro: { sedeId?: string | null; desde: string; hasta: string; universo?: Universo | null }) {
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "reporte:leer", filtro.sedeId);
  const r = await reporteSede(db, usuarioId, organizacionId, { sedeId: sede.id, desde: filtro.desde, hasta: filtro.hasta, universo: filtro.universo ?? null });
  const resto: Partial<typeof r> = { ...r };
  delete resto.sede;
  return { sede: sede.nombre, importes: "en pesos", ...(enPesos(resto) as object) };
}

/** Las comisiones de la profesional conectada (su ficha vinculada al usuario). Nunca las de otra. */
export async function mcpMisComisiones(db: Database, usuarioId: string, organizacionId: string, filtro: { desde: string; hasta: string }) {
  const actor = await asignacionesActor(db, usuarioId, organizacionId);
  if (actor.some(a => tienePermiso(a, "comision:propia")) && !(await db.profesional.count({ where: { organizacionId, usuarioId } }))) {
    throw new DatosInvalidos("Tu usuario todavía no está vinculado a tu ficha del staff. Pedile a la administración de tu sede que lo vincule (manual, capítulo 15, «El acceso del staff a Mis comisiones»).");
  }
  const c = await comisionesProfesional(db, usuarioId, organizacionId, { profesionalId: null, desde: filtro.desde, hasta: filtro.hasta });
  if (!c.propia) throw new AccesoDenegado();
  return {
    profesional: c.profesional.nombre, desde: c.desde, hasta: c.hasta, importes: "en pesos",
    resumen: enPesos(c.resumen),
    servicios: c.servicios.slice(0, 200).map(s => enPesos({ fecha: s.fecha, sede: s.sede, servicio: s.servicio, clienta: s.clienta, estado: s.estado, base: s.base, porcentaje: s.porcentaje, comision: s.comision, motivo: libre(s.motivo, 200) })),
    // Doc 57: servicios que la administración corrigió a su nombre o al de otra persona.
    ...(c.correcciones.length ? { correcciones: c.correcciones.slice(0, 50).map(x => ({ corregidaEl: x.corregidaEl, fecha: x.fecha, servicio: x.servicio, clienta: x.clienta, cambio: x.suma ? `pasó a tu nombre (figuraba ${x.de})` : `pasó a ${x.a}`, motivo: libre(x.motivo, 200) })) } : {}),
    ...(c.servicios.length > 200 ? { aviso: `Hay ${c.servicios.length} servicios; se muestran los primeros 200. Pedí un período más corto para verlos todos.` } : {}),
  };
}

// ── Tools de escritura (etapa 4) ─────────────────────────────────────────────
// Las funciones del panel reemplazan el registro completo (servicio, ficha de la clienta, jornada): acá se
// lee lo actual, se cambia solo lo pedido y se guarda con la misma función, que valida permiso y audita.

/** La tool se lista si el usuario tiene alguno de estos permisos en algún alcance. */
export const TOOLS_ESCRITURA = {
  actualizar_servicio_en_sede: ["catalogo:precios"],
  preparar_cambio_precios: ["catalogo:precios"],
  confirmar_cambio_precios: ["catalogo:precios"],
  crear_servicio: ["catalogo:administrar", "catalogo:sede"],
  editar_servicio: ["catalogo:administrar", "catalogo:sede"],
  bloquear_agenda: ["profesional:administrar"],
  quitar_bloqueo: ["profesional:administrar"],
  cambiar_jornada: ["profesional:administrar"],
  cargar_feriado: ["sede:administrar"],
  quitar_feriado: ["sede:administrar"],
  actualizar_contacto_clienta: ["cliente:editar"],
  actualizar_observaciones_clienta: ["cliente:editar"],
} as const satisfies Record<string, readonly Permiso[]>;
export type ToolEscritura = keyof typeof TOOLS_ESCRITURA;

export async function toolsEscrituraVisibles(db: Database, usuarioId: string, organizacionId: string): Promise<ToolEscritura[]> {
  const actor = await asignacionesActor(db, usuarioId, organizacionId);
  return (Object.keys(TOOLS_ESCRITURA) as ToolEscritura[]).filter(t => TOOLS_ESCRITURA[t].some(p => actor.some(a => tienePermiso(a, p))));
}

const VIGENCIA_PREVIA_MS = 10 * 60_000;
const decimal = (d: { toFixed(n: number): string } | null) => (d === null ? null : d.toFixed(2));
const senaGuardada = (tipo: TipoSena | null, valor: { toFixed(n: number): string } | null): Sena =>
  tipo ? { tipo, valor: valor === null ? null : tipo === "PORCENTAJE" ? valor.toFixed(0) : valor.toFixed(2) } : null;
const textoSena = (s: Sena) => !s ? "la del servicio" : s.tipo === "NINGUNA" ? "sin seña" : s.tipo === "PORCENTAJE" ? `${s.valor} %` : `$ ${s.valor}`;

/** Seña que manda Claude: null = usar la del servicio (solo en la sede). */
export type SenaMcp = { tipo: TipoSena; valor?: string | null } | null;
const aSena = (s: SenaMcp | undefined): Sena | undefined => s === undefined ? undefined : s === null ? null : { tipo: s.tipo, valor: s.tipo === "NINGUNA" ? null : (s.valor ?? null) };

export async function mcpActualizarServicioEnSede(db: Database, usuarioId: string, organizacionId: string, entrada: {
  sedeId?: string | null; servicioId: string; precio?: string; duracionMinutos?: number | null; sena?: SenaMcp; habilitado?: boolean; reservableOnline?: boolean;
}) {
  exigirIds(entrada.servicioId);
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "catalogo:precios", entrada.sedeId);
  const actual = await db.servicioSede.findUnique({ where: { servicioId_sedeId: { servicioId: entrada.servicioId, sedeId: sede.id } } });
  const antes = { habilitado: actual?.habilitado ?? false, precio: decimal(actual?.precio ?? null), duracionMinutos: actual?.duracionMinutos ?? null, sena: senaGuardada(actual?.senaTipo ?? null, actual?.senaValor ?? null), reservableOnline: actual?.reservableOnline ?? false };
  const despues = {
    habilitado: entrada.habilitado ?? antes.habilitado,
    precio: entrada.precio ?? antes.precio,
    duracionMinutos: entrada.duracionMinutos !== undefined ? entrada.duracionMinutos : antes.duracionMinutos,
    sena: aSena(entrada.sena) !== undefined ? aSena(entrada.sena)! : antes.sena,
    reservableOnline: entrada.reservableOnline ?? antes.reservableOnline,
  };
  // Sin preciosMedio: los precios fijos por medio de pago quedan como estaban.
  await guardarServicioSede(db, usuarioId, organizacionId, sede.id, entrada.servicioId, despues);
  const servicio = await db.servicio.findUniqueOrThrow({ where: { id: entrada.servicioId }, select: { nombre: true } });
  const ver = (x: typeof antes) => ({ habilitado: x.habilitado, precio: x.precio, duracionMinutos: x.duracionMinutos ?? "la del servicio", sena: textoSena(x.sena), reservableOnline: x.reservableOnline });
  return { sede: sede.nombre, servicio: servicio.nombre, antes: ver(antes), ahora: ver(despues) };
}

async function categoriaDe(db: Database, organizacionId: string, categoria: string) {
  const porId = /^[0-9a-f-]{36}$/i.test(categoria) ? await db.categoriaServicio.findFirst({ where: { organizacionId, id: categoria }, select: { id: true, nombre: true } }) : null;
  const c = porId ?? await db.categoriaServicio.findFirst({ where: { organizacionId, nombre: { equals: categoria.trim(), mode: "insensitive" } }, select: { id: true, nombre: true } });
  if (!c) {
    const todas = await db.categoriaServicio.findMany({ where: { organizacionId }, select: { nombre: true }, orderBy: { orden: "asc" } });
    throw new DatosInvalidos(`No existe la categoría «${categoria}». Categorías: ${todas.map(x => x.nombre).join(", ")}`);
  }
  return c;
}

export async function mcpCrearServicio(db: Database, usuarioId: string, organizacionId: string, entrada: {
  alcance: "GLOBAL" | "SEDE"; sedeId?: string | null; nombre: string; categoria: string; duracionMinutos: number; descripcion?: string | null; sena?: SenaMcp;
}) {
  const sedeId = entrada.alcance === "SEDE" ? (await sedeDeLaTool(db, usuarioId, organizacionId, "catalogo:sede", entrada.sedeId)).id : null;
  const categoria = await categoriaDe(db, organizacionId, entrada.categoria);
  const sena = aSena(entrada.sena);
  const s = await guardarServicio(db, usuarioId, organizacionId, {
    categoriaId: categoria.id, nombre: entrada.nombre, descripcion: entrada.descripcion ?? null, duracionMinutos: entrada.duracionMinutos,
    bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: sena ?? null, activo: true, skillIds: [], recursos: [], consentimientos: [], sedeId,
  });
  return { servicioId: s!.id, nombre: entrada.nombre.trim(), categoria: categoria.nombre, alcance: sedeId ? "propio de la sede" : "global",
    siguientePaso: "Todavía no se ofrece en ninguna sede: falta ponerle precio y habilitarlo con actualizar_servicio_en_sede. Habilidades, cabinas y consentimientos se cargan desde el panel." };
}

export async function mcpEditarServicio(db: Database, usuarioId: string, organizacionId: string, servicioId: string, cambios: {
  nombre?: string; categoria?: string; descripcion?: string | null; duracionMinutos?: number; bufferAntesMinutos?: number; bufferDespuesMinutos?: number; sena?: SenaMcp; activo?: boolean;
}) {
  exigirIds(servicioId);
  const s = await db.servicio.findFirst({
    where: { id: servicioId, organizacionId },
    include: { skills: { select: { skillId: true } }, recursos: { select: { tipoRecursoId: true, cantidad: true } }, consentimientos: { select: { clave: true } } },
  });
  if (!s) throw new AccesoDenegado();
  const categoriaId = cambios.categoria ? (await categoriaDe(db, organizacionId, cambios.categoria)).id : s.categoriaId;
  const sena = aSena(cambios.sena);
  // Skills, recursos y consentimientos van tal cual: guardarServicio los reescribe.
  await guardarServicio(db, usuarioId, organizacionId, {
    categoriaId, nombre: cambios.nombre ?? s.nombre, descripcion: cambios.descripcion !== undefined ? cambios.descripcion : s.descripcion,
    duracionMinutos: cambios.duracionMinutos ?? s.duracionMinutos, bufferAntesMinutos: cambios.bufferAntesMinutos ?? s.bufferAntesMinutos,
    bufferDespuesMinutos: cambios.bufferDespuesMinutos ?? s.bufferDespuesMinutos, sena: sena !== undefined ? sena : senaGuardada(s.senaTipo, s.senaValor),
    activo: cambios.activo ?? s.activo, skillIds: s.skills.map(x => x.skillId), recursos: s.recursos, consentimientos: s.consentimientos.map(x => x.clave),
  }, servicioId);
  return { servicioId, cambios: Object.keys(cambios).filter(k => cambios[k as keyof typeof cambios] !== undefined) };
}

// ── Cambio masivo de precios: preparar y confirmar ──

type FiltroPrecios = { categoria?: string; universo?: Universo; servicioIds?: string[] };
type AjustePrecios = { porcentaje?: string; monto?: string };

export async function mcpPrepararCambioPrecios(db: Database, usuarioId: string, organizacionId: string, entrada: { sedeId?: string | null; filtro: FiltroPrecios; ajuste: AjustePrecios }, ahora = new Date()) {
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "catalogo:precios", entrada.sedeId);
  const { filtro, ajuste } = entrada;
  if (!filtro.categoria && !filtro.universo && !filtro.servicioIds?.length) throw new DatosInvalidos("Indicá a qué servicios aplicar el cambio: una categoría, un universo o una lista de servicios");
  if ((ajuste.porcentaje === undefined) === (ajuste.monto === undefined)) throw new DatosInvalidos("Indicá el ajuste como porcentaje o como monto, uno de los dos");
  exigirIds(...(filtro.servicioIds ?? []));
  const porcentaje = ajuste.porcentaje !== undefined ? aAjuste(ajuste.porcentaje) : null;
  if (ajuste.porcentaje !== undefined && (porcentaje === null || porcentaje === 0n || porcentaje < AJUSTE_MIN || porcentaje > AJUSTE_MAX)) throw new DatosInvalidos("Porcentaje inválido: entre −90 y +100");
  const montoTexto = ajuste.monto?.trim().replace(/^\+/, "");
  const negativo = !!montoTexto && /^[-−]/.test(montoTexto);
  const monto = montoTexto !== undefined ? aCentavos(montoTexto.replace(/^[-−]/, "")) : null;
  if (montoTexto !== undefined && (monto === null || monto === 0n)) throw new DatosInvalidos("Monto inválido");
  const categoria = filtro.categoria ? await categoriaDe(db, organizacionId, filtro.categoria) : null;
  const filas = await db.servicioSede.findMany({
    where: {
      organizacionId, sedeId: sede.id, precio: { not: null }, servicio: {
        activo: true, OR: [{ sedeId: null }, { sedeId: sede.id }],
        ...(categoria ? { categoriaId: categoria.id } : {}), ...(filtro.universo ? { categoria: { universo: filtro.universo } } : {}),
        ...(filtro.servicioIds?.length ? { id: { in: filtro.servicioIds } } : {}),
      },
    },
    select: { servicioId: true, precio: true, servicio: { select: { nombre: true } }, _count: { select: { preciosMedio: true } } },
    orderBy: { servicio: { nombre: "asc" } },
  });
  const redondeo = await redondeoSede(db, organizacionId, sede.id);
  const cambios = filas.map(f => {
    const lista = aCentavos(f.precio!.toFixed(2))!;
    const nuevo = porcentaje !== null ? precioConAjuste(lista, porcentaje, redondeo) : negativo ? lista - monto! : lista + monto!;
    return { servicioId: f.servicioId, nombre: f.servicio.nombre, anterior: importe(lista), nuevo: importe(nuevo), centavos: nuevo, fijos: f._count.preciosMedio };
  }).filter(c => c.anterior !== c.nuevo);
  if (!cambios.length) throw new DatosInvalidos("Ningún servicio con precio en la sede coincide con ese filtro, o el ajuste no cambia ningún precio");
  const invalidos = cambios.filter(c => c.centavos <= 0n);
  if (invalidos.length) throw new DatosInvalidos(`El ajuste deja en cero o negativo: ${invalidos.map(c => c.nombre).join(", ")}`);
  const descripcion = `${porcentaje !== null ? textoAjuste(porcentaje) : `${negativo ? "−" : "+"}$ ${importe(monto!)}`} en ${categoria ? `«${categoria.nombre}»` : filtro.universo ?? `${filtro.servicioIds!.length} servicios elegidos`}`;
  const previa = await db.cambioPreciosMcp.create({ data: {
    organizacionId, usuarioId, sedeId: sede.id, descripcion, createdAt: ahora, expiraEn: new Date(ahora.getTime() + VIGENCIA_PREVIA_MS),
    cambios: cambios.map(c => ({ servicioId: c.servicioId, nombre: c.nombre, anterior: c.anterior, nuevo: c.nuevo })),
  }, select: { id: true, expiraEn: true } });
  const conFijos = cambios.filter(c => c.fijos > 0).map(c => c.nombre);
  return {
    token: previa.id, sede: sede.nombre, cambio: descripcion, venceEn: "10 minutos",
    redondeo: porcentaje !== null ? `a $${redondeo.paso} ${redondeo.sentido === "ABAJO" ? "hacia abajo" : redondeo.sentido === "ARRIBA" ? "hacia arriba" : "al más cercano"}` : "sin redondeo",
    servicios: cambios.map(c => ({ servicio: c.nombre, actual: c.anterior, nuevo: c.nuevo })),
    ...(conFijos.length ? { aviso: `Estos servicios tienen precios fijos por medio de pago que no cambian: ${conFijos.join(", ")}` } : {}),
  };
}

export async function mcpConfirmarCambioPrecios(db: Database, usuarioId: string, organizacionId: string, token: string, ahora = new Date()) {
  exigirIds(token);
  const previa = await db.cambioPreciosMcp.findFirst({ where: { id: token, usuarioId, organizacionId } });
  if (!previa) throw new AccesoDenegado();
  if (previa.aplicadoEn) throw new DatosInvalidos("Ese cambio ya se aplicó");
  if (previa.expiraEn <= ahora) throw new DatosInvalidos("La vista previa venció (dura 10 minutos). Prepará el cambio de nuevo");
  const cambios = previa.cambios as { servicioId: string; nombre: string; anterior: string | null; nuevo: string }[];
  await guardarPreciosSede(db, usuarioId, organizacionId, previa.sedeId, cambios.map(c => ({ servicioId: c.servicioId, anterior: c.anterior, nuevo: c.nuevo })), async tx => {
    // Una sola vez, y sin pasarse de los 10 minutos aunque la transacción haya esperado un lock.
    const { count } = await tx.cambioPreciosMcp.updateMany({ where: { id: previa.id, aplicadoEn: null, expiraEn: { gt: ahora } }, data: { aplicadoEn: ahora } });
    if (count !== 1) throw new DatosInvalidos("Ese cambio ya se aplicó o venció");
  });
  return { aplicado: previa.descripcion, servicios: cambios.length };
}

// ── Agenda de profesionales y feriados ──

async function zonaDeProfesional(db: Database, organizacionId: string, profesionalId: string) {
  const s = await db.profesionalSede.findFirst({ where: { profesionalId, sede: { organizacionId } }, select: { sede: { select: { timezone: true } } } });
  return s?.sede.timezone ?? "America/Argentina/Buenos_Aires";
}
const FECHA_HORA = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?$/;
/** «AAAA-MM-DD» o «AAAA-MM-DD HH:MM» en la zona de la sede. Una fecha sola es el día entero (desde 00:00, hasta el día siguiente 00:00). */
function instante(texto: string, tz: string, fin: boolean): Date {
  const m = texto.trim().match(FECHA_HORA);
  if (!m || !validarFecha(m[1]!)) throw new DatosInvalidos(`Fecha inválida: «${texto}». Usá AAAA-MM-DD o AAAA-MM-DD HH:MM`);
  if (m[2]) { const min = aMinutos(m[2]); if (min === null) throw new DatosInvalidos(`Hora inválida: «${texto}»`); return aUtc(m[1]!, min, tz); }
  return aUtc(m[1]!, fin ? 1440 : 0, tz);
}

export async function mcpBloquearAgenda(db: Database, usuarioId: string, organizacionId: string, entrada: { profesionalId: string; desde: string; hasta: string; motivo?: string | null }) {
  exigirIds(entrada.profesionalId);
  const tz = await zonaDeProfesional(db, organizacionId, entrada.profesionalId);
  const inicio = instante(entrada.desde, tz, false), fin = instante(entrada.hasta, tz, true);
  const b = await crearBloqueo(db, usuarioId, organizacionId, entrada.profesionalId, { inicio, fin, motivo: entrada.motivo });
  return { bloqueoId: b.id, desde: `${aLocal(inicio, tz).fecha} ${aHora(aLocal(inicio, tz).minutos)}`, hasta: `${aLocal(fin, tz).fecha} ${aHora(aLocal(fin, tz).minutos)}` };
}

export async function mcpCambiarJornada(db: Database, usuarioId: string, organizacionId: string, entrada: { profesionalId: string; sedeId?: string | null; dias: Partial<Record<string, string>> }) {
  exigirIds(entrada.profesionalId);
  const { ids } = await sedesConPermiso(db, usuarioId, organizacionId, "profesional:administrar");
  const suyas = (await db.profesionalSede.findMany({ where: { profesionalId: entrada.profesionalId }, select: { sedeId: true } })).map(s => s.sedeId).filter(id => ids.has(id));
  const sedeId = entrada.sedeId ?? (suyas.length === 1 ? suyas[0]! : null);
  if (!sedeId) throw new DatosInvalidos(suyas.length ? "Esa persona del staff trabaja en varias de tus sedes; indicá en cuál (sedeId)" : "No tenés acceso a esa persona del staff");
  const actuales = await db.horarioProfesional.findMany({ where: { profesionalId: entrada.profesionalId, sedeId, vigenteDesde: null, vigenteHasta: null } });
  const semana: Partial<Record<number, Rango[]>> = {};
  for (const h of actuales) (semana[h.diaSemana] ??= []).push({ inicio: h.inicioMinutos, fin: h.finMinutos });
  for (const [dia, texto] of Object.entries(entrada.dias)) {
    const d = DIAS_TEXTO.indexOf(normalizarDia(dia));
    if (d < 0) throw new DatosInvalidos(`Día inválido: «${dia}»`);
    if (!texto?.trim() || /^(no trabaja|franco|libre|-)$/i.test(texto.trim())) { delete semana[d]; continue; }
    const r = parsearRangos(texto);
    if ("error" in r) throw new DatosInvalidos(`${dia}: ${r.error}`);
    semana[d] = r.rangos;
  }
  await guardarHorarioProfesional(db, usuarioId, organizacionId, entrada.profesionalId, sedeId, semana as never);
  return { jornada: semanaTexto(semana) };
}
const normalizarDia = (d: string) => d.trim().toLowerCase().replace("miercoles", "miércoles").replace("sabado", "sábado");

/**
 * Feriado de una sede. Cerrado todo el día (sin horario), parcial (`cerradoDesde` y/o `cerradoHasta`:
 * tramo cerrado que se resta del horario normal, doc 15) o con un horario especial de apertura.
 */
export async function mcpCargarFeriado(db: Database, usuarioId: string, organizacionId: string, entrada: { sedeId?: string | null; fecha: string; horario?: string | null; cerradoDesde?: string | null; cerradoHasta?: string | null; motivo?: string | null }) {
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "sede:administrar", entrada.sedeId);
  const desde = entrada.cerradoDesde?.trim(), hasta = entrada.cerradoHasta?.trim();
  const conHorario = !!entrada.horario?.trim() && !/^cerrad[oa]$/i.test(entrada.horario.trim());
  let rango: Rango | null = null;
  let cierreParcial = false;
  if (desde || hasta) {
    if (conHorario) throw new DatosInvalidos("Indicá un horario especial o un cierre parcial, no los dos");
    const inicio = desde ? aMinutos(desde) : 0, fin = hasta ? aMinutos(hasta) : 1440;
    if (inicio === null || fin === null) throw new DatosInvalidos("Hora inválida: usá HH:MM");
    rango = { inicio, fin };
    cierreParcial = true;
  } else if (conHorario) {
    const r = parsearRangos(entrada.horario!);
    if ("error" in r) throw new DatosInvalidos(r.error);
    if (r.rangos.length !== 1) throw new DatosInvalidos("Un solo horario de apertura para la fecha especial (por ejemplo 10:00-14:00)");
    rango = r.rangos[0]!;
  }
  const e = await crearExcepcion(db, usuarioId, organizacionId, { sedeId: sede.id, fecha: entrada.fecha, rango, cierreParcial, motivo: entrada.motivo });
  return { excepcionId: e.id, sede: sede.nombre, fecha: entrada.fecha, horario: cierreParcial ? describirExcepcion({ cerrado: false, inicio: rango!.inicio, fin: rango!.fin, cierreParcial }) : rango ? formatearRangos([rango]) : "cerrado" };
}

export async function mcpQuitarFeriado(db: Database, usuarioId: string, organizacionId: string, excepcionId: string) {
  exigirIds(excepcionId);
  const e = await db.excepcionHorario.findFirst({ where: { id: excepcionId, organizacionId }, select: { sedeId: true } });
  // Desde Claude solo las de una sede: las de toda la organización se manejan en el panel.
  if (!e) throw new AccesoDenegado();
  if (!e.sedeId) throw new DatosInvalidos("Esa fecha especial es de toda la organización: se quita desde el panel");
  await eliminarExcepcion(db, usuarioId, organizacionId, excepcionId);
  return { quitado: true };
}

export async function mcpQuitarBloqueo(db: Database, usuarioId: string, organizacionId: string, bloqueoId: string) {
  await eliminarBloqueo(db, usuarioId, organizacionId, bloqueoId);
  return { quitado: true };
}

// ── Clientas ──

export async function mcpActualizarContactoClienta(db: Database, usuarioId: string, organizacionId: string, clienteId: string, cambios: Partial<DatosCliente>) {
  exigirIds(clienteId);
  const c = await db.cliente.findFirst({ where: { id: clienteId, organizacionId }, select: { nombre: true, apellido: true, email: true, telefono: true, sexo: true, tipoDocumento: true, documento: true } });
  if (!c) throw new AccesoDenegado();
  const datos: DatosCliente = { ...c, ...Object.fromEntries(Object.entries(cambios).filter(([, v]) => v !== undefined)) } as DatosCliente;
  await actualizarCliente(db, usuarioId, organizacionId, clienteId, datos);
  return { clienteId, cambios: Object.keys(cambios).filter(k => cambios[k as keyof DatosCliente] !== undefined) };
}

export async function mcpActualizarObservacionesClienta(db: Database, usuarioId: string, organizacionId: string, entrada: { clienteId: string; sedeId?: string | null; texto: string; modo: "AGREGAR" | "REEMPLAZAR" }) {
  exigirIds(entrada.clienteId);
  const sede = await sedeDeLaTool(db, usuarioId, organizacionId, "cliente:editar", entrada.sedeId);
  const actual = await db.clienteSede.findFirst({ where: { clienteId: entrada.clienteId, sedeId: sede.id, organizacionId }, select: { observaciones: true } });
  if (!actual) throw new AccesoDenegado();
  const texto = entrada.modo === "AGREGAR" && actual.observaciones?.trim() ? `${actual.observaciones.trim()}\n${entrada.texto.trim()}` : entrada.texto;
  if (texto.trim().length > 2000) throw new DatosInvalidos("Las observaciones no pueden superar 2000 caracteres");
  await actualizarObservaciones(db, usuarioId, organizacionId, entrada.clienteId, sede.id, texto);
  return { sede: sede.nombre, observaciones: libre(texto, 2000) };
}

// ── Página «Asistente (Claude)» del panel ────────────────────────────────────
// Qué le puede pedir cada usuario a Claude sale de las mismas tools que se le listan: cada tool cae en un
// grupo y el grupo se muestra si el usuario ve alguna de sus tools. Así la página no se desactualiza: una
// tool nueva sin grupo hace fallar la prueba de mcp-lectura.test.ts.

type ToolMcp = ToolLectura | ToolEscritura;
/** `soloSiLoVe`: lo propio de un rol (las comisiones del staff); a los demás no se les lista como algo que no pueden. */
type GrupoAsistente = { texto: string; ejemplo: string; escritura: boolean; tools: readonly ToolMcp[]; soloSiLoVe?: true };

export const GRUPOS_ASISTENTE: readonly GrupoAsistente[] = [
  { texto: "Explicarte cómo se hace algo en el sistema, con el manual y la sección donde está", ejemplo: "Llega una clienta sin turno y no hay nadie libre, ¿qué hago?", escritura: false, tools: [] },
  { texto: "Consultar el catálogo y los precios de la sede, el staff con sus jornadas y francos, y los feriados", ejemplo: "¿Cuánto sale el kapping en la sede y cuánto dura?", escritura: false, tools: ["mis_sedes", "catalogo_sede", "listar_profesionales", "ver_profesional", "calendario_sede"] },
  { texto: "Ver la agenda de un día", ejemplo: "¿Quién tiene lugar mañana a la tarde?", escritura: false, tools: ["agenda_dia"] },
  { texto: "Contar las reservas que entraron cada día, online y en recepción", ejemplo: "¿Cuántas reservas entraron hoy, sin importar para qué día son?", escritura: false, tools: ["reservas_ingresadas"] },
  { texto: "Buscar clientas y leer su ficha", ejemplo: "¿Qué se hizo Laura Gómez la última vez y con quién?", escritura: false, tools: ["buscar_clientas", "ver_clienta"] },
  { texto: "Ver el reporte de la sede", ejemplo: "¿Cuánto vendimos en noviembre y qué servicio se pidió más?", escritura: false, tools: ["reporte_sede"] },
  { texto: "Ver tus propias comisiones", ejemplo: "¿Cuánto llevo de comisiones este mes?", escritura: false, tools: ["mis_comisiones"], soloSiLoVe: true },
  { texto: "Cambiar el precio, la duración o la seña de un servicio en la sede", ejemplo: "Pasá el esmaltado semipermanente a $ 18.000", escritura: true, tools: ["actualizar_servicio_en_sede"] },
  { texto: "Aumentar varios precios juntos: primero te muestra la lista y después confirmás", ejemplo: "Subí 10 % todos los servicios de pies", escritura: true, tools: ["preparar_cambio_precios", "confirmar_cambio_precios"] },
  { texto: "Crear y editar servicios del catálogo", ejemplo: "Creá un servicio «Retiro de kapping» de 30 minutos", escritura: true, tools: ["crear_servicio", "editar_servicio"] },
  { texto: "Cargar francos, licencias y vacaciones del staff y cambiar sus jornadas", ejemplo: "Cargale vacaciones a Ana del 2 al 9 de enero", escritura: true, tools: ["bloquear_agenda", "quitar_bloqueo", "cambiar_jornada"] },
  { texto: "Cargar y quitar feriados de la sede", ejemplo: "El 24 de diciembre cerramos a las 15", escritura: true, tools: ["cargar_feriado", "quitar_feriado"] },
  { texto: "Corregir el teléfono o el email de una clienta y anotar en sus observaciones", ejemplo: "Anotá en la ficha de Laura Gómez que prefiere turnos a la mañana", escritura: true, tools: ["actualizar_contacto_clienta", "actualizar_observaciones_clienta"] },
];

/** Lo que queda afuera a propósito, para todos los roles (doc 38, «Fuera de alcance»). */
export const FUERA_DEL_ASISTENTE: readonly string[] = [
  "Cobrar, tocar la caja o mover dinero: ventas, señas, gift cards, facturas, gastos y comisiones",
  "Dar, mover o cancelar turnos",
  "Registrar movimientos de stock",
  "Dar de alta usuarios ni cambiar roles",
  "Cambiar alergias ni consentimientos de las clientas",
];

/**
 * Qué puede hacer Claude con la conexión de este usuario en la organización y qué no: lo que su rol no
 * alcanza y lo que no hace nadie. Lanza AccesoDenegado si la membresía ya no vale.
 */
export async function capacidadesAsistente(db: Database, usuarioId: string, organizacionId: string) {
  const [lectura, escritura] = await Promise.all([toolsLecturaVisibles(db, usuarioId, organizacionId), toolsEscrituraVisibles(db, usuarioId, organizacionId)]);
  const visibles = new Set<ToolMcp>([...lectura, ...escritura]);
  const ve = (g: GrupoAsistente) => !g.tools.length || g.tools.some(t => visibles.has(t));
  const puede = GRUPOS_ASISTENTE.filter(ve);
  return {
    puede: puede.map(g => g.texto),
    // Hasta 6 preguntas: primero consultas, después cambios, para que haya de los dos.
    ejemplos: [...puede.filter(g => !g.escritura).slice(0, 4), ...puede.filter(g => g.escritura).slice(0, 2)].map(g => g.ejemplo),
    cambia: puede.some(g => g.escritura),
    noPuedeTuRol: GRUPOS_ASISTENTE.filter(g => !ve(g) && !g.soloSiLoVe).map(g => g.texto),
    noPuedeNadie: FUERA_DEL_ASISTENTE,
  };
}

// ── Bitácora de llamadas (doc 38) ────────────────────────────────────────────

export type ResultadoLlamada = "OK" | "RECHAZADA" | "INVALIDA" | "ERROR";

/**
 * Argumentos con datos personales, por tool: quedan como «[dato personal]» (la clave sí, para saber qué se mandó).
 * Mismo criterio que la auditoría (doc 12): de una clienta se guardan ids, no su contacto ni sus notas; de un
 * bloqueo de agenda, no el motivo (puede ser de salud). Los ids y el resto de los argumentos se guardan tal cual.
 */
export const ARGUMENTOS_PERSONALES: Record<string, readonly string[]> = {
  buscar_clientas: ["texto"],
  actualizar_contacto_clienta: ["nombre", "apellido", "email", "telefono", "documento"],
  actualizar_observaciones_clienta: ["texto"],
  bloquear_agenda: ["motivo"],
};
const DATO_PERSONAL = "[dato personal]";

function enmascarar(herramienta: string, argumentos: unknown): Prisma.InputJsonValue {
  const limpio = redactar(JSON.parse(JSON.stringify(argumentos ?? {})) as Prisma.InputJsonValue);
  const claves = ARGUMENTOS_PERSONALES[herramienta];
  if (!claves || typeof limpio !== "object" || limpio === null || Array.isArray(limpio)) return limpio;
  return Object.fromEntries(Object.entries(limpio).map(([k, v]) => [k, claves.includes(k) && v !== null && v !== "" ? DATO_PERSONAL : v])) as Prisma.InputJsonValue;
}

/**
 * Una fila por cada llamada a una tool del conector, de lectura o de escritura, salga bien o no. La escribe el
 * servidor MCP después de correr la tool; los cambios en sí siguen auditados en AuditLog con origen MCP.
 * Los argumentos pasan por la misma redacción de secretos que la auditoría y se enmascaran los datos personales.
 */
export async function registrarLlamadaMcp(db: Database, acceso: { usuarioId: string; organizacionId: string; clienteId: string; familia: string }, llamada: {
  herramienta: string; argumentos: unknown; resultado: ResultadoLlamada; detalle?: string | null; caracteres: number; duracionMs: number;
}) {
  const argumentos = enmascarar(llamada.herramienta, llamada.argumentos);
  await db.llamadaMcp.create({ data: {
    organizacionId: acceso.organizacionId, usuarioId: acceso.usuarioId, clienteId: acceso.clienteId, familia: acceso.familia,
    herramienta: llamada.herramienta.slice(0, 100), argumentos, resultado: llamada.resultado,
    detalle: llamada.detalle?.slice(0, 500) || null, caracteres: Math.max(0, Math.round(llamada.caracteres)), duracionMs: Math.max(0, Math.round(llamada.duracionMs)),
  } });
}

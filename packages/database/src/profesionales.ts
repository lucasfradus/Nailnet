import { AccesoDenegado, tienePermiso, type Permiso } from "@nailnet/domain";
import { aHora, aLocal, diaSemana, formatearRangos, fueraDe, parsearRangos, solapan, validarFecha, vigenciasSeCruzan, type Rango } from "@nailnet/domain/agenda";
import { esPuesto, puestoAtiende, type CampoLegajo, type Puesto } from "@nailnet/domain/personal";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, diferencias, exigirIds, sedesConPermiso } from "./access.ts";
import { reservaActiva } from "./disponibilidad.ts";
import { guardarLegajoEn } from "./legajo-staff.ts";
import { borrarImagenHuerfana, insertarImagen, procesarImagen } from "./imagenes.ts";

type Tx = Prisma.TransactionClient;
export type Semana = Partial<Record<0 | 1 | 2 | 3 | 4 | 5 | 6, Rango[]>>;
const DIAS = [0, 1, 2, 3, 4, 5, 6] as const;
const fechaDb = (f: string | null) => (f === null ? null : new Date(`${f}T00:00:00Z`));
const fechaTexto = (d: Date | null) => (d === null ? null : d.toISOString().slice(0, 10));

function nombre(valor: string, campo = "Nombre") {
  const n = valor.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!n || n.length > 80) throw new DatosInvalidos(`${campo} inválido`);
  return n;
}
/** «09:00-13:00, 14:00-20:00» por día → Semana validada. */
export function semanaDesdeTextos(textos: Partial<Record<number, string>>): Semana {
  const semana: Semana = {};
  for (const d of DIAS) {
    const r = parsearRangos(textos[d] ?? "");
    if ("error" in r) throw new DatosInvalidos(`${["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"][d]}: ${r.error}`);
    if (r.rangos.length) semana[d] = r.rangos;
  }
  return semana;
}
function filasSemana(semana: Semana) {
  return DIAS.flatMap(d => (semana[d] ?? []).map(r => ({ diaSemana: d, inicioMinutos: r.inicio, finMinutos: r.fin })));
}
function agruparSemana(filas: { diaSemana: number; inicioMinutos: number; finMinutos: number }[]): Semana {
  const s: Semana = {};
  for (const f of filas) (s[f.diaSemana as 0] ??= []).push({ inicio: f.inicioMinutos, fin: f.finMinutos });
  for (const d of DIAS) s[d]?.sort((a, b) => a.inicio - b.inicio);
  return s;
}
const NOMBRE_DIA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
/** La semana legible para la auditoría: los 7 días, «no trabaja» si no hay tramos. */
function jornadaTexto(semana: Semana): Record<string, string> {
  const ordenada = agruparSemana(filasSemana(semana));
  return Object.fromEntries([1, 2, 3, 4, 5, 6, 0].map(d => [NOMBRE_DIA[d]!, ordenada[d as 0]?.length ? formatearRangos(ordenada[d as 0]!) : "no trabaja"]));
}

// Serializa cambios de agenda de un profesional con el mismo lock de fila que usan las retenciones
// de turnos (reservas.ts): jornadas, ausencias y reservas no se pisan entre sí.
async function bloquearProfesional(tx: Tx, profesionalId: string) {
  exigirIds(profesionalId);
  await tx.$queryRaw`SELECT id FROM "Profesional" WHERE id = ${profesionalId}::uuid FOR UPDATE`;
}

/**
 * Un profesional se administra desde cualquiera de sus sedes dentro del alcance del actor
 * (o desde el alcance organizacional). Sus datos son de la organización: no hay copia por sede.
 */
async function contextoProfesional(db: Database | Tx, actorId: string, organizacionId: string, profesionalId: string, permiso: Permiso) {
  exigirIds(profesionalId);
  const r = await sedesConPermiso(db, actorId, organizacionId, permiso);
  const prof = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, include: { sedes: true } });
  if (!prof) throw new AccesoDenegado();
  const visibles = prof.sedes.filter(s => r.ids.has(s.sedeId));
  if (!visibles.length && !r.organizacional) throw new AccesoDenegado();
  return { ...r, prof, visibles };
}

export async function listarProfesionales(db: Database, actorId: string, organizacionId: string, filtro: { sedeId?: string } = {}) {
  exigirIds(filtro.sedeId);
  const { ids, sedes, organizacional } = await sedesConPermiso(db, actorId, organizacionId, "sede:leer");
  if (!ids.size) throw new AccesoDenegado();
  if (filtro.sedeId && !ids.has(filtro.sedeId)) throw new AccesoDenegado();
  const alcance = filtro.sedeId ? [filtro.sedeId] : [...ids];
  const profesionales = await db.profesional.findMany({
    where: { organizacionId, ...(organizacional && !filtro.sedeId ? {} : { sedes: { some: { sedeId: { in: alcance } } } }) },
    include: { sedes: { where: { sedeId: { in: [...ids] } } }, skills: { include: { skill: true } }, _count: { select: { servicios: true } } },
    orderBy: [{ activo: "desc" }, { nombre: "asc" }],
  });
  const nombres = new Map(sedes.map(s => [s.id, s.nombre]));
  return profesionales.map(p => ({
    id: p.id, nombre: p.nombre, apellido: p.apellido, activo: p.activo, atiendeTurnos: p.atiendeTurnos, fotoId: p.fotoId,
    puesto: p.puesto, conUsuario: !!p.usuarioId, servicios: p._count.servicios,
    sedes: p.sedes.map(s => ({ nombre: nombres.get(s.sedeId)!, activo: s.activo })),
    skills: p.skills.map(s => s.skill.nombre),
  }));
}

const puestoValido = (v: string | null | undefined): Puesto | null => {
  if (!v) return null;
  if (!esPuesto(v)) throw new DatosInvalidos("Elegí el puesto");
  return v;
};

/** Sin `atiendeTurnos`, lo decide el puesto (limpieza, recepción y administración no atienden); sin puesto, atiende. */
export async function crearProfesional(db: Database, actorId: string, organizacionId: string, sedeId: string, datos: { nombre: string; apellido?: string | null; puesto?: string | null; atiendeTurnos?: boolean; legajo?: Partial<Record<CampoLegajo, unknown>> }) {
  exigirIds(sedeId);
  const puesto = puestoValido(datos.puesto), atiendeTurnos = datos.atiendeTurnos ?? (puesto ? puestoAtiende(puesto) : true);
  const n = nombre(datos.nombre), a = datos.apellido?.trim() ? nombre(datos.apellido, "Apellido") : null;
  return db.$transaction(async tx => {
    const { ids } = await sedesConPermiso(tx, actorId, organizacionId, "profesional:administrar");
    if (!ids.has(sedeId)) throw new AccesoDenegado();
    const p = await tx.profesional.create({ data: { organizacionId, nombre: n, apellido: a, puesto, atiendeTurnos, sedes: { create: { sedeId } } }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, "profesional.crear", "Profesional", p.id, { sedeId, ...(puesto ? { puesto, atiendeTurnos } : {}) });
    if (datos.legajo) await guardarLegajoEn(tx, actorId, organizacionId, p.id, datos.legajo);
    return p;
  });
}

export async function obtenerProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string) {
  const { prof, visibles, sedes } = await contextoProfesional(db, actorId, organizacionId, profesionalId, "sede:leer");
  const admin = await sedesConPermiso(db, actorId, organizacionId, "profesional:administrar");
  const [skills, servicios, horarios, bloqueos, horariosSede] = await Promise.all([
    db.profesionalSkill.findMany({ where: { profesionalId }, select: { skillId: true } }),
    db.profesionalServicio.findMany({ where: { profesionalId }, select: { servicioId: true } }),
    db.horarioProfesional.findMany({ where: { profesionalId, sedeId: { in: visibles.map(v => v.sedeId) } }, orderBy: [{ diaSemana: "asc" }, { inicioMinutos: "asc" }] }),
    db.bloqueoAgenda.findMany({ where: { profesionalId, fin: { gt: new Date() } }, orderBy: { inicio: "asc" }, take: 50 }),
    db.horarioSede.findMany({ where: { sedeId: { in: visibles.map(v => v.sedeId) }, vigenteDesde: null, vigenteHasta: null } }),
  ]);
  const nombres = new Map(sedes.map(s => [s.id, s.nombre]));
  const editable = visibles.some(v => admin.ids.has(v.sedeId)) || admin.organizacional;
  return {
    id: prof.id, nombre: prof.nombre, apellido: prof.apellido, activo: prof.activo, atiendeTurnos: prof.atiendeTurnos, puesto: prof.puesto, fotoId: prof.fotoId, editable,
    // Las sedes de otros alcances no se nombran: solo se informa que existen.
    otrasSedes: prof.sedes.length - visibles.length,
    sedes: visibles.map(v => {
      const semana = agruparSemana(horarios.filter(h => h.sedeId === v.sedeId && h.vigenteDesde === null && h.vigenteHasta === null));
      const sede = agruparSemana(horariosSede.filter(h => h.sedeId === v.sedeId));
      // Tramos de la jornada en los que la sede está cerrada: no se van a ofrecer como turnos.
      const fueraDelHorario: Semana = {};
      for (const d of DIAS) { const f = fueraDe(semana[d] ?? [], sede[d] ?? []); if (f.length) fueraDelHorario[d] = f; }
      return { sedeId: v.sedeId, nombre: nombres.get(v.sedeId)!, activo: v.activo, editable: admin.ids.has(v.sedeId), semana, fueraDelHorario };
    }),
    skillIds: skills.map(s => s.skillId), servicioIds: servicios.map(s => s.servicioId),
    bloqueos: bloqueos.map(b => ({ id: b.id, inicio: b.inicio, fin: b.fin, motivo: b.motivo })),
  };
}

/**
 * `atiendeTurnos: false` (doc 42): staff que no atiende clientas, como la administración. Sale de la agenda,
 * la grilla, el tablero y el portal, y el motor no le ofrece turnos. No se marca con turnos por delante:
 * primero se pasan a otra persona. Sin el dato, queda como está.
 */
export async function actualizarProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string, datos: { nombre: string; apellido?: string | null; activo: boolean; atiendeTurnos?: boolean; /** Sin el dato, queda como está. */ puesto?: string | null }, ahora = new Date()) {
  const n = nombre(datos.nombre), a = datos.apellido?.trim() ? nombre(datos.apellido, "Apellido") : null;
  await db.$transaction(async tx => {
    const { prof } = await contextoProfesional(tx, actorId, organizacionId, profesionalId, "profesional:administrar");
    const atiende = datos.atiendeTurnos ?? prof.atiendeTurnos;
    const puesto = datos.puesto === undefined ? prof.puesto : puestoValido(datos.puesto);
    if (!atiende && prof.atiendeTurnos) {
      // Mismo lock que toman los turnos: nadie le reserva uno mientras se marca.
      await bloquearProfesional(tx, profesionalId);
      const pendientes = await tx.reservaItem.count({ where: { organizacionId, profesionalId, terminadoEn: null, ocupaHasta: { gt: ahora }, reserva: { AND: [reservaActiva(ahora), { estado: { notIn: ["ATENDIDA", "AUSENTE"] } }] } } });
      if (pendientes) throw new DatosInvalidos(`Tiene ${pendientes === 1 ? "un turno" : `${pendientes} turnos`} por delante: pasalos a otra persona del staff antes de marcar que no atiende turnos`);
    }
    await tx.profesional.update({ where: { id: profesionalId }, data: { nombre: n, apellido: a, activo: datos.activo, atiendeTurnos: atiende, puesto } });
    await auditar(tx, organizacionId, actorId, "profesional.actualizar", "Profesional", profesionalId, { activo: datos.activo, ...(atiende !== prof.atiendeTurnos ? { atiendeTurnos: atiende } : {}), ...(puesto !== prof.puesto ? { puesto } : {}) });
  });
}

/** Reemplaza (o quita, con null) la foto pública. Se procesa antes de abrir la transacción. */
export async function guardarFotoProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string, archivo: Uint8Array | null) {
  const foto = archivo ? await procesarImagen(archivo, "RETRATO") : null;
  await db.$transaction(async tx => {
    const { prof } = await contextoProfesional(tx, actorId, organizacionId, profesionalId, "profesional:administrar");
    const fotoId = foto ? await insertarImagen(tx, organizacionId, actorId, foto) : null;
    await tx.profesional.update({ where: { id: profesionalId }, data: { fotoId } });
    await borrarImagenHuerfana(tx, prof.fotoId);
    await auditar(tx, organizacionId, actorId, foto ? "profesional.foto" : "profesional.foto.quitar", "Profesional", profesionalId, fotoId ? { fotoId } : undefined);
  });
}

/** Vincular a otra sede exige administrar al profesional y también la sede destino. */
export async function vincularSede(db: Database, actorId: string, organizacionId: string, profesionalId: string, sedeId: string, activo: boolean) {
  exigirIds(sedeId);
  await db.$transaction(async tx => {
    await bloquearProfesional(tx, profesionalId);
    const { ids } = await contextoProfesional(tx, actorId, organizacionId, profesionalId, "profesional:administrar");
    if (!ids.has(sedeId)) throw new AccesoDenegado();
    await tx.profesionalSede.upsert({ where: { profesionalId_sedeId: { profesionalId, sedeId } }, create: { organizacionId, profesionalId, sedeId, activo }, update: { activo } });
    await auditar(tx, organizacionId, actorId, activo ? "profesional.sede.activar" : "profesional.sede.desactivar", "Profesional", profesionalId, { sedeId });
  });
}

/**
 * Skills y servicios habilitados son atributos del profesional en toda la organización. Servicios propios
 * de una sede (D23): solo de sedes del profesional que el actor administra; los propios de sedes fuera de
 * su alcance no se ven en la pantalla, así que se conservan como estaban.
 */
export async function guardarHabilidades(db: Database, actorId: string, organizacionId: string, profesionalId: string, datos: { skillIds: string[]; servicioIds: string[]; /** Servicios que mostraba la pantalla (doc 59): los demás quedan como estaban. Sin el dato, se reemplazan todos. */ vistos?: string[] }) {
  const servicioIds = [...new Set(datos.servicioIds)];
  exigirIds(...datos.skillIds, ...servicioIds, ...datos.vistos ?? []);
  try {
    await db.$transaction(async tx => {
      const ctx = await contextoProfesional(tx, actorId, organizacionId, profesionalId, "profesional:administrar");
      const administra = (sedeId: string) => ctx.organizacional || ctx.ids.has(sedeId);
      const propios = await tx.servicio.findMany({ where: { organizacionId, id: { in: servicioIds }, sedeId: { not: null } }, select: { sedeId: true } });
      if (propios.some(s => !administra(s.sedeId!) || !ctx.prof.sedes.some(p => p.sedeId === s.sedeId))) throw new AccesoDenegado();
      const ajenos = await tx.profesionalServicio.findMany({ where: { profesionalId, servicio: { sedeId: { not: null } } }, select: { servicioId: true, servicio: { select: { sedeId: true } } } });
      const conservar = ajenos.filter(a => !administra(a.servicio.sedeId!)).map(a => a.servicioId);
      await tx.profesionalSkill.deleteMany({ where: { profesionalId } });
      await tx.profesionalServicio.deleteMany({ where: { profesionalId, servicioId: { notIn: conservar, ...(datos.vistos ? { in: [...datos.vistos, ...servicioIds] } : {}) } } });
      await tx.profesionalSkill.createMany({ data: [...new Set(datos.skillIds)].map(skillId => ({ organizacionId, profesionalId, skillId })) });
      await tx.profesionalServicio.createMany({ data: servicioIds.filter(id => !conservar.includes(id)).map(servicioId => ({ organizacionId, profesionalId, servicioId })) });
      await auditar(tx, organizacionId, actorId, "profesional.habilidades", "Profesional", profesionalId, { skills: datos.skillIds.length, servicios: datos.servicioIds.length });
    });
  } catch (e) {
    // FK compuestas: una skill o un servicio de otra organización no existen para esta.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new AccesoDenegado();
    throw e;
  }
}

/**
 * Reemplaza la jornada semanal del profesional en una sede. Rechaza superposiciones con su jornada
 * en otra sede: el profesional no puede estar en dos lugares a la vez. Cambios que afecten turnos
 * tomados se validarán contra reservas cuando existan (C04/R01).
 */
export async function guardarHorarioProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string, sedeId: string, semana: Semana) {
  exigirIds(sedeId);
  await db.$transaction(async tx => {
    await bloquearProfesional(tx, profesionalId);
    const { ids, prof } = await contextoProfesional(tx, actorId, organizacionId, profesionalId, "profesional:administrar");
    if (!ids.has(sedeId)) throw new AccesoDenegado();
    if (!prof.sedes.some(s => s.sedeId === sedeId)) throw new DatosInvalidos("Primero vinculá a esta persona con la sede");
    const otras = await tx.horarioProfesional.findMany({ where: { profesionalId, sedeId: { not: sedeId } }, include: { sede: { select: { nombre: true } } } });
    for (const fila of filasSemana(semana)) {
      const choque = otras.find(o => o.diaSemana === fila.diaSemana && solapan({ inicio: o.inicioMinutos, fin: o.finMinutos }, { inicio: fila.inicioMinutos, fin: fila.finMinutos })
        && vigenciasSeCruzan(null, null, fechaTexto(o.vigenteDesde), fechaTexto(o.vigenteHasta)));
      if (choque) throw new DatosInvalidos(`Se superpone con su jornada en ${ids.has(choque.sedeId) ? choque.sede.nombre : "otra sede"}`);
    }
    await exigirSinTurnosAfectados(tx, { profesionalId, reserva: { sedeId } }, i => !dentroDeSemana(semana, i.ocupaDesde, i.ocupaHasta, i.tz));
    const previas = await tx.horarioProfesional.findMany({ where: { profesionalId, sedeId, vigenteDesde: null, vigenteHasta: null }, select: { diaSemana: true, inicioMinutos: true, finMinutos: true } });
    await tx.horarioProfesional.deleteMany({ where: { profesionalId, sedeId, vigenteDesde: null, vigenteHasta: null } });
    await tx.horarioProfesional.createMany({ data: filasSemana(semana).map(f => ({ organizacionId, profesionalId, sedeId, ...f })) });
    await auditar(tx, organizacionId, actorId, "profesional.horario", "Profesional", profesionalId, { sedeId, cambios: diferencias(jornadaTexto(agruparSemana(previas)), jornadaTexto(semana)) });
  });
}

const DIA_MS = 86_400_000;
/** Ausencia en instantes UTC: vale para todas las sedes del profesional. */
export async function crearBloqueo(db: Database, actorId: string, organizacionId: string, profesionalId: string, datos: { inicio: Date; fin: Date; motivo?: string | null }) {
  if (Number.isNaN(datos.inicio.getTime()) || Number.isNaN(datos.fin.getTime()) || datos.fin <= datos.inicio) throw new DatosInvalidos("El bloqueo debe terminar después de empezar");
  if (datos.fin.getTime() - datos.inicio.getTime() > 366 * DIA_MS) throw new DatosInvalidos("Un bloqueo no puede superar un año");
  return db.$transaction(async tx => {
    await bloquearProfesional(tx, profesionalId);
    await contextoProfesional(tx, actorId, organizacionId, profesionalId, "profesional:administrar");
    // Idempotente por contenido (doc 38): el mismo bloqueo otra vez (p. ej. un reintento) devuelve el que ya existe.
    const igual = await tx.bloqueoAgenda.findFirst({ where: { organizacionId, profesionalId, inicio: datos.inicio, fin: datos.fin }, select: { id: true } });
    if (igual) return igual;
    await exigirSinTurnosAfectados(tx, { profesionalId, ocupaDesde: { lt: datos.fin }, ocupaHasta: { gt: datos.inicio } }, () => true);
    const b = await tx.bloqueoAgenda.create({ data: { organizacionId, profesionalId, inicio: datos.inicio, fin: datos.fin, motivo: datos.motivo?.trim().slice(0, 200) || null, creadoPor: actorId }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, "profesional.bloqueo.crear", "Profesional", profesionalId, { bloqueoId: b.id, inicio: datos.inicio.toISOString(), fin: datos.fin.toISOString() });
    return b;
  });
}
export async function eliminarBloqueo(db: Database, actorId: string, organizacionId: string, bloqueoId: string) {
  exigirIds(bloqueoId);
  await db.$transaction(async tx => {
    const b = await tx.bloqueoAgenda.findFirst({ where: { id: bloqueoId, organizacionId } });
    if (!b) throw new AccesoDenegado();
    await bloquearProfesional(tx, b.profesionalId);
    await contextoProfesional(tx, actorId, organizacionId, b.profesionalId, "profesional:administrar");
    await tx.bloqueoAgenda.delete({ where: { id: b.id } });
    await auditar(tx, organizacionId, actorId, "profesional.bloqueo.eliminar", "Profesional", b.profesionalId, { bloqueoId, inicio: b.inicio.toISOString(), fin: b.fin.toISOString() });
  });
}

// ─── Calendario de sede y recursos ────────────────────────────────────────────

async function exigirSede(db: Database | Tx, actorId: string, organizacionId: string, sedeId: string, permiso: Permiso) {
  exigirIds(sedeId);
  const r = await sedesConPermiso(db, actorId, organizacionId, permiso);
  if (!r.ids.has(sedeId)) throw new AccesoDenegado();
  return r;
}

export async function calendarioSede(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  await exigirSede(db, actorId, organizacionId, sedeId, "sede:leer");
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const editable = (await sedesConPermiso(db, actorId, organizacionId, "sede:administrar")).ids.has(sedeId);
  const hoy = new Date(Date.now() - DIA_MS);
  const [horarios, excepciones, recursos] = await Promise.all([
    db.horarioSede.findMany({ where: { sedeId, vigenteDesde: null, vigenteHasta: null } }),
    db.excepcionHorario.findMany({ where: { organizacionId, OR: [{ sedeId }, { sedeId: null }], fecha: { gte: hoy } }, orderBy: [{ fecha: "asc" }, { inicioMinutos: "asc" }], take: 100 }),
    db.recurso.findMany({ where: { sedeId }, include: { tipoRecurso: { select: { nombre: true } } }, orderBy: [{ tipoRecurso: { nombre: "asc" } }, { nombre: "asc" }] }),
  ]);
  return {
    editable, editarFeriados: actor.some(a => tienePermiso(a, "organizacion:configurar")),
    semana: agruparSemana(horarios),
    excepciones: excepciones.map(e => ({ id: e.id, fecha: fechaTexto(e.fecha)!, deOrganizacion: e.sedeId === null, cerrado: e.cerrado, cierreParcial: e.cierreParcial, inicio: e.inicioMinutos, fin: e.finMinutos, motivo: e.motivo })),
    recursos: recursos.map(r => ({ id: r.id, nombre: r.nombre, tipo: r.tipoRecurso.nombre, activo: r.activo })),
  };
}

export async function guardarHorarioSede(db: Database, actorId: string, organizacionId: string, sedeId: string, semana: Semana) {
  await db.$transaction(async tx => {
    await exigirSede(tx, actorId, organizacionId, sedeId, "sede:administrar");
    await bloquearProfesionales(tx, await profesionalesDeSedes(tx, [sedeId]));
    await exigirSinTurnosAfectados(tx, { reserva: { sedeId } }, i => !dentroDeSemana(semana, i.inicio, i.fin, i.tz));
    await tx.horarioSede.deleteMany({ where: { sedeId, vigenteDesde: null, vigenteHasta: null } });
    await tx.horarioSede.createMany({ data: filasSemana(semana).map(f => ({ organizacionId, sedeId, ...f })) });
    await auditar(tx, organizacionId, actorId, "sede.horario", "Sede", sedeId);
  });
}

/**
 * Feriados de una sede para Configuración › Feriados (doc 15): solo las fechas de la sede, desde hoy.
 * Las de toda la organización no se muestran ahí (siguen rigiendo). Pide administrar la sede.
 */
export async function feriadosSede(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  await exigirSede(db, actorId, organizacionId, sedeId, "sede:administrar");
  const sede = await db.sede.findFirstOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  const hoy = aLocal(new Date(), sede.timezone).fecha;
  const filas = await db.excepcionHorario.findMany({ where: { organizacionId, sedeId, fecha: { gte: fechaDb(hoy)! } }, orderBy: [{ fecha: "asc" }, { inicioMinutos: "asc" }], take: 200 });
  return filas.map(e => ({ id: e.id, fecha: fechaTexto(e.fecha)!, cerrado: e.cerrado, cierreParcial: e.cierreParcial, inicio: e.inicioMinutos, fin: e.finMinutos, motivo: e.motivo }));
}

/**
 * sedeId null = feriado o fecha especial de toda la organización (solo master). `cierreParcial`: el
 * rango es el tramo CERRADO (feriado «desde/hasta las HH:MM», doc 15), que se resta del horario normal.
 */
export async function crearExcepcion(db: Database, actorId: string, organizacionId: string, datos: { sedeId: string | null; fecha: string; rango: Rango | null; cierreParcial?: boolean; motivo?: string | null }) {
  if (!validarFecha(datos.fecha)) throw new DatosInvalidos("Fecha inválida");
  const parcial = !!datos.cierreParcial;
  if (parcial && !datos.rango) throw new DatosInvalidos("Indicá desde o hasta qué hora cierra");
  if (datos.rango && (!Number.isInteger(datos.rango.inicio) || !Number.isInteger(datos.rango.fin) || datos.rango.inicio < 0 || datos.rango.fin > 1440
    || datos.rango.inicio >= datos.rango.fin || datos.rango.inicio % 5 || datos.rango.fin % 5)) throw new DatosInvalidos("Horario inválido (en múltiplos de 5 minutos)");
  return db.$transaction(async tx => {
    if (datos.sedeId) await exigirSede(tx, actorId, organizacionId, datos.sedeId, "sede:administrar");
    else if (!(await asignacionesActor(tx, actorId, organizacionId)).some(a => tienePermiso(a, "organizacion:configurar"))) throw new AccesoDenegado();
    const sedes = datos.sedeId ? [datos.sedeId] : (await tx.sede.findMany({ where: { organizacionId }, select: { id: true } })).map(x => x.id);
    await bloquearProfesionales(tx, await profesionalesDeSedes(tx, sedes));
    // Idempotente por contenido (doc 38): la misma fecha especial otra vez devuelve la que ya existe.
    const igual = await tx.excepcionHorario.findFirst({ where: {
      organizacionId, sedeId: datos.sedeId, fecha: fechaDb(datos.fecha)!, cerrado: datos.rango === null,
      inicioMinutos: datos.rango?.inicio ?? null, finMinutos: datos.rango?.fin ?? null, cierreParcial: parcial,
    }, select: { id: true } });
    if (igual) return igual;
    const rango = datos.rango;
    // Todo el día: cualquier turno de la fecha. Horario especial: lo que quede fuera del rango.
    // Cierre parcial: lo que pise el tramo cerrado (el servicio, como valida el motor).
    await exigirSinTurnosAfectados(tx, { reserva: { sedeId: { in: sedes } } }, i => aLocal(i.inicio, i.tz).fecha === datos.fecha
      && (rango === null || (parcial ? pisaTramo(rango, i.inicio, i.fin, i.tz) : !dentroDeSemana({ [diaSemana(datos.fecha)]: [rango] } as Semana, i.inicio, i.fin, i.tz))));
    const e = await tx.excepcionHorario.create({ data: {
      organizacionId, sedeId: datos.sedeId, fecha: fechaDb(datos.fecha)!, cerrado: datos.rango === null, cierreParcial: parcial,
      inicioMinutos: datos.rango?.inicio ?? null, finMinutos: datos.rango?.fin ?? null, motivo: datos.motivo?.trim().slice(0, 120) || null,
    }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, "calendario.excepcion.crear", datos.sedeId ? "Sede" : "Organizacion", datos.sedeId ?? organizacionId, { fecha: datos.fecha, cerrado: datos.rango === null, motivo: datos.motivo?.trim().slice(0, 120) || null, ...(rango ? { cierreParcial: parcial, inicio: rango.inicio, fin: rango.fin } : {}) });
    return e;
  });
}
export async function eliminarExcepcion(db: Database, actorId: string, organizacionId: string, excepcionId: string) {
  exigirIds(excepcionId);
  await db.$transaction(async tx => {
    const e = await tx.excepcionHorario.findFirst({ where: { id: excepcionId, organizacionId } });
    if (!e) throw new AccesoDenegado();
    if (e.sedeId) await exigirSede(tx, actorId, organizacionId, e.sedeId, "sede:administrar");
    else if (!(await asignacionesActor(tx, actorId, organizacionId)).some(a => tienePermiso(a, "organizacion:configurar"))) throw new AccesoDenegado();
    await tx.excepcionHorario.delete({ where: { id: e.id } });
    await auditar(tx, organizacionId, actorId, "calendario.excepcion.eliminar", e.sedeId ? "Sede" : "Organizacion", e.sedeId ?? organizacionId, {
      fecha: fechaTexto(e.fecha), cerrado: e.cerrado, motivo: e.motivo,
      ...(e.inicioMinutos !== null && e.finMinutos !== null ? { cierreParcial: e.cierreParcial, inicio: e.inicioMinutos, fin: e.finMinutos } : {}),
    });
  });
}

export async function crearRecurso(db: Database, actorId: string, organizacionId: string, sedeId: string, datos: { tipoRecursoId: string; nombre: string }) {
  exigirIds(datos.tipoRecursoId);
  const n = nombre(datos.nombre);
  try {
    return await db.$transaction(async tx => {
      await exigirSede(tx, actorId, organizacionId, sedeId, "sede:administrar");
      const r = await tx.recurso.create({ data: { organizacionId, sedeId, tipoRecursoId: datos.tipoRecursoId, nombre: n }, select: { id: true } });
      await auditar(tx, organizacionId, actorId, "recurso.crear", "Recurso", r.id, { sedeId, nombre: n });
      return r;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new DatosInvalidos("Ya hay un recurso con ese nombre en la sede");
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new AccesoDenegado();
    throw e;
  }
}
export async function cambiarEstadoRecurso(db: Database, actorId: string, organizacionId: string, recursoId: string, activo: boolean) {
  exigirIds(recursoId);
  await db.$transaction(async tx => {
    const r = await tx.recurso.findFirst({ where: { id: recursoId, organizacionId } });
    if (!r) throw new AccesoDenegado();
    await exigirSede(tx, actorId, organizacionId, r.sedeId, "sede:administrar");
    await tx.recurso.update({ where: { id: r.id }, data: { activo } });
    await auditar(tx, organizacionId, actorId, activo ? "recurso.activar" : "recurso.desactivar", "Recurso", r.id);
  });
}

// ─── Cambios de calendario contra turnos vigentes (R03) ──────────────────────

type ItemTurno = { inicio: Date; fin: Date; ocupaDesde: Date; ocupaHasta: Date; tz: string };
/**
 * Rechaza un cambio de calendario si deja afuera turnos vigentes futuros: hay que reprogramarlos o
 * cancelarlos primero. Se llama bajo el lock de los profesionales involucrados, el mismo que toman las
 * reservas, así que no puede colarse un turno entre la verificación y el cambio.
 */
async function exigirSinTurnosAfectados(tx: Tx, filtro: Prisma.ReservaItemWhereInput, queda_afuera: (i: ItemTurno) => boolean) {
  const ahora = new Date();
  const items = await tx.reservaItem.findMany({
    // AND explícito: un spread con otra clave `reserva` pisaría el filtro de sede del llamador.
    where: { AND: [filtro, { fin: { gt: ahora }, reserva: reservaActiva(ahora) }] },
    select: {
      inicio: true, fin: true, ocupaDesde: true, ocupaHasta: true, reservaId: true,
      profesional: { select: { nombre: true, apellido: true } },
      reserva: { select: { clienteProvisional: true, cliente: { select: { nombre: true, apellido: true } }, sede: { select: { timezone: true } } } },
    },
    orderBy: { inicio: "asc" },
  });
  const afectados = items.map(i => ({ ...i, tz: i.reserva.sede.timezone })).filter(queda_afuera);
  if (afectados.length) {
    // Uno por reserva (un turno con dos servicios se reprograma entero), con lo que recepción necesita para ubicarlo.
    const porReserva = new Map<string, TurnoAfectado>();
    for (const i of afectados) if (!porReserva.has(i.reservaId)) {
      const l = aLocal(i.inicio, i.tz);
      const c = i.reserva.cliente;
      porReserva.set(i.reservaId, {
        reservaId: i.reservaId, fecha: l.fecha, hora: aHora(l.minutos),
        clienta: c ? [c.nombre, c.apellido].filter(Boolean).join(" ") : i.reserva.clienteProvisional ?? "Sin nombre",
        profesional: [i.profesional.nombre, i.profesional.apellido].filter(Boolean).join(" "),
      });
    }
    throw new TurnosAfectados([...porReserva.values()]);
  }
}
export type TurnoAfectado = { reservaId: string; fecha: string; hora: string; clienta: string; profesional: string };
/** El cambio de calendario pisa turnos tomados: el mensaje los nombra y `turnos` los lista para reprogramarlos (doc 15). */
export class TurnosAfectados extends DatosInvalidos {
  constructor(public turnos: TurnoAfectado[]) {
    const n = turnos.length;
    const lista = turnos.slice(0, 5).map(t => `${t.fecha.slice(8, 10)}/${t.fecha.slice(5, 7)} ${t.hora} ${t.clienta} con ${t.profesional}`).join("; ");
    super(`El cambio deja afuera ${n} ${n === 1 ? "turno" : "turnos"}: ${lista}${n > 5 ? `, y ${n - 5} más` : ""}. Reprogramalos o cancelalos antes.`);
    this.name = "TurnosAfectados";
  }
}
/** ¿El servicio [desde, hasta) pisa el tramo cerrado del día local? */
function pisaTramo(tramo: Rango, desde: Date, hasta: Date, tz: string) {
  const a = aLocal(desde, tz), b = aLocal(hasta, tz);
  const finMin = b.fecha === a.fecha ? b.minutos : 1440;
  return a.minutos < tramo.fin && tramo.inicio < finMin;
}
/** ¿El intervalo [desde, hasta) cae dentro de algún rango del día local en la semana dada? */
function dentroDeSemana(semana: Semana, desde: Date, hasta: Date, tz: string) {
  const a = aLocal(desde, tz), b = aLocal(hasta, tz);
  const finMin = b.fecha === a.fecha ? b.minutos : b.minutos === 0 && b.fecha > a.fecha ? 1440 : -1;
  if (finMin < 0) return false;
  return (semana[diaSemana(a.fecha) as 0] ?? []).some(r => r.inicio <= a.minutos && finMin <= r.fin);
}
async function profesionalesDeSedes(tx: Tx, sedeIds: string[]) {
  const filas = await tx.profesionalSede.findMany({ where: { sedeId: { in: sedeIds } }, select: { profesionalId: true } });
  return [...new Set(filas.map(f => f.profesionalId))].sort();
}
async function bloquearProfesionales(tx: Tx, ids: string[]) {
  if (ids.length) await tx.$queryRaw`SELECT id FROM "Profesional" WHERE id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
}

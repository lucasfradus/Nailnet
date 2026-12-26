import { AccesoDenegado, asignacionValida, tienePermiso } from "@nailnet/domain";
import {
  type DatosFirmante, camposDelTexto, validarDatosFirmante, validarFirmaDibujada, validarTextoConsentimientoStaff,
} from "@nailnet/domain/consentimiento-staff";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { type ArchivosDni, guardarFotosDniPropiasEn, ladosDniFaltantes, procesarFotosDni } from "./fotos-dni.ts";
import { DatosInvalidos, asignacionesActor, auditar, bloquearOrganizacion, exigirIds, sedesConPermiso } from "./access.ts";

/**
 * Consentimiento del staff (doc 47, D29, definido por el usuario el 2026-12-18):
 * - un texto por organización, que publica el master; cambiarlo es publicar una versión nueva;
 * - lo firma con el dedo quien tiene el rol Staff, antes de usar el backoffice, y otra vez con cada versión nueva;
 * - textos y firmas son de solo inserción (triggers), así que lo firmado no cambia después.
 * - si se equivocó, la administración anula la firma (doc 58) y la persona firma de nuevo; la anulada se conserva;
 * - con las dos fotos de su DNI (doc 56); a quien ya firmó se le piden solas.
 * El bloqueo lo aplica el backoffice con `ingresoStaffPendiente` en cada request del panel.
 */

type Cliente = Database | Prisma.TransactionClient;
const esUnico = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const recortar = (v: string | null | undefined, max: number) => (v ? v.slice(0, max) : null);
const esStaff = (actor: Awaited<ReturnType<typeof asignacionesActor>>) => actor.some(a => a.rol === "PROFESIONAL" && asignacionValida(a));

/** La firma que vale de esa persona para esa versión: la que no está anulada. */
const firmaVigente = (db: Cliente, versionId: string, usuarioId: string) =>
  db.consentimientoStaffFirma.findFirst({ where: { versionId, usuarioId, anulacion: null }, select: { id: true } });

/** La versión vigente (la última publicada) o null si la organización todavía no publicó ninguna. */
export function consentimientoStaffVigente(db: Cliente, organizacionId: string) {
  exigirIds(organizacionId);
  return db.consentimientoStaffVersion.findFirst({
    where: { organizacionId }, orderBy: { version: "desc" },
    select: { id: true, version: true, titulo: true, texto: true, createdAt: true },
  });
}

/**
 * Lo que la persona tiene que firmar antes de usar el panel en esta organización, o null si no le toca: no tiene
 * el rol Staff, no hay texto publicado o ya firmó la versión vigente.
 */
export async function consentimientoStaffPendiente(db: Cliente, usuarioId: string, organizacionId: string) {
  if (!esStaff(await asignacionesActor(db, usuarioId, organizacionId))) return null;
  const vigente = await consentimientoStaffVigente(db, organizacionId);
  if (!vigente) return null;
  return await firmaVigente(db, vigente.id, usuarioId) ? null : vigente;
}

/**
 * Lo que le falta a la persona del staff para usar el sistema: firmar el consentimiento vigente, subir las fotos del
 * DNI, o las dos cosas. null: nada. Las fotos se piden solo si la organización publicó un consentimiento.
 */
export async function ingresoStaffPendiente(db: Cliente, usuarioId: string, organizacionId: string) {
  if (!esStaff(await asignacionesActor(db, usuarioId, organizacionId))) return null;
  if (!await consentimientoStaffVigente(db, organizacionId)) return null;
  const [consentimiento, dni] = [await consentimientoStaffPendiente(db, usuarioId, organizacionId), await ladosDniFaltantes(db, usuarioId, organizacionId)];
  return consentimiento || dni.length ? { consentimiento, dni } : null;
}

/** Publica una versión nueva. Solo el master (`consentimiento:administrar`). Todo el staff vuelve a firmar. */
export async function publicarConsentimientoStaff(db: Database, actorId: string, organizacionId: string, datos: { titulo: string; texto: string }) {
  const v = validarTextoConsentimientoStaff(datos);
  if ("error" in v) throw new DatosInvalidos(v.error);
  return db.$transaction(async tx => {
    // El lock serializa dos publicaciones simultáneas (si no, chocarían por el número de versión).
    await bloquearOrganizacion(tx, organizacionId);
    const actor = await asignacionesActor(tx, actorId, organizacionId);
    if (!actor.some(a => tienePermiso(a, "consentimiento:administrar"))) throw new AccesoDenegado();
    const anterior = await consentimientoStaffVigente(tx, organizacionId);
    const nueva = await tx.consentimientoStaffVersion.create({
      data: { organizacionId, version: (anterior?.version ?? 0) + 1, titulo: v.titulo, texto: v.texto, creadoPor: actorId },
      select: { id: true, version: true },
    });
    await auditar(tx, organizacionId, actorId, "consentimiento.staff.publicar", "ConsentimientoStaffVersion", nueva.id, { version: nueva.version });
    return nueva;
  });
}

/**
 * La persona firma la versión que leyó. Si mientras la leía se publicó otra, no se firma: tiene que leer la nueva.
 * Firmar dos veces la misma versión (doble clic, dos pestañas) no es un error: queda la primera firma.
 */
export async function firmarConsentimientoStaff(db: Database, usuarioId: string, organizacionId: string, datos: { versionId: string; firma: string; firmante?: Record<string, unknown>; ip?: string | null; userAgent?: string | null; fotosDni?: ArchivosDni }) {
  exigirIds(datos.versionId);
  const f = validarFirmaDibujada(datos.firma);
  if ("error" in f) throw new DatosInvalidos(f.error);
  const fotos = await procesarFotosDni(datos.fotosDni ?? {});
  try {
    return await db.$transaction(async tx => {
      const actor = await asignacionesActor(tx, usuarioId, organizacionId);
      if (!esStaff(actor)) throw new AccesoDenegado();
      const vigente = await consentimientoStaffVigente(tx, organizacionId);
      if (!vigente) throw new DatosInvalidos("No hay un consentimiento para firmar");
      if (datos.versionId !== vigente.id) throw new DatosInvalidos("Se publicó una versión nueva del texto mientras lo leías. Leela antes de firmar.");
      // Doc 53: si el texto tiene marcadores ({{dni}}…), la persona completa esos datos y quedan con la firma.
      const campos = camposDelTexto(vigente.texto);
      let firmante: DatosFirmante | null = null;
      if (campos.length) {
        const d = validarDatosFirmante(campos, datos.firmante ?? {});
        if ("error" in d) throw new DatosInvalidos(d.error);
        firmante = d.datos;
      }
      // Doc 56: sin las dos fotos del DNI no se firma. Con ellas ya cargadas, no se vuelven a pedir.
      await guardarFotosDniPropiasEn(tx, usuarioId, organizacionId, fotos);
      const yaFirmada = await firmaVigente(tx, vigente.id, usuarioId);
      if (yaFirmada) return yaFirmada;
      // Doc 58: cuenta solo las anuladas. Si otro envío firmó recién, no suma: los dos chocan por el mismo intento.
      const anuladas = await tx.consentimientoStaffFirma.count({ where: { versionId: vigente.id, usuarioId, anulacion: { isNot: null } } });
      const usuario = await tx.usuario.findUniqueOrThrow({ where: { id: usuarioId }, select: { nombre: true, email: true } });
      const firma = await tx.consentimientoStaffFirma.create({
        data: {
          organizacionId, versionId: vigente.id, usuarioId, nombre: usuario.nombre, email: usuario.email,
          firma: Buffer.from(f.png), ip: recortar(datos.ip, 100), userAgent: recortar(datos.userAgent, 500),
          datos: firmante ?? Prisma.DbNull, intento: anuladas + 1,
        },
        select: { id: true },
      });
      await auditar(tx, organizacionId, usuarioId, "consentimiento.staff.firmar", "ConsentimientoStaffFirma", firma.id, { version: vigente.version });
      return firma;
    });
  } catch (e) {
    // Dos envíos simultáneos de la misma firma: ganó el otro, la persona ya firmó.
    const ganadora = esUnico(e) && await firmaVigente(db, datos.versionId, usuarioId);
    if (ganadora) return ganadora;
    throw e;
  }
}

/** ¿Administra el staff (`profesional:administrar`) en alguna sede de la ficha de ese usuario, o en toda la organización? */
async function administraStaffDe(db: Cliente, actorId: string, organizacionId: string, usuarioId: string) {
  const r = await sedesConPermiso(db, actorId, organizacionId, "profesional:administrar");
  if (r.organizacional) return true;
  const ficha = await db.profesional.findFirst({ where: { organizacionId, usuarioId }, select: { sedes: { select: { sedeId: true } } } });
  return !!ficha?.sedes.some(s => r.ids.has(s.sedeId));
}

/**
 * Doc 58: anula la firma de la versión vigente para que la persona complete sus datos y firme otra vez en su próximo
 * ingreso. La firma, sus datos y su constancia se conservan; la anulación tampoco se deshace. La auditoría no lleva
 * el motivo: es texto libre y puede tener datos personales.
 */
export async function anularFirmaStaff(db: Database, actorId: string, organizacionId: string, firmaId: string, motivo: string) {
  exigirIds(firmaId);
  const m = motivo.trim().replace(/\s+/g, " ");
  if (m.length < 3 || m.length > 200) throw new DatosInvalidos("Escribí el motivo (de 3 a 200 caracteres)");
  await db.$transaction(async tx => {
    // Serializa con otra anulación y con la publicación de una versión nueva.
    await bloquearOrganizacion(tx, organizacionId);
    const f = await tx.consentimientoStaffFirma.findFirst({ where: { id: firmaId, organizacionId }, select: { usuarioId: true, versionId: true, version: { select: { version: true } }, anulacion: { select: { firmaId: true } } } });
    if (!f || !(await administraStaffDe(tx, actorId, organizacionId, f.usuarioId))) throw new AccesoDenegado();
    if (f.anulacion) throw new DatosInvalidos("Esa firma ya estaba anulada");
    if ((await consentimientoStaffVigente(tx, organizacionId))?.id !== f.versionId) throw new DatosInvalidos("Esa firma es de una versión anterior: la persona ya tiene que firmar la vigente");
    await tx.consentimientoStaffAnulacion.create({ data: { firmaId, organizacionId, motivo: m, anuladaPorId: actorId } });
    await auditar(tx, organizacionId, actorId, "consentimiento.staff.anular", "ConsentimientoStaffFirma", firmaId, { version: f.version.version });
  });
}

/**
 * ¿Puede el actor ver las firmas de ese usuario? La persona misma, siempre. Si no, quien administra el staff
 * (`profesional:administrar`) en alguna sede de la ficha vinculada a ese usuario, o en toda la organización.
 */
async function veFirmasDe(db: Cliente, actorId: string, organizacionId: string, usuarioId: string) {
  if (actorId === usuarioId) { await asignacionesActor(db, actorId, organizacionId); return true; }
  return administraStaffDe(db, actorId, organizacionId, usuarioId);
}

/** Estado y firmas del staff de una ficha (Configuración › Staff › persona). Null si la ficha no tiene usuario. */
export async function firmasDeProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string) {
  exigirIds(profesionalId);
  const ficha = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, select: { usuarioId: true } });
  if (!ficha) throw new AccesoDenegado();
  if (!ficha.usuarioId) return null;
  if (!(await veFirmasDe(db, actorId, organizacionId, ficha.usuarioId))) throw new AccesoDenegado();
  return { ...await estadoFirmas(db, organizacionId, ficha.usuarioId), puedeAnular: await administraStaffDe(db, actorId, organizacionId, ficha.usuarioId) };
}

/** Las firmas propias (Mi cuenta). */
export async function misFirmasStaff(db: Database, usuarioId: string, organizacionId: string) {
  await asignacionesActor(db, usuarioId, organizacionId);
  return estadoFirmas(db, organizacionId, usuarioId);
}

async function estadoFirmas(db: Database, organizacionId: string, usuarioId: string) {
  const [vigente, firmas] = await Promise.all([
    consentimientoStaffVigente(db, organizacionId),
    db.consentimientoStaffFirma.findMany({
      where: { organizacionId, usuarioId }, orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, version: { select: { id: true, version: true, titulo: true } }, anulacion: { select: { motivo: true, createdAt: true } } },
    }),
  ]);
  return {
    vigente: vigente && { version: vigente.version, titulo: vigente.titulo },
    firmoVigente: !!vigente && firmas.some(f => f.version.id === vigente.id && !f.anulacion),
    firmas: firmas.map(f => ({ id: f.id, fecha: f.createdAt, version: f.version.version, titulo: f.version.titulo, vigente: f.version.id === vigente?.id && !f.anulacion, anulada: f.anulacion && { motivo: f.anulacion.motivo, fecha: f.anulacion.createdAt } })),
  };
}

/** Una firma completa, para la vista imprimible: el texto firmado, el trazo y la evidencia. */
export async function obtenerFirmaStaff(db: Database, actorId: string, organizacionId: string, firmaId: string) {
  exigirIds(firmaId);
  const f = await db.consentimientoStaffFirma.findFirst({ where: { id: firmaId, organizacionId }, include: { version: true, anulacion: { include: { anuladaPor: { select: { nombre: true } } } } } });
  if (!f || !(await veFirmasDe(db, actorId, organizacionId, f.usuarioId))) throw new AccesoDenegado();
  return {
    id: f.id, fecha: f.createdAt, nombre: f.nombre, email: f.email, ip: f.ip, userAgent: f.userAgent,
    firmaPng: Buffer.from(f.firma).toString("base64"), datos: (f.datos ?? null) as DatosFirmante | null,
    version: f.version.version, titulo: f.version.titulo, texto: f.version.texto, publicadaEn: f.version.createdAt,
    anulada: f.anulacion && { motivo: f.anulacion.motivo, fecha: f.anulacion.createdAt, por: f.anulacion.anuladaPor.nombre },
  };
}

/**
 * Para el master (Consentimientos): versiones publicadas y quién del staff firmó la vigente. El staff es quien tiene
 * el rol en una membresía activa de la organización, con el usuario activo.
 */
export async function resumenConsentimientoStaff(db: Database, actorId: string, organizacionId: string) {
  const actor = await asignacionesActor(db, actorId, organizacionId);
  if (!actor.some(a => tienePermiso(a, "consentimiento:administrar"))) throw new AccesoDenegado();
  const [versiones, staff] = await Promise.all([
    db.consentimientoStaffVersion.findMany({
      where: { organizacionId }, orderBy: { version: "desc" },
      select: { id: true, version: true, titulo: true, texto: true, createdAt: true, _count: { select: { firmas: { where: { anulacion: null } } } } },
    }),
    db.membresiaOrganizacion.findMany({
      where: { organizacionId, activo: true, usuario: { activo: true }, asignaciones: { some: { rol: "PROFESIONAL" } } },
      select: { usuario: { select: { id: true, nombre: true, email: true } } }, orderBy: { usuario: { nombre: "asc" } },
    }),
  ]);
  const vigente = versiones[0] ?? null;
  const firmas = vigente ? await db.consentimientoStaffFirma.findMany({
    where: { versionId: vigente.id, anulacion: null, usuarioId: { in: staff.map(s => s.usuario.id) } }, select: { id: true, usuarioId: true, createdAt: true },
  }) : [];
  const porUsuario = new Map(firmas.map(f => [f.usuarioId, { id: f.id, fecha: f.createdAt }]));
  return {
    vigente: vigente && { id: vigente.id, version: vigente.version, titulo: vigente.titulo, texto: vigente.texto, publicadaEn: vigente.createdAt },
    anteriores: versiones.slice(1).map(v => ({ version: v.version, titulo: v.titulo, publicadaEn: v.createdAt, firmas: v._count.firmas })),
    staff: staff.map(({ usuario: u }) => ({ usuarioId: u.id, nombre: u.nombre, email: u.email, firma: porUsuario.get(u.id) ?? null })),
  };
}

/**
 * Doc 53: lo que la persona completó en su última firma, para no hacerle escribir todo de nuevo cuando se publica
 * una versión nueva. Si esa firma se anuló (doc 58), nada: los datos estaban mal y se completan de cero.
 */
export async function ultimosDatosFirmante(db: Cliente, usuarioId: string, organizacionId: string): Promise<DatosFirmante> {
  exigirIds(organizacionId);
  const f = await db.consentimientoStaffFirma.findFirst({
    where: { organizacionId, usuarioId, datos: { not: Prisma.DbNull } }, orderBy: { createdAt: "desc" }, select: { datos: true, anulacion: { select: { firmaId: true } } },
  });
  return (f && !f.anulacion ? f.datos : {}) as DatosFirmante;
}

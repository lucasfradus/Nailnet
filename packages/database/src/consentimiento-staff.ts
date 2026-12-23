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
 * - con las dos fotos de su DNI (doc 56); a quien ya firmó se le piden solas.
 * El bloqueo lo aplica el backoffice con `ingresoStaffPendiente` en cada request del panel.
 */

type Cliente = Database | Prisma.TransactionClient;
const esUnico = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const recortar = (v: string | null | undefined, max: number) => (v ? v.slice(0, max) : null);
const esStaff = (actor: Awaited<ReturnType<typeof asignacionesActor>>) => actor.some(a => a.rol === "PROFESIONAL" && asignacionValida(a));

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
  const firmada = await db.consentimientoStaffFirma.findUnique({ where: { versionId_usuarioId: { versionId: vigente.id, usuarioId } }, select: { id: true } });
  return firmada ? null : vigente;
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
      const yaFirmada = await tx.consentimientoStaffFirma.findUnique({ where: { versionId_usuarioId: { versionId: vigente.id, usuarioId } }, select: { id: true } });
      if (yaFirmada) return yaFirmada;
      const usuario = await tx.usuario.findUniqueOrThrow({ where: { id: usuarioId }, select: { nombre: true, email: true } });
      const firma = await tx.consentimientoStaffFirma.create({
        data: {
          organizacionId, versionId: vigente.id, usuarioId, nombre: usuario.nombre, email: usuario.email,
          firma: Buffer.from(f.png), ip: recortar(datos.ip, 100), userAgent: recortar(datos.userAgent, 500),
          datos: firmante ?? Prisma.DbNull,
        },
        select: { id: true },
      });
      await auditar(tx, organizacionId, usuarioId, "consentimiento.staff.firmar", "ConsentimientoStaffFirma", firma.id, { version: vigente.version });
      return firma;
    });
  } catch (e) {
    // Dos envíos simultáneos de la misma firma: ganó el otro, la persona ya firmó.
    if (esUnico(e)) return db.consentimientoStaffFirma.findUniqueOrThrow({ where: { versionId_usuarioId: { versionId: datos.versionId, usuarioId } }, select: { id: true } });
    throw e;
  }
}

/**
 * ¿Puede el actor ver las firmas de ese usuario? La persona misma, siempre. Si no, quien administra el staff
 * (`profesional:administrar`) en alguna sede de la ficha vinculada a ese usuario, o en toda la organización.
 */
async function veFirmasDe(db: Cliente, actorId: string, organizacionId: string, usuarioId: string) {
  if (actorId === usuarioId) { await asignacionesActor(db, actorId, organizacionId); return true; }
  const r = await sedesConPermiso(db, actorId, organizacionId, "profesional:administrar");
  if (r.organizacional) return true;
  const ficha = await db.profesional.findFirst({ where: { organizacionId, usuarioId }, select: { sedes: { select: { sedeId: true } } } });
  return !!ficha?.sedes.some(s => r.ids.has(s.sedeId));
}

/** Estado y firmas del staff de una ficha (Configuración › Staff › persona). Null si la ficha no tiene usuario. */
export async function firmasDeProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string) {
  exigirIds(profesionalId);
  const ficha = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, select: { usuarioId: true } });
  if (!ficha) throw new AccesoDenegado();
  if (!ficha.usuarioId) return null;
  if (!(await veFirmasDe(db, actorId, organizacionId, ficha.usuarioId))) throw new AccesoDenegado();
  return estadoFirmas(db, organizacionId, ficha.usuarioId);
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
      select: { id: true, createdAt: true, version: { select: { id: true, version: true, titulo: true } } },
    }),
  ]);
  return {
    vigente: vigente && { version: vigente.version, titulo: vigente.titulo },
    firmoVigente: !!vigente && firmas.some(f => f.version.id === vigente.id),
    firmas: firmas.map(f => ({ id: f.id, fecha: f.createdAt, version: f.version.version, titulo: f.version.titulo })),
  };
}

/** Una firma completa, para la vista imprimible: el texto firmado, el trazo y la evidencia. */
export async function obtenerFirmaStaff(db: Database, actorId: string, organizacionId: string, firmaId: string) {
  exigirIds(firmaId);
  const f = await db.consentimientoStaffFirma.findFirst({ where: { id: firmaId, organizacionId }, include: { version: true } });
  if (!f || !(await veFirmasDe(db, actorId, organizacionId, f.usuarioId))) throw new AccesoDenegado();
  return {
    id: f.id, fecha: f.createdAt, nombre: f.nombre, email: f.email, ip: f.ip, userAgent: f.userAgent,
    firmaPng: Buffer.from(f.firma).toString("base64"), datos: (f.datos ?? null) as DatosFirmante | null,
    version: f.version.version, titulo: f.version.titulo, texto: f.version.texto, publicadaEn: f.version.createdAt,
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
      select: { id: true, version: true, titulo: true, texto: true, createdAt: true, _count: { select: { firmas: true } } },
    }),
    db.membresiaOrganizacion.findMany({
      where: { organizacionId, activo: true, usuario: { activo: true }, asignaciones: { some: { rol: "PROFESIONAL" } } },
      select: { usuario: { select: { id: true, nombre: true, email: true } } }, orderBy: { usuario: { nombre: "asc" } },
    }),
  ]);
  const vigente = versiones[0] ?? null;
  const firmas = vigente ? await db.consentimientoStaffFirma.findMany({
    where: { versionId: vigente.id, usuarioId: { in: staff.map(s => s.usuario.id) } }, select: { id: true, usuarioId: true, createdAt: true },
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
 * una versión nueva. Solo para ella misma.
 */
export async function ultimosDatosFirmante(db: Cliente, usuarioId: string, organizacionId: string): Promise<DatosFirmante> {
  exigirIds(organizacionId);
  const f = await db.consentimientoStaffFirma.findFirst({
    where: { organizacionId, usuarioId, datos: { not: Prisma.DbNull } }, orderBy: { createdAt: "desc" }, select: { datos: true },
  });
  return (f?.datos ?? {}) as DatosFirmante;
}

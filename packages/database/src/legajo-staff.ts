import { AccesoDenegado } from "@nailnet/domain";
import { CAMPOS_LEGAJO, validarLegajo, type CampoLegajo, type Legajo } from "@nailnet/domain/personal";
import type { DatosFirmante } from "@nailnet/domain/consentimiento-staff";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds, sedesConPermiso } from "./access.ts";

// Legajo del personal (doc 56): datos personales y laborales de cada persona del staff, con o sin usuario. Lo ve y lo
// edita quien administra su ficha (`profesional:administrar` en alguna de sus sedes). La auditoría dice qué campos
// cambiaron, nunca los valores.

type Cliente = Database | Prisma.TransactionClient;
const fechaTexto = (d: Date | null) => d && d.toISOString().slice(0, 10);
const fechaDb = (f: string | null) => f && new Date(`${f}T00:00:00Z`);
const VACIO = Object.fromEntries(CAMPOS_LEGAJO.map(c => [c, null])) as Legajo;

async function exigirFicha(db: Cliente, actorId: string, organizacionId: string, profesionalId: string) {
  exigirIds(profesionalId);
  const r = await sedesConPermiso(db, actorId, organizacionId, "profesional:administrar");
  const ficha = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, select: { usuarioId: true, sedes: { select: { sedeId: true } } } });
  if (!ficha || !(r.organizacional || ficha.sedes.some(s => r.ids.has(s.sedeId)))) throw new AccesoDenegado();
  return ficha;
}

async function leer(db: Cliente, profesionalId: string): Promise<Legajo | null> {
  const l = await db.legajoStaff.findUnique({ where: { profesionalId } });
  if (!l) return null;
  return {
    dni: l.dni, cuil: l.cuil, fechaNacimiento: fechaTexto(l.fechaNacimiento), telefono: l.telefono, email: l.email, domicilio: l.domicilio, emergenciaNombre: l.emergenciaNombre,
    emergenciaTelefono: l.emergenciaTelefono, vinculo: l.vinculo, ingreso: fechaTexto(l.ingreso), egreso: fechaTexto(l.egreso), cuenta: l.cuenta, notas: l.notas,
  };
}

/** El legajo, las fotos del DNI y, para los campos vacíos, lo que la persona completó al firmar el consentimiento (doc 53). */
export async function obtenerLegajo(db: Database, actorId: string, organizacionId: string, profesionalId: string) {
  const { usuarioId } = await exigirFicha(db, actorId, organizacionId, profesionalId);
  const [guardado, fotos, usuario, firma] = await Promise.all([
    leer(db, profesionalId),
    db.fotoDniStaff.findMany({ where: { profesionalId }, orderBy: { lado: "asc" }, select: { id: true, lado: true, createdAt: true } }),
    usuarioId ? db.usuario.findUnique({ where: { id: usuarioId }, select: { email: true } }) : null,
    usuarioId ? db.consentimientoStaffFirma.findFirst({ where: { organizacionId, usuarioId, datos: { not: Prisma.DbNull } }, orderBy: { createdAt: "desc" }, select: { datos: true } }) : null,
  ]);
  const legajo = guardado ?? VACIO;
  const d = (firma?.datos ?? {}) as DatosFirmante;
  const posibles: Partial<Record<CampoLegajo, string | undefined>> = {
    dni: d.dni, cuil: d.cuit, domicilio: d.domicilio, cuenta: d.cuenta, email: usuario?.email, vinculo: d.condicion_fiscal === "Monotributista" ? "MONOTRIBUTO" : undefined,
  };
  const sugeridos = Object.fromEntries(Object.entries(posibles).filter(([c, v]) => v && !legajo[c as CampoLegajo])) as Partial<Record<CampoLegajo, string>>;
  return { legajo, sugeridos, fotos: fotos.map(f => ({ id: f.id, lado: f.lado, fecha: f.createdAt })) };
}

export async function guardarLegajoEn(tx: Prisma.TransactionClient, actorId: string, organizacionId: string, profesionalId: string, datos: Partial<Record<CampoLegajo, unknown>>) {
  const v = validarLegajo(datos, new Date().toISOString().slice(0, 10));
  if ("error" in v) throw new DatosInvalidos(v.error);
  const antes = await leer(tx, profesionalId) ?? VACIO;
  const campos = CAMPOS_LEGAJO.filter(c => antes[c] !== v.legajo[c]);
  if (!campos.length) return;
  const { fechaNacimiento, ingreso, egreso, ...resto } = v.legajo;
  const data = { ...resto, fechaNacimiento: fechaDb(fechaNacimiento) || null, ingreso: fechaDb(ingreso) || null, egreso: fechaDb(egreso) || null };
  await tx.legajoStaff.upsert({ where: { profesionalId }, create: { organizacionId, profesionalId, ...data }, update: data });
  await auditar(tx, organizacionId, actorId, "profesional.legajo", "Profesional", profesionalId, { campos });
}

export async function guardarLegajo(db: Database, actorId: string, organizacionId: string, profesionalId: string, datos: Partial<Record<CampoLegajo, unknown>>) {
  await db.$transaction(async tx => {
    await exigirFicha(tx, actorId, organizacionId, profesionalId);
    await guardarLegajoEn(tx, actorId, organizacionId, profesionalId, datos);
  });
}

import { AccesoDenegado } from "@nailnet/domain";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds, sedesConPermiso } from "./access.ts";
import { procesarImagen } from "./imagenes.ts";

// Fotos del DNI del staff (doc 56, definido con el usuario el 2026-12-22): frente y dorso, obligatorias para firmar el
// consentimiento; a quien ya firmó se le piden solas la próxima vez que entra. Privadas: las ven la persona y quien
// administra su ficha, nunca recepción ni la API pública.

type Cliente = Database | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
export const LADOS_DNI = ["FRENTE", "DORSO"] as const;
export type LadoDni = (typeof LADOS_DNI)[number];
export type ArchivosDni = Partial<Record<LadoDni, Uint8Array | null>>;
type FotosProcesadas = Partial<Record<LadoDni, Uint8Array<ArrayBuffer>>>;

/** Los lados que le faltan a la ficha vinculada a ese usuario. Sin ficha no hay dónde guardarlas: no se piden. */
export async function ladosDniFaltantes(db: Cliente, usuarioId: string, organizacionId: string): Promise<LadoDni[]> {
  const ficha = await db.profesional.findFirst({ where: { organizacionId, usuarioId }, select: { fotosDni: { select: { lado: true } } } });
  return ficha ? LADOS_DNI.filter(l => !ficha.fotosDni.some(f => f.lado === l)) : [];
}

/** Decodifica y recomprime (sin EXIF: la ubicación no se guarda). Fuera de la transacción, porque tarda. */
export async function procesarFotosDni(archivos: ArchivosDni): Promise<FotosProcesadas> {
  const r: FotosProcesadas = {};
  for (const l of LADOS_DNI) if (archivos[l]?.byteLength) r[l] = (await procesarImagen(archivos[l], "DNI")).datos;
  return r;
}

export async function guardarFotosDniEn(tx: Tx, actorId: string, organizacionId: string, profesionalId: string, fotos: FotosProcesadas) {
  const lados = LADOS_DNI.filter(l => fotos[l]);
  for (const lado of lados) {
    // Reemplazar crea otra foto con otro id: el enlace a la anterior deja de valer.
    await tx.fotoDniStaff.deleteMany({ where: { profesionalId, lado } });
    await tx.fotoDniStaff.create({ data: { organizacionId, profesionalId, lado, datos: fotos[lado]!, subidaPorId: actorId } });
  }
  if (lados.length) await auditar(tx, organizacionId, actorId, "profesional.dni.fotos", "Profesional", profesionalId, { lados });
}

/** Las que faltan, subidas por la propia persona. Las que ya están no se cambian por acá: las reemplaza la administración. */
export async function guardarFotosDniPropiasEn(tx: Tx, usuarioId: string, organizacionId: string, fotos: FotosProcesadas) {
  // El lock de la ficha evita que un doble envío choque.
  const [ficha] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM "Profesional" WHERE "organizacionId" = ${organizacionId}::uuid AND "usuarioId" = ${usuarioId}::uuid FOR UPDATE`;
  if (!ficha) return;
  const faltan = await ladosDniFaltantes(tx, usuarioId, organizacionId);
  if (faltan.some(l => !fotos[l])) throw new DatosInvalidos(faltan.length === 2 ? "Subí las dos fotos de tu DNI: frente y dorso" : `Falta la foto del ${faltan[0] === "FRENTE" ? "frente" : "dorso"} de tu DNI`);
  await guardarFotosDniEn(tx, usuarioId, organizacionId, ficha.id, Object.fromEntries(faltan.map(l => [l, fotos[l]])));
}

export async function subirFotosDniPropias(db: Database, usuarioId: string, organizacionId: string, archivos: ArchivosDni) {
  exigirIds(organizacionId);
  const fotos = await procesarFotosDni(archivos);
  await db.$transaction(tx => guardarFotosDniPropiasEn(tx, usuarioId, organizacionId, fotos));
}

async function exigirAdministra(db: Cliente, actorId: string, organizacionId: string, profesionalId: string) {
  exigirIds(profesionalId);
  const r = await sedesConPermiso(db, actorId, organizacionId, "profesional:administrar");
  const ficha = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, select: { sedes: { select: { sedeId: true } } } });
  if (!ficha || !(r.organizacional || ficha.sedes.some(s => r.ids.has(s.sedeId)))) throw new AccesoDenegado();
}

/** La administración las carga por alguien sin acceso al sistema, o reemplaza una que no se lee. */
export async function subirFotosDni(db: Database, actorId: string, organizacionId: string, profesionalId: string, archivos: ArchivosDni) {
  await exigirAdministra(db, actorId, organizacionId, profesionalId);
  const fotos = await procesarFotosDni(archivos);
  if (!Object.keys(fotos).length) throw new DatosInvalidos("Elegí al menos una foto");
  await db.$transaction(async tx => {
    await exigirAdministra(tx, actorId, organizacionId, profesionalId);
    await tx.$queryRaw`SELECT id FROM "Profesional" WHERE id = ${profesionalId}::uuid FOR UPDATE`;
    await guardarFotosDniEn(tx, actorId, organizacionId, profesionalId, fotos);
  });
}

/** Una foto, para mostrarla: la persona, la suya; si no, quien administra su ficha. */
export async function fotoDni(db: Database, actorId: string, organizacionId: string, fotoId: string) {
  exigirIds(fotoId);
  const f = await db.fotoDniStaff.findFirst({ where: { id: fotoId, organizacionId }, select: { datos: true, profesionalId: true, profesional: { select: { usuarioId: true } } } });
  if (!f) throw new AccesoDenegado();
  if (f.profesional.usuarioId !== actorId) await exigirAdministra(db, actorId, organizacionId, f.profesionalId);
  return f.datos;
}

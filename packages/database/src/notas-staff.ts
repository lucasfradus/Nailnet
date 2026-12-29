// Notas del staff a la administración (doc 63; D38, pedido del usuario el 2026-12-28). Quien entra con su usuario del
// staff deja una nota («falta crema descontracturante») y a la administración de esa sede le aparece como incidencia,
// con quién, qué y cuándo. La nota no cambia: verla, resolverla o reabrirla son acciones de la bandeja (incidencias.ts).
import { AccesoDenegado } from "@nailnet/domain";
import { estadoIncidencia, normalizarNota, validarNotaStaff } from "@nailnet/domain/incidencias";
import type { Database } from "./client.ts";
import { DatosInvalidos, auditar, exigirIds } from "./access.ts";
import { profesionalPropia } from "./liquidaciones.ts";

/** Cuántas notas propias se listan, de la más nueva a la más vieja. */
const MIAS = 30;

/** Deja una nota para la administración de una sede donde trabaja quien entra. */
export async function enviarNotaStaff(db: Database, actorId: string, organizacionId: string, datos: { sedeId: string; texto: string }) {
  exigirIds(datos.sedeId);
  const error = validarNotaStaff(datos.texto);
  if (error) throw new DatosInvalidos(error);
  return db.$transaction(async tx => {
    const propia = await profesionalPropia(tx, actorId, organizacionId);
    if (!propia) throw new AccesoDenegado();
    const trabaja = await tx.profesionalSede.findFirst({
      where: { organizacionId, profesionalId: propia.id, sedeId: datos.sedeId, activo: true, sede: { activo: true }, profesional: { activo: true } }, select: { sedeId: true },
    });
    if (!trabaja) throw new DatosInvalidos("No trabajás en esa sede");
    const nota = await tx.notaStaff.create({ data: { organizacionId, sedeId: datos.sedeId, profesionalId: propia.id, autorId: actorId, texto: normalizarNota(datos.texto) }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, "staff.nota.enviar", "NotaStaff", nota.id, { sedeId: datos.sedeId });
    return nota;
  });
}

/**
 * Las últimas notas de quien entra, con su estado, y las sedes a las que puede escribir. Lo que la administración anota
 * al resolver es interno: no se devuelve. null: su usuario no está vinculado a una ficha del staff.
 */
export async function misNotasStaff(db: Database, actorId: string, organizacionId: string) {
  const propia = await profesionalPropia(db, actorId, organizacionId);
  if (!propia) return null;
  const [notas, sedes] = await Promise.all([
    db.notaStaff.findMany({ where: { organizacionId, profesionalId: propia.id }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: MIAS, select: { id: true, texto: true, createdAt: true, sede: { select: { nombre: true } } } }),
    db.profesionalSede.findMany({ where: { organizacionId, profesionalId: propia.id, activo: true, sede: { activo: true }, profesional: { activo: true } }, orderBy: { sede: { nombre: "asc" } }, select: { sede: { select: { id: true, nombre: true } } } }),
  ]);
  const acciones = notas.length ? await db.accionIncidencia.findMany({ where: { fuente: "NOTA", entidadId: { in: notas.map(n => n.id) } }, select: { entidadId: true, accion: true, marcaFuente: true, createdAt: true } }) : [];
  return {
    notas: notas.map(n => ({
      id: n.id, texto: n.texto, fecha: n.createdAt, sede: n.sede.nombre,
      estado: estadoIncidencia(n.createdAt, acciones.filter(a => a.entidadId === n.id).map(a => ({ accion: a.accion, marcaFuente: a.marcaFuente, fecha: a.createdAt }))),
    })),
    sedes: sedes.map(s => s.sede),
  };
}

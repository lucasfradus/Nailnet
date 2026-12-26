// Doc 60 (D35, definido con el usuario el 2026-12-26) · Recibos que firma el staff, en reemplazo del papel.
// - `pagarLiquidacion` deja el recibo escrito, sin firmar. Lo firma la persona con su acceso.
// - Antes de firmar puede avisar «No lo recibí» o «El monto no coincide»; lo ven el dueño y la administración.
// - Quien no tiene usuario firma a mano, y la administración de la sede lo acredita con una foto opcional.
// - Recibo, firma y avisos son de solo inserción (triggers). No firmar no bloquea nada.
import { AccesoDenegado, cubreSede, tienePermiso, type Permiso, type PermisoComision } from "@nailnet/domain";
import { validarFirmaDibujada } from "@nailnet/domain/consentimiento-staff";
import { estadoRecibo, validarObservacion, type ContenidoReciboPago, type TipoRecibo } from "@nailnet/domain/recibos-staff";
import type { ContenidoReciboUniforme } from "@nailnet/domain/uniformes";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds, mapaSedes, sedesConPermiso } from "./access.ts";
import { procesarImagen } from "./imagenes.ts";

type Cliente = Database | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
/** Quién administra los recibos de una sede: los de pago, quien ve sus liquidaciones; los de uniforme, quien administra la ficha. */
const PERMISO: Record<TipoRecibo, Permiso | PermisoComision> = { PAGO: "comision:configurar", UNIFORME: "profesional:administrar" };
const recortar = (v: string | null | undefined, max: number) => (v ? v.slice(0, max) : null);

const selAcceso = { id: true, sedeId: true, profesionalId: true, tipo: true, profesional: { select: { usuarioId: true, legajo: { select: { dni: true, email: true } } } }, firma: { select: { tipo: true } }, entrega: { select: { anulacion: { select: { entregaId: true } } } } } satisfies Prisma.ReciboStaffSelect;

/** El recibo y qué es el actor para él: la persona (su usuario está vinculado a la ficha) o la administración de la sede. */
async function acceder(db: Cliente, actorId: string, organizacionId: string, reciboId: string) {
  exigirIds(reciboId);
  // Primero la membresía: sin acceso vigente a la organización no se ve ni el propio.
  const [actor, franquiciadoDe] = [await asignacionesActor(db, actorId, organizacionId), await mapaSedes(db, organizacionId)];
  const r = await db.reciboStaff.findFirst({ where: { id: reciboId, organizacionId }, select: selAcceso });
  if (!r) throw new AccesoDenegado();
  const persona = r.profesional.usuarioId === actorId;
  const administra = actor.some(a => tienePermiso(a, PERMISO[r.tipo]) && cubreSede(a, r.sedeId, franquiciadoDe));
  if (!persona && !administra) throw new AccesoDenegado();
  return { ...r, persona, administra, anulado: !!r.entrega?.anulacion };
}

/** Serializa la firma, la acreditación y los avisos de un mismo recibo. */
async function bloquear(tx: Tx, actorId: string, organizacionId: string, reciboId: string) {
  exigirIds(reciboId);
  await tx.$queryRaw`SELECT id FROM "ReciboStaff" WHERE id = ${reciboId}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  return acceder(tx, actorId, organizacionId, reciboId);
}

const ANULADO = "Esta entrega se anuló: no hace falta firmar el recibo";

// ─── Firma y avisos ───────────────────────────────────────────────────────────

/**
 * La persona firma. `dni` es el que le mostró la pantalla: si el legajo cambió mientras tanto, lo que firmaría no es lo
 * que leyó. Un doble envío no es un error: queda la primera firma.
 */
export async function firmarRecibo(db: Database, actorId: string, organizacionId: string, reciboId: string, datos: { firma: string; dni: string | null; ip?: string | null; userAgent?: string | null }) {
  const f = validarFirmaDibujada(datos.firma);
  if ("error" in f) throw new DatosInvalidos(f.error);
  await db.$transaction(async tx => {
    const r = await bloquear(tx, actorId, organizacionId, reciboId);
    if (!r.persona) throw new AccesoDenegado();
    if (r.firma) return;
    if (r.anulado) throw new DatosInvalidos(ANULADO);
    const dni = r.profesional.legajo?.dni ?? null;
    if ((datos.dni || null) !== dni) throw new DatosInvalidos("Tu DNI cambió en el legajo mientras leías el recibo. Recargá la página y revisalo antes de firmar.");
    await tx.reciboStaffFirma.create({ data: { reciboId, organizacionId, tipo: "DIGITAL", usuarioId: actorId, dni, firma: Buffer.from(f.png), ip: recortar(datos.ip, 100), userAgent: recortar(datos.userAgent, 500) } });
    await auditar(tx, organizacionId, actorId, "recibo.staff.firmar", "ReciboStaff", reciboId, { tipo: "DIGITAL" });
  });
}

/** «No lo recibí», o que el monto o las prendas no coinciden. Se puede avisar más de una vez hasta que se firma. */
export async function observarRecibo(db: Database, actorId: string, organizacionId: string, reciboId: string, datos: { tipo: string; comentario: string }) {
  await db.$transaction(async tx => {
    const r = await bloquear(tx, actorId, organizacionId, reciboId);
    if (!r.persona) throw new AccesoDenegado();
    const o = validarObservacion(datos, r.tipo);
    if ("error" in o) throw new DatosInvalidos(o.error);
    if (r.anulado) throw new DatosInvalidos(ANULADO);
    if (r.firma) throw new DatosInvalidos("Ya firmaste este recibo");
    // Doble clic: el mismo aviso no se repite.
    const ultima = await tx.reciboStaffObservacion.findFirst({ where: { reciboId }, orderBy: { createdAt: "desc" }, select: { tipo: true, comentario: true } });
    if (ultima?.tipo === o.tipo && ultima.comentario === o.comentario) return;
    await tx.reciboStaffObservacion.create({ data: { organizacionId, reciboId, ...o, usuarioId: actorId } });
    // Sin el comentario: es texto libre.
    await auditar(tx, organizacionId, actorId, "recibo.staff.observar", "ReciboStaff", reciboId, { tipo: o.tipo });
  });
}

/** La administración acredita que la persona, que no tiene usuario, lo firmó a mano. Nadie acredita el suyo. */
export async function acreditarReciboPapel(db: Database, actorId: string, organizacionId: string, reciboId: string, foto?: Uint8Array | null) {
  if (!(await acceder(db, actorId, organizacionId, reciboId)).administra) throw new AccesoDenegado();
  // Fuera de la transacción, porque tarda. Mismo tamaño que el DNI: se tiene que leer.
  const imagen = foto?.byteLength ? (await procesarImagen(foto, "DNI")).datos : null;
  await db.$transaction(async tx => {
    const r = await bloquear(tx, actorId, organizacionId, reciboId);
    if (!r.administra) throw new AccesoDenegado();
    if (r.firma) throw new DatosInvalidos("Este recibo ya está firmado");
    if (r.anulado) throw new DatosInvalidos(ANULADO);
    if (r.profesional.usuarioId) throw new DatosInvalidos("Esa persona tiene usuario: lo firma ella desde su acceso");
    const actor = await tx.usuario.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    if (r.profesional.legajo?.email?.toLowerCase() === actor.email.toLowerCase()) throw new DatosInvalidos("No podés acreditar tu propio recibo");
    await tx.reciboStaffFirma.create({ data: { reciboId, organizacionId, tipo: "PAPEL", usuarioId: actorId, dni: r.profesional.legajo?.dni ?? null, foto: imagen } });
    await auditar(tx, organizacionId, actorId, "recibo.staff.acreditar_papel", "ReciboStaff", reciboId, { foto: !!imagen });
  });
}

// ─── Lectura ──────────────────────────────────────────────────────────────────

export async function obtenerRecibo(db: Database, actorId: string, organizacionId: string, reciboId: string) {
  const a = await acceder(db, actorId, organizacionId, reciboId);
  const r = await db.reciboStaff.findUniqueOrThrow({
    where: { id: reciboId },
    select: {
      contenido: true, createdAt: true, liquidacionId: true,
      firma: { select: { tipo: true, dni: true, firma: true, ip: true, userAgent: true, createdAt: true, usuario: { select: { nombre: true, email: true } } } },
      observaciones: { orderBy: { createdAt: "asc" }, select: { id: true, tipo: true, comentario: true, createdAt: true } },
    },
  });
  const conFoto = r.firma?.tipo === "PAPEL" && await db.reciboStaffFirma.count({ where: { reciboId, foto: { not: null } } }) > 0;
  const { firma: f } = r;
  const comun = {
    id: a.id, sedeId: a.sedeId, profesionalId: a.profesionalId, liquidacionId: r.liquidacionId, generadoEn: r.createdAt,
    // Firmado: el que tenía al firmar. Sin firmar: el del legajo de hoy.
    dni: f ? f.dni : a.profesional.legajo?.dni ?? null,
    estado: estadoRecibo({ ...r, anulado: a.anulado }), observaciones: r.observaciones,
    firma: f && { tipo: f.tipo, fecha: f.createdAt, png: f.firma ? Buffer.from(f.firma).toString("base64") : null, por: f.usuario.nombre, email: f.usuario.email, ip: f.ip, userAgent: f.userAgent, conFoto },
    esPropio: a.persona, tieneUsuario: !!a.profesional.usuarioId,
    puede: { firmar: a.persona && !f && !a.anulado, acreditar: a.administra && !f && !a.anulado && !a.profesional.usuarioId },
  };
  return a.tipo === "PAGO"
    ? { ...comun, tipo: "PAGO" as const, contenido: r.contenido as unknown as ContenidoReciboPago }
    : { ...comun, tipo: "UNIFORME" as const, contenido: r.contenido as unknown as ContenidoReciboUniforme };
}

/** La foto del papel firmado: la ven los mismos que ven el recibo. */
export async function fotoRecibo(db: Database, actorId: string, organizacionId: string, reciboId: string) {
  await acceder(db, actorId, organizacionId, reciboId);
  const f = await db.reciboStaffFirma.findUnique({ where: { reciboId }, select: { foto: true } });
  if (!f?.foto) throw new AccesoDenegado();
  return f.foto;
}

const selLista = {
  id: true, tipo: true, contenido: true, createdAt: true, entrega: { select: { anulacion: { select: { entregaId: true } } } }, sede: { select: { nombre: true } },
  profesional: { select: { id: true, usuarioId: true } }, firma: { select: { tipo: true, createdAt: true } },
  observaciones: { orderBy: { createdAt: "desc" }, take: 1, select: { tipo: true, comentario: true } },
} satisfies Prisma.ReciboStaffSelect;
function resumen(r: Prisma.ReciboStaffGetPayload<{ select: typeof selLista }>) {
  const { nombre } = r.contenido as { nombre: string };
  const comun = {
    id: r.id, sede: r.sede.nombre, profesional: { id: r.profesional.id, nombre, conUsuario: !!r.profesional.usuarioId },
    estado: estadoRecibo({ ...r, anulado: !!r.entrega?.anulacion }), firmadoEn: r.firma?.createdAt ?? null, aviso: r.observaciones[0] ?? null,
  };
  if (r.tipo === "UNIFORME") {
    const c = r.contenido as unknown as ContenidoReciboUniforme;
    return { ...comun, tipo: "UNIFORME" as const, fecha: c.fecha, anterior: c.anterior, prendas: c.prendas };
  }
  const c = r.contenido as unknown as ContenidoReciboPago;
  return { ...comun, tipo: "PAGO" as const, desde: c.desde, hasta: c.hasta, pagadoEl: c.pagadoEl, total: BigInt(c.total) };
}
export type ReciboResumen = ReturnType<typeof resumen>;

/** Falta la firma: los de una entrega anulada ya no la piden. */
const SIN_FIRMAR = { firma: null, OR: [{ entregaId: null }, { entrega: { anulacion: null } }] } satisfies Prisma.ReciboStaffWhereInput;

/** Los que el actor tiene que firmar, del más viejo al más nuevo. Vacío si no tiene ficha vinculada. */
export async function misRecibosSinFirmar(db: Database, actorId: string, organizacionId: string, tipo?: TipoRecibo) {
  await asignacionesActor(db, actorId, organizacionId);
  const filas = await db.reciboStaff.findMany({ where: { organizacionId, ...tipo ? { tipo } : {}, profesional: { usuarioId: actorId }, ...SIN_FIRMAR }, orderBy: { createdAt: "asc" }, take: 100, select: selLista });
  return filas.map(resumen);
}

/** Los recibos de pago de una sede, para su administración y el dueño. */
export async function recibosDeSede(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; sinFirmar?: boolean }) {
  exigirIds(filtro.sedeId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, PERMISO.PAGO);
  if (!ids.has(filtro.sedeId)) throw new AccesoDenegado();
  const where = { organizacionId, sedeId: filtro.sedeId, tipo: "PAGO" as const };
  const [filas, sinFirmar] = await Promise.all([
    db.reciboStaff.findMany({ where: { ...where, ...filtro.sinFirmar ? { firma: null } : {} }, orderBy: { createdAt: "desc" }, take: 200, select: selLista }),
    db.reciboStaff.count({ where: { ...where, firma: null } }),
  ]);
  return { sinFirmar, lista: filas.map(resumen) };
}

/** Los que tienen un aviso sin resolver, de todas las sedes que administra el actor. null si no administra ninguna. */
export async function recibosObservados(db: Database, actorId: string, organizacionId: string) {
  const [pagos, uniformes] = [await sedesConPermiso(db, actorId, organizacionId, PERMISO.PAGO), await sedesConPermiso(db, actorId, organizacionId, PERMISO.UNIFORME)];
  if (!pagos.ids.size && !uniformes.ids.size) return null;
  const alcance = [{ tipo: "PAGO" as const, sedeId: { in: [...pagos.ids] } }, { tipo: "UNIFORME" as const, sedeId: { in: [...uniformes.ids] } }];
  const filas = await db.reciboStaff.findMany({ where: { organizacionId, AND: [{ OR: alcance }, SIN_FIRMAR], observaciones: { some: {} } }, orderBy: { createdAt: "asc" }, take: 100, select: selLista });
  return filas.map(resumen);
}

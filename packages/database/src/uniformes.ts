// Doc 61 (D36, definido con el usuario el 2026-12-26) · Uniformes del staff: entregas, devoluciones y qué tiene cada uno.
// - Cada prenda y talle es un producto del Stock (doc 26): compras, ajustes y transferencias son los de siempre.
// - Entrega quien administra la ficha en esa sede (`profesional:administrar`), a alguien activo que trabaja ahí.
// - La entrega, su egreso de stock y su recibo (doc 60) van en la misma transacción: si no alcanza, no queda nada.
// - Nada se edita ni se borra (triggers): una entrega mal cargada se anula con motivo y devuelve el stock.
import { AccesoDenegado, cubreSede, tienePermiso, type Permiso } from "@nailnet/domain";
import { estadoRecibo } from "@nailnet/domain/recibos-staff";
import { desdeDecimal } from "@nailnet/domain/stock";
import { PRENDAS, TALLES, agruparPrendas, nombrePrenda, ordenPrenda, proponerJuego, validarBaja, validarFechaUniforme, validarMotivoUniforme, validarNota, validarPrendas, type ContenidoReciboUniforme, type LineaUniforme, type Prenda, type Talle } from "@nailnet/domain/uniformes";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds, mapaSedes, sedesConPermiso } from "./access.ts";
import { hoyEnSede, nombreCompleto } from "./liquidaciones.ts";
import { conReintento } from "./reservas.ts";
import { egresarUniformes, ingresarUniforme, reponerUniformes } from "./stock.ts";

type Cliente = Database | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
const PERMISO: Permiso = "profesional:administrar";
const texto = (d: Date) => d.toISOString().slice(0, 10);
const aFecha = (f: string) => new Date(`${f}T00:00:00Z`);
const valido = <T extends object>(r: T | { error: string }): T => { if ("error" in r) throw new DatosInvalidos(r.error as string); return r as T; };

async function exigirSede(db: Cliente, actorId: string, organizacionId: string, sedeId: string) {
  const [actor, franquiciadoDe] = [await asignacionesActor(db, actorId, organizacionId), await mapaSedes(db, organizacionId)];
  if (!actor.some(a => tienePermiso(a, PERMISO) && cubreSede(a, sedeId, franquiciadoDe))) throw new AccesoDenegado();
}

/** Los 12 productos (prenda × talle) de la organización. La migración los creó; una organización nueva, la primera vez. */
async function prendasDe(db: Cliente, organizacionId: string) {
  const leer = () => db.producto.findMany({ where: { organizacionId, prenda: { not: null } }, select: { id: true, prenda: true, talle: true } });
  let filas = await leer();
  if (filas.length < PRENDAS.length * TALLES.length) {
    await db.$executeRaw`SELECT "asegurar_prendas_uniforme"(${organizacionId}::uuid)`;
    filas = await leer();
  }
  return filas.map(p => ({ id: p.id, prenda: p.prenda as Prenda, talle: p.talle as Talle })).sort(ordenPrenda);
}

// ─── Operaciones ──────────────────────────────────────────────────────────────

export type DatosEntrega = {
  /** Lo genera la pantalla: un doble envío no entrega dos veces. */
  id: string;
  sedeId: string; profesionalId: string; fecha: string; prendas: { prenda: string; talle: string; cantidad: string | number }[]; nota?: string | null;
  /** Ya lo tenía: no descuenta stock. */
  anterior?: boolean;
};

export async function entregarUniforme(db: Database, actorId: string, organizacionId: string, datos: DatosEntrega) {
  exigirIds(datos.id, datos.sedeId, datos.profesionalId);
  const { lineas } = valido(validarPrendas(datos.prendas)), { nota } = valido(validarNota(datos.nota));
  const anterior = !!datos.anterior;
  return conReintento(() => db.$transaction(async tx => {
    await exigirSede(tx, actorId, organizacionId, datos.sedeId);
    // Lock de la ficha: serializa dos envíos iguales y una baja de la persona al mismo tiempo.
    await tx.$queryRaw`SELECT id FROM "Profesional" WHERE id = ${datos.profesionalId}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
    const persona = await tx.profesional.findFirst({ where: { id: datos.profesionalId, organizacionId }, select: { nombre: true, apellido: true, activo: true, sedes: { where: { sedeId: datos.sedeId }, select: { activo: true, sede: { select: { nombre: true, activo: true } } } } } });
    const vinculo = persona?.sedes[0];
    if (!persona || !vinculo) throw new AccesoDenegado();
    const productos = new Map((await prendasDe(tx, organizacionId)).map(p => [nombrePrenda(p), p.id]));
    const items = lineas.map(l => ({ productoId: productos.get(nombrePrenda(l))!, cantidad: l.cantidad }));

    const previa = await tx.entregaUniforme.findUnique({ where: { id: datos.id }, select: { organizacionId: true, sedeId: true, profesionalId: true, anterior: true, fecha: true, items: { select: { productoId: true, cantidad: true } }, recibo: { select: { id: true } } } });
    if (previa) {
      const igual = previa.organizacionId === organizacionId && previa.sedeId === datos.sedeId && previa.profesionalId === datos.profesionalId && previa.anterior === anterior && texto(previa.fecha) === datos.fecha
        && previa.items.length === items.length && items.every(i => previa.items.some(p => p.productoId === i.productoId && p.cantidad === i.cantidad));
      if (!igual) throw new DatosInvalidos("Esa entrega ya se registró. Recargá la página para cargar otra");
      return { id: datos.id, reciboId: previa.recibo!.id };
    }
    if (!persona.activo) throw new DatosInvalidos(`${persona.nombre} está inactivo: solo se entregan uniformes a personas activas`);
    if (!vinculo.activo || !vinculo.sede.activo) throw new DatosInvalidos(`${persona.nombre} no trabaja en esa sede`);
    const error = validarFechaUniforme(datos.fecha, await hoyEnSede(tx, datos.sedeId));
    if (error) throw new DatosInvalidos(error);

    await tx.entregaUniforme.create({ data: { id: datos.id, organizacionId, sedeId: datos.sedeId, profesionalId: datos.profesionalId, fecha: aFecha(datos.fecha), anterior, nota, actorId } });
    const creados = await tx.entregaUniformeItem.createManyAndReturn({ data: items.map(i => ({ organizacionId, entregaId: datos.id, ...i })), select: { id: true, productoId: true, cantidad: true } });
    if (!anterior) await egresarUniformes(tx, actorId, organizacionId, datos.sedeId, creados.map(c => ({ productoId: c.productoId, cantidad: c.cantidad, entregaItemId: c.id })));
    const { nombre: organizacion } = await tx.organizacion.findUniqueOrThrow({ where: { id: organizacionId }, select: { nombre: true } });
    const contenido: ContenidoReciboUniforme = { organizacion, sede: vinculo.sede.nombre, nombre: nombreCompleto(persona), fecha: datos.fecha, anterior, prendas: lineas, nota };
    const recibo = await tx.reciboStaff.create({ data: { organizacionId, sedeId: datos.sedeId, profesionalId: datos.profesionalId, tipo: "UNIFORME", entregaId: datos.id, contenido }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, "uniforme.entregar", "EntregaUniforme", datos.id, { sedeId: datos.sedeId, profesionalId: datos.profesionalId, fecha: datos.fecha, anterior, prendas: lineas });
    return { id: datos.id, reciboId: recibo.id };
  }));
}

/** Una entrega con sus prendas, bajo lock: serializa anularla y dar de baja sus prendas. */
async function bloquearEntrega(tx: Tx, actorId: string, organizacionId: string, entregaId: string) {
  exigirIds(entregaId);
  await tx.$queryRaw`SELECT id FROM "EntregaUniforme" WHERE id = ${entregaId}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  const e = await tx.entregaUniforme.findFirst({ where: { id: entregaId, organizacionId }, select: { id: true, sedeId: true, fecha: true, anulacion: { select: { entregaId: true } }, recibo: { select: { id: true } }, items: { select: { id: true, productoId: true, cantidad: true, bajas: { select: { id: true, tipo: true, cantidad: true } } } } } });
  if (!e) throw new AccesoDenegado();
  await exigirSede(tx, actorId, organizacionId, e.sedeId);
  return e;
}

/** Una entrega mal cargada: se anula entera, devuelve el stock y su recibo ya no pide firma. */
export async function anularEntregaUniforme(db: Database, actorId: string, organizacionId: string, entregaId: string, motivoTexto: string) {
  const { motivo } = valido(validarMotivoUniforme(motivoTexto));
  await conReintento(() => db.$transaction(async tx => {
    const e = await bloquearEntrega(tx, actorId, organizacionId, entregaId);
    if (e.anulacion) throw new DatosInvalidos("La entrega ya está anulada");
    if (e.items.some(i => i.bajas.length)) throw new DatosInvalidos("No se puede anular: ya se devolvió o se dio de baja alguna prenda de esa entrega");
    // El mismo lock que toma la firma: no se firma una entrega mientras se anula.
    if (e.recibo) await tx.$queryRaw`SELECT id FROM "ReciboStaff" WHERE id = ${e.recibo.id}::uuid FOR UPDATE`;
    await tx.anulacionEntregaUniforme.create({ data: { entregaId, organizacionId, motivo, actorId } });
    await reponerUniformes(tx, actorId, organizacionId, entregaId, motivo);
    await auditar(tx, organizacionId, actorId, "uniforme.anular", "EntregaUniforme", entregaId, { motivo });
  }));
}

/** Devolución (vuelve al stock o se descarta), rotura o pérdida de una prenda entregada. */
export async function darDeBajaUniforme(db: Database, actorId: string, organizacionId: string, entregaItemId: string, datos: { /** Como en la entrega. */ id: string; tipo: string; cantidad: string; fecha: string; motivo?: string | null }) {
  exigirIds(entregaItemId, datos.id);
  const donde = await db.entregaUniformeItem.findFirst({ where: { id: entregaItemId, organizacionId }, select: { entregaId: true } });
  if (!donde) throw new AccesoDenegado();
  await conReintento(() => db.$transaction(async tx => {
    const e = await bloquearEntrega(tx, actorId, organizacionId, donde.entregaId);
    const item = e.items.find(i => i.id === entregaItemId)!;
    if (item.bajas.some(b => b.id === datos.id)) return;
    if (e.anulacion) throw new DatosInvalidos("La entrega está anulada");
    const b = valido(validarBaja(datos, item.cantidad - item.bajas.reduce((s, x) => s + x.cantidad, 0)));
    const error = validarFechaUniforme(datos.fecha, await hoyEnSede(tx, e.sedeId), texto(e.fecha));
    if (error) throw new DatosInvalidos(error);
    await tx.bajaUniforme.create({ data: { id: datos.id, organizacionId, entregaItemId, ...b, fecha: aFecha(datos.fecha), actorId } });
    if (b.tipo === "DEVOLUCION") await ingresarUniforme(tx, actorId, organizacionId, e.sedeId, { productoId: item.productoId, cantidad: b.cantidad, bajaUniformeId: datos.id, motivo: b.motivo });
    await auditar(tx, organizacionId, actorId, "uniforme.baja", "BajaUniforme", datos.id, { entregaId: e.id, productoId: item.productoId, ...b, fecha: datos.fecha });
  }));
}

// ─── Lectura ──────────────────────────────────────────────────────────────────

const selEntrega = {
  id: true, sedeId: true, fecha: true, anterior: true, nota: true, createdAt: true, sede: { select: { nombre: true } }, anulacion: { select: { motivo: true, createdAt: true } },
  recibo: { select: { id: true, firma: { select: { tipo: true } }, observaciones: { take: 1, select: { id: true } } } },
  items: { select: { id: true, cantidad: true, producto: { select: { prenda: true, talle: true } }, bajas: { orderBy: { createdAt: "asc" }, select: { id: true, tipo: true, cantidad: true, fecha: true, motivo: true } } } },
} satisfies Prisma.EntregaUniformeSelect;
type FilaEntrega = Prisma.EntregaUniformeGetPayload<{ select: typeof selEntrega }>;
const ORDEN = [{ fecha: "desc" }, { createdAt: "desc" }] satisfies Prisma.EntregaUniformeOrderByWithRelationInput[];

function vista(e: FilaEntrega) {
  return {
    id: e.id, sedeId: e.sedeId, sede: e.sede.nombre, fecha: texto(e.fecha), anterior: e.anterior, nota: e.nota, anulada: e.anulacion && { motivo: e.anulacion.motivo, fecha: e.anulacion.createdAt },
    recibo: e.recibo && { id: e.recibo.id, estado: estadoRecibo({ ...e.recibo, anulado: !!e.anulacion }) },
    prendas: e.items.map(i => ({
      itemId: i.id, prenda: i.producto.prenda as Prenda, talle: i.producto.talle as Talle, cantidad: i.cantidad,
      quedan: e.anulacion ? 0 : i.cantidad - i.bajas.reduce((s, b) => s + b.cantidad, 0),
      bajas: i.bajas.map(b => ({ id: b.id, tipo: b.tipo, cantidad: b.cantidad, fecha: texto(b.fecha), motivo: b.motivo })),
    })).sort(ordenPrenda),
  };
}
type VistaEntrega = ReturnType<typeof vista>;
/** Lo que tiene hoy: lo entregado y no anulado, menos las bajas. */
const tieneHoy = (es: VistaEntrega[]): LineaUniforme[] => agruparPrendas(es.flatMap(e => e.prendas.map(p => ({ prenda: p.prenda, talle: p.talle, cantidad: p.quedan }))));
const ultima = (es: VistaEntrega[]) => es.find(e => !e.anulada)?.fecha ?? null;
const faltaFirmar = (e: VistaEntrega) => e.recibo?.estado === "PENDIENTE" || e.recibo?.estado === "OBSERVADO";

/**
 * Los uniformes de una persona: lo que tiene, desde cuándo y su historial. Los ve ella misma (`profesionalId` null) y
 * quien administra su ficha. La administración ve también lo que recibió en otra sede, para no entregarle de más, pero
 * solo opera sobre las suyas.
 */
export async function uniformesDePersona(db: Database, actorId: string, organizacionId: string, profesionalId: string | null) {
  exigirIds(profesionalId);
  const { ids, organizacional } = await sedesConPermiso(db, actorId, organizacionId, PERMISO);
  const p = await db.profesional.findFirst({
    where: { organizacionId, ...profesionalId ? { id: profesionalId } : { usuarioId: actorId } },
    select: { id: true, nombre: true, apellido: true, activo: true, usuarioId: true, sedes: { select: { sedeId: true, activo: true, sede: { select: { nombre: true, activo: true } } } }, uniformes: { orderBy: ORDEN, select: selEntrega } },
  });
  if (!p) { if (profesionalId) throw new AccesoDenegado(); return null; }
  const esPropio = p.usuarioId === actorId, administra = organizacional || p.sedes.some(s => ids.has(s.sedeId));
  if (!esPropio && !administra) throw new AccesoDenegado();
  // Desde su acceso solo mira: operar, desde la ficha.
  const opera = (sedeId: string) => profesionalId !== null && ids.has(sedeId);
  const entregas = p.uniformes.map(vista);
  const talle: Partial<Record<Prenda, Talle>> = {};
  for (const e of entregas) if (!e.anulada) for (const x of e.prendas) talle[x.prenda] ??= x.talle;
  const sedes = p.activo ? p.sedes.filter(s => s.activo && s.sede.activo && opera(s.sedeId)) : [];
  const stock = await Promise.all(sedes.map(async s => ({ id: s.sedeId, nombre: s.sede.nombre, hoy: await hoyEnSede(db, s.sedeId), stock: await stockDe(db, organizacionId, s.sedeId) })));
  return {
    persona: { id: p.id, nombre: nombreCompleto(p), activo: p.activo }, tiene: tieneHoy(entregas), ultimaEntrega: ultima(entregas), propuesta: proponerJuego(talle),
    /** Dónde le puede entregar quien mira, con el stock de cada talle. */
    sedes: stock,
    entregas: entregas.map(e => {
      const puede = opera(e.sedeId) && !e.anulada, sinBajas = e.prendas.every(x => !x.bajas.length);
      return { ...e, recibo: esPropio || ids.has(e.sedeId) ? e.recibo : null, puede: { darDeBaja: puede && e.prendas.some(x => x.quedan > 0), anular: puede && sinBajas } };
    }),
  };
}

async function stockDe(db: Cliente, organizacionId: string, sedeId: string) {
  const prendas = await prendasDe(db, organizacionId);
  const saldos = new Map((await db.stockSede.findMany({ where: { sedeId, productoId: { in: prendas.map(p => p.id) } }, select: { productoId: true, cantidad: true } })).map(s => [s.productoId, Number(desdeDecimal(s.cantidad.toFixed(3)) / 1000n)]));
  return prendas.map(p => ({ productoId: p.id, prenda: p.prenda, talle: p.talle, cantidad: saldos.get(p.id) ?? 0 }));
}

/**
 * Los uniformes de una sede, para quien administra las fichas ahí: el stock por prenda y talle, y el staff con lo que
 * tiene cada uno. Suma a quien ya no trabaja en la sede pero todavía tiene prendas entregadas por ella.
 */
export async function uniformesDeSede(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  exigirIds(sedeId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, PERMISO);
  if (!ids.has(sedeId)) throw new AccesoDenegado();
  const [stock, filas] = await Promise.all([
    stockDe(db, organizacionId, sedeId),
    db.profesional.findMany({
      where: { organizacionId, OR: [{ activo: true, sedes: { some: { sedeId, activo: true } } }, { uniformes: { some: { sedeId } } }] }, orderBy: [{ nombre: "asc" }, { apellido: "asc" }],
      select: { id: true, nombre: true, apellido: true, activo: true, usuarioId: true, sedes: { where: { sedeId, activo: true }, select: { sedeId: true } }, uniformes: { orderBy: ORDEN, select: selEntrega } },
    }),
  ]);
  const staff = filas.map(p => {
    const entregas = p.uniformes.map(vista), deAca = entregas.filter(e => e.sedeId === sedeId);
    return {
      id: p.id, nombre: nombreCompleto(p), trabaja: p.activo && p.sedes.length > 0, conUsuario: !!p.usuarioId, tiene: tieneHoy(entregas), ultimaEntrega: ultima(entregas),
      /** Recibos de uniforme de esta sede sin firmar. */
      sinFirmar: deAca.filter(faltaFirmar).map(e => e.recibo!.id), debe: tieneHoy(deAca).length > 0,
    };
  }).filter(p => p.trabaja || p.debe);
  return { stock, staff, sinUniforme: staff.filter(p => p.trabaja && !p.tiene.length).length };
}

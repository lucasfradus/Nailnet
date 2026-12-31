// Packs de sesiones (reunión con Sicurella del 2026-12-28; doc 69, D45). Un pack es personal, se usa en la sede donde
// se compró y vence contando desde el primer turno. La venta vive en ventas.ts (es un ítem de venta) y los turnos en
// reservas.ts; acá, el catálogo, las sesiones y qué les pasa cuando el turno cambia.
//
// Orden de locks: profesionales → venta → pack → saldo a favor → stock → caja. El pack bloqueado serializa dos sesiones
// simultáneas; si algo se escapara, los índices únicos y los triggers de la migración no dejan pasar una de más.
import { AccesoDenegado } from "@nailnet/domain";
import { cancelableConfirmado } from "@nailnet/contracts/publico";
import { aLocal } from "@nailnet/domain/agenda";
import { importe } from "@nailnet/domain/catalogo";
import { desdePorcentajeDecimal, porcentajeDecimal } from "@nailnet/domain/comisiones";
import { aAjuste, precioDelMedio } from "@nailnet/domain/medios-pago";
import { numeroLibre, problemaDeFecha, resumenPack, textoSesiones, totalSesiones, validarPack, type DatosPack, type SesionDePack } from "@nailnet/domain/packs";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds, sedesConPermiso } from "./access.ts";
import { asignacion, conCorrecciones, nombrePersona } from "./asignacion-venta.ts";
import { centavos, exigirSedeVenta, hayCajaAbierta } from "./caja.ts";
import { plazoCancelacionOnline } from "./configuracion.ts";
import { mediosHabilitados, redondeoSede } from "./medios-pago.ts";

type Tx = Prisma.TransactionClient;
type Cliente = Database | Tx;
const pct = (d: Prisma.Decimal | null) => (d === null ? null : desdePorcentajeDecimal(d.toFixed(2)));
const esUnico = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

// ─── Catálogo de la sede ──────────────────────────────────────────────────────

async function exigirCatalogo(db: Cliente, actorId: string, organizacionId: string, sedeId: string, permiso: "sede:leer" | "catalogo:precios") {
  exigirIds(sedeId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, permiso);
  if (!ids.has(sedeId)) throw new AccesoDenegado();
}

/** Los packs de la sede y los servicios con los que se pueden armar. */
export async function listarPacks(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  await exigirCatalogo(db, actorId, organizacionId, sedeId, "sede:leer");
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "catalogo:precios");
  const [packs, servicios, medios, redondeo] = await Promise.all([
    db.pack.findMany({ where: { organizacionId, sedeId }, include: { servicio: { select: { nombre: true } }, _count: { select: { vendidos: { where: { ventaId: { not: null }, anuladoEn: null } } } } }, orderBy: [{ activo: "desc" }, { nombre: "asc" }] }),
    db.servicio.findMany({ where: { organizacionId, activo: true, sedes: { some: { sedeId, habilitado: true } } }, select: { id: true, nombre: true, duracionMinutos: true, categoria: { select: { nombre: true } } }, orderBy: [{ categoria: { orden: "asc" } }, { nombre: "asc" }] }),
    mediosHabilitados(db, organizacionId, sedeId), redondeoSede(db, organizacionId, sedeId),
  ]);
  const efectivo = medios.find(m => m.tipo === "EFECTIVO");
  return {
    puedeEditar: ids.has(sedeId),
    packs: packs.map(p => ({
      id: p.id, nombre: p.nombre, servicioId: p.servicioId, servicio: p.servicio.nombre, sesionesPagas: p.sesionesPagas, sesionesBonificadas: p.sesionesBonificadas, sesiones: textoSesiones(p),
      precio: p.precio.toFixed(2), precioEfectivo: importe(precioDelMedio(centavos(p.precio), efectivo?.ajuste ?? 0n, redondeo, null)), vigenciaDias: p.vigenciaDias,
      comisionSesionPct: pct(p.comisionSesionPct), comisionVentaPct: pct(p.comisionVentaPct), reservableOnline: p.reservableOnline, activo: p.activo, vendidos: p._count.vendidos,
    })),
    servicios: servicios.map(s => ({ id: s.id, nombre: s.nombre, categoria: s.categoria.nombre, duracionMinutos: s.duracionMinutos })),
  };
}

/** Alta o edición. Lo ya vendido no cambia: cada pack comprado guarda sus condiciones. */
export async function guardarPack(db: Database, actorId: string, organizacionId: string, sedeId: string, datos: DatosPack, packId?: string | null) {
  exigirIds(packId, datos.servicioId || null);
  const v = validarPack(datos);
  try {
    return await db.$transaction(async tx => {
      await exigirCatalogo(tx, actorId, organizacionId, sedeId, "catalogo:precios");
      if ("error" in v) throw new DatosInvalidos(v.error);
      const d = v.datos;
      if (!await tx.servicio.count({ where: { id: d.servicioId, organizacionId, activo: true, sedes: { some: { sedeId, habilitado: true } } } })) throw new DatosInvalidos("Ese servicio no está habilitado en la sede");
      const data = {
        nombre: d.nombre, servicioId: d.servicioId, sesionesPagas: d.sesionesPagas, sesionesBonificadas: d.sesionesBonificadas, precio: importe(d.precio), vigenciaDias: d.vigenciaDias,
        comisionSesionPct: d.comisionSesion === null ? null : porcentajeDecimal(d.comisionSesion), comisionVentaPct: d.comisionVenta === null ? null : porcentajeDecimal(d.comisionVenta),
        reservableOnline: d.reservableOnline, activo: d.activo,
      };
      const previo = packId ? await tx.pack.findFirst({ where: { id: packId, organizacionId, sedeId } }) : null;
      if (packId && !previo) throw new AccesoDenegado();
      const { id } = previo ? await tx.pack.update({ where: { id: previo.id }, data, select: { id: true } }) : await tx.pack.create({ data: { organizacionId, sedeId, ...data }, select: { id: true } });
      await auditar(tx, organizacionId, actorId, previo ? "pack.editar" : "pack.crear", "Pack", id, {
        sedeId, ...data, ...(previo ? { antes: { nombre: previo.nombre, servicioId: previo.servicioId, sesionesPagas: previo.sesionesPagas, sesionesBonificadas: previo.sesionesBonificadas, precio: previo.precio.toFixed(2), vigenciaDias: previo.vigenciaDias, comisionSesionPct: previo.comisionSesionPct?.toFixed(2) ?? null, comisionVentaPct: previo.comisionVentaPct?.toFixed(2) ?? null, reservableOnline: previo.reservableOnline, activo: previo.activo } } : {}),
      });
      return { id };
    });
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos("Ya hay un pack con ese nombre en la sede");
    throw e;
  }
}

// ─── Sesiones (dentro de la transacción de quien llama) ───────────────────────

const conSesiones = {
  sede: { select: { nombre: true, timezone: true } }, servicio: { select: { nombre: true, categoriaId: true } }, venta: { select: { id: true, estado: true } },
  sesiones: { orderBy: [{ inicio: "asc" as const }, { numero: "asc" as const }] },
};
type PackConSesiones = Prisma.PackClienteGetPayload<{ include: typeof conSesiones }>;
const sesionesDe = (p: PackConSesiones): SesionDePack[] => p.sesiones.map(s => ({ numero: s.numero, estado: s.estado, dia: aLocal(s.inicio, p.sede.timezone).fecha }));

async function bloquearPacks(tx: Tx, ids: string[]) {
  if (ids.length) await tx.$queryRaw`SELECT id FROM "PackCliente" WHERE id IN (${Prisma.join([...new Set(ids)].sort().map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
}
async function packBloqueado(tx: Tx, organizacionId: string, packClienteId: string): Promise<PackConSesiones> {
  exigirIds(packClienteId);
  await bloquearPacks(tx, [packClienteId]);
  const p = await tx.packCliente.findFirst({ where: { id: packClienteId, organizacionId }, include: conSesiones });
  if (!p) throw new AccesoDenegado();
  return p;
}

/** Pack de una clienta con las condiciones de hoy del catálogo. Sin `ventaId` solo el del portal, que se paga en el local. */
export async function crearPackCliente(tx: Tx, organizacionId: string, d: { packId: string; sedeId: string; clienteId: string; ventaId: string | null; actorId: string | null }) {
  exigirIds(d.packId);
  const p = await tx.pack.findFirst({ where: { id: d.packId, organizacionId, sedeId: d.sedeId } });
  if (!p) throw new AccesoDenegado();
  if (!p.activo || (!d.ventaId && !p.reservableOnline)) throw new DatosInvalidos(`El pack «${p.nombre}» ya no está a la venta`);
  if (!d.ventaId && await tx.packCliente.count({ where: { sedeId: d.sedeId, clienteId: d.clienteId, ventaId: null, anuladoEn: null } })) throw new DatosInvalidos("Ya tenés un pack reservado que se paga en el local el día del primer turno. Consultá en la sede para sumar otro.");
  return tx.packCliente.create({
    data: {
      organizacionId, sedeId: d.sedeId, clienteId: d.clienteId, packId: p.id, nombre: p.nombre, servicioId: p.servicioId, sesionesPagas: p.sesionesPagas, sesionesBonificadas: p.sesionesBonificadas,
      precio: p.precio, vigenciaDias: p.vigenciaDias, comisionSesionPct: p.comisionSesionPct, comisionVentaPct: p.comisionVentaPct, desdePortal: !d.ventaId, ventaId: d.ventaId, creadoPorId: d.actorId,
    },
    select: { id: true },
  });
}

/**
 * Pone la próxima sesión del pack en un turno. Rechaza si el pack es de otra clienta, de otra sede o de otro servicio,
 * si no está pago por completo, si no le quedan sesiones o si el turno cae fuera de la vigencia.
 * `porCobrar`: el pack se está pagando en este mismo cobro, o es el primer turno del portal.
 */
export async function asignarSesion(tx: Tx, organizacionId: string, d: { packClienteId: string; clienteId: string | null; sedeId: string; servicioId: string; reservaId: string; reservaItemId: string | null; inicio: Date; estado: "RESERVADA" | "USADA"; porCobrar?: boolean }) {
  const p = await packBloqueado(tx, organizacionId, d.packClienteId);
  if (p.clienteId !== d.clienteId) throw new DatosInvalidos("El pack es personal: solo lo usa la clienta que lo compró");
  if (p.sedeId !== d.sedeId) throw new DatosInvalidos(`El pack se usa en ${p.sede.nombre}, donde se compró`);
  if (p.anuladoEn) throw new DatosInvalidos("El pack está anulado");
  if (p.servicioId !== d.servicioId) throw new DatosInvalidos(`El pack «${p.nombre}» es de ${p.servicio.nombre}`);
  if (!d.porCobrar && p.venta?.estado !== "COMPLETADA") throw new DatosInvalidos(`El pack «${p.nombre}» todavía no está pagado por completo`);
  const sesiones = sesionesDe(p), numero = numeroLibre(p, sesiones);
  if (numero === null) throw new DatosInvalidos(`El pack «${p.nombre}» ya no tiene sesiones disponibles (${totalSesiones(p)} de ${totalSesiones(p)})`);
  const problema = problemaDeFecha(p, sesiones, aLocal(d.inicio, p.sede.timezone).fecha);
  if (problema) throw new DatosInvalidos(problema);
  return tx.sesionPack.create({ data: { organizacionId, packClienteId: p.id, numero, estado: d.estado, reservaId: d.reservaId, reservaItemId: d.reservaItemId, inicio: d.inicio }, select: { id: true, numero: true } });
}

/** Un pack del portal que se quedó sin su primer turno nunca se pagó: se da de baja solo. */
async function anularImpago(tx: Tx, packClienteId: string, motivo: string) {
  const vivas = await tx.sesionPack.count({ where: { packClienteId, estado: { in: ["RESERVADA", "USADA"] } } });
  if (!vivas) await tx.packCliente.updateMany({ where: { id: packClienteId, ventaId: null, anuladoEn: null }, data: { anuladoEn: new Date(), motivoAnulacion: motivo } });
}

async function cerrarSesion(tx: Tx, s: { id: string; packClienteId: string }, estado: "PERDIDA" | "LIBERADA", motivo: string) {
  await tx.sesionPack.update({ where: { id: s.id }, data: { estado, motivo: motivo.slice(0, 300) } });
  await anularImpago(tx, s.packClienteId, motivo.slice(0, 300));
}

/**
 * Lo que le pasa a las sesiones cuando cambia su turno. Se llama con cada evento de la reserva, así ningún camino
 * (tablero, agenda, portal, email, worker) se la saltea: atendido → usada; ausente → perdida; cancelado → vuelve si fue
 * dentro del plazo, si no se pierde; reprogramado → se muda; servicio cambiado o quitado → vuelve.
 */
export async function sesionesTrasEvento(tx: Tx, organizacionId: string, reservaId: string, e: { estadoAnterior: string | null; estadoNuevo: string; nuevaReservaId?: string | null }, ahora: Date) {
  const previas = await tx.sesionPack.findMany({ where: { organizacionId, reservaId, estado: "RESERVADA" }, select: { packClienteId: true } });
  if (!previas.length) return;
  await bloquearPacks(tx, previas.map(p => p.packClienteId));
  const sesiones = await tx.sesionPack.findMany({ where: { organizacionId, reservaId, estado: "RESERVADA" }, include: { reservaItem: { select: { posicion: true, servicioId: true } }, packCliente: { select: { servicioId: true } } } });
  const nuevos = e.nuevaReservaId ? await tx.reservaItem.findMany({ where: { organizacionId, reservaId: e.nuevaReservaId }, select: { id: true, posicion: true, servicioId: true, inicio: true } }) : [];
  for (const s of sesiones) {
    if (!s.reservaItem || s.reservaItem.servicioId !== s.packCliente.servicioId) await cerrarSesion(tx, s, "LIBERADA", "El servicio del pack se quitó o cambió en el turno");
    else if (e.nuevaReservaId) {
      const destino = nuevos.find(n => n.posicion === s.reservaItem!.posicion && n.servicioId === s.packCliente.servicioId);
      if (!destino) { await cerrarSesion(tx, s, "LIBERADA", "El servicio del pack no siguió en el turno reprogramado"); continue; }
      const p = await tx.packCliente.findUniqueOrThrow({ where: { id: s.packClienteId }, include: conSesiones });
      const problema = problemaDeFecha(p, sesionesDe({ ...p, sesiones: p.sesiones.filter(x => x.id !== s.id) }), aLocal(destino.inicio, p.sede.timezone).fecha);
      if (problema) throw new DatosInvalidos(problema);
      await tx.sesionPack.update({ where: { id: s.id }, data: { reservaId: e.nuevaReservaId, reservaItemId: destino.id, inicio: destino.inicio } });
    }
    else if (e.estadoNuevo === "ATENDIDA") await tx.sesionPack.update({ where: { id: s.id }, data: { estado: "USADA" } });
    else if (e.estadoNuevo === "AUSENTE") await cerrarSesion(tx, s, "PERDIDA", "Faltó sin cancelar");
    else if (e.estadoNuevo === "EXPIRADA") await cerrarSesion(tx, s, "LIBERADA", "El turno venció sin confirmarse");
    else if (e.estadoNuevo === "CANCELADA") {
      const aTiempo = e.estadoAnterior !== "CONFIRMADA" || cancelableConfirmado(s.inicio, await plazoCancelacionOnline(tx, organizacionId), ahora);
      await cerrarSesion(tx, s, aTiempo ? "LIBERADA" : "PERDIDA", aTiempo ? "Canceló dentro del plazo" : "Canceló fuera del plazo");
    }
  }
}

/**
 * Al cobrar un turno: las sesiones que tenía y que la comanda no usó vuelven al pack (se cobró el servicio, o no se
 * hizo). Devuelve las que quedaron para usar, por pack.
 */
export async function sesionesPorCobrar(tx: Tx, organizacionId: string, reservaId: string) {
  const where = { organizacionId, reservaId, estado: { in: ["RESERVADA", "USADA"] as ("RESERVADA" | "USADA")[] }, ventaItemId: null };
  await bloquearPacks(tx, (await tx.sesionPack.findMany({ where, select: { packClienteId: true } })).map(s => s.packClienteId));
  return tx.sesionPack.findMany({ where, select: { id: true, packClienteId: true, reservaItemId: true, estado: true }, orderBy: { numero: "asc" } });
}
export const liberarSinUsar = (tx: Tx, s: { id: string; packClienteId: string }) => cerrarSesion(tx, s, "LIBERADA", "No se usó al cobrar el turno");

/** Precio en efectivo del pack en la sede: la base de la comisión de su venta. */
export async function efectivoDelPack(tx: Tx, organizacionId: string, sedeId: string, lista: bigint) {
  const efectivo = await tx.medioPagoSede.findFirst({ where: { organizacionId, sedeId, tipo: "EFECTIVO" }, orderBy: [{ habilitado: "desc" }, { orden: "asc" }, { createdAt: "asc" }], select: { ajustePct: true } });
  return precioDelMedio(lista, efectivo ? aAjuste(efectivo.ajustePct.toFixed(2)) ?? 0n : 0n, await redondeoSede(tx, organizacionId, sedeId), null);
}

/**
 * A quién le corresponde la comisión de la venta: la última persona del staff que le hizo un servicio de la misma
 * categoría que el del pack, en la sede y antes de `antes` (sin indicar, hasta ahora). null: nadie la había atendido, no se le paga a nadie.
 * [SUPUESTO] «masajista» = quien le hizo algo de la categoría del pack (los masajes son «Tratamientos Corporales»).
 */
export async function ultimaQueAtendio(tx: Tx, organizacionId: string, d: { clienteId: string; sedeId: string; servicioId: string; antes?: Date | null; exceptoReservaId?: string | null }): Promise<string | null> {
  const { categoriaId } = await tx.servicio.findUniqueOrThrow({ where: { id: d.servicioId }, select: { categoriaId: true } });
  const deCategoria = { servicio: { categoriaId } };
  const reservas = await tx.reserva.findMany({
    where: {
      organizacionId, sedeId: d.sedeId, clienteId: d.clienteId, estado: "ATENDIDA", ...(d.exceptoReservaId ? { id: { not: d.exceptoReservaId } } : {}), ...(d.antes ? { items: { some: { inicio: { lt: d.antes } } } } : {}),
      OR: [{ items: { some: deCategoria } }, { ventas: { some: { estado: { not: "ANULADA" }, items: { some: deCategoria } } } }],
    },
    select: {
      items: { orderBy: { inicio: "asc" }, select: { inicio: true, profesionalId: true, servicio: { select: { categoriaId: true } } } },
      ventas: { where: { estado: { not: "ANULADA" } }, take: 1, select: { items: { where: { tipo: "SERVICIO", ...deCategoria }, orderBy: { posicion: "asc" }, select: { profesionalId: true, comisionPct: true, correcciones: conCorrecciones } } } },
    },
  });
  // Manda la venta (con sus correcciones): dice quién lo hizo de verdad. Sin venta, el turno.
  const porFecha = reservas.sort((a, b) => b.items[0]!.inicio.getTime() - a.items[0]!.inicio.getTime());
  for (const r of porFecha) {
    const venta = r.ventas[0];
    const quien = venta ? venta.items.map(i => asignacion(i).profesionalId).at(-1) : r.items.filter(i => i.servicio.categoriaId === categoriaId).at(-1)?.profesionalId;
    if (quien) return quien;
  }
  return null;
}

/**
 * Al anular la venta que cobró un pack. No se puede si ya se usó en otra visita: primero hay que anular esos cobros.
 * El que vino del portal vuelve a quedar sin pagar, con su turno; el vendido en caja se anula y suelta sus turnos.
 */
export async function anularPackDeVenta(tx: Tx, organizacionId: string, ventaId: string, motivo: string) {
  const encontrado = await tx.packCliente.findFirst({ where: { organizacionId, ventaId, anuladoEn: null }, select: { id: true } });
  // Las sesiones que se cobraron en esta venta (de este u otro pack) quedan usadas, para volver a cobrarlas.
  const cobradas = await tx.sesionPack.findMany({ where: { organizacionId, ventaItem: { ventaId } }, select: { packClienteId: true } });
  await bloquearPacks(tx, [...cobradas.map(s => s.packClienteId), ...(encontrado ? [encontrado.id] : [])]);
  const { reservaId } = await tx.venta.findUniqueOrThrow({ where: { id: ventaId }, select: { reservaId: true } });
  await tx.sesionPack.updateMany({ where: { organizacionId, ventaItem: { ventaId } }, data: { ventaItemId: null } });
  if (!encontrado) return null;
  const p = await tx.packCliente.findUniqueOrThrow({ where: { id: encontrado.id }, include: conSesiones });
  if (p.sesiones.some(s => s.estado === "USADA" && s.reservaId !== reservaId)) throw new DatosInvalidos(`El pack «${p.nombre}» ya se usó en otra visita: no se puede anular su venta`);
  const otras = p.sesiones.filter(s => s.estado === "RESERVADA" && s.reservaId !== reservaId);
  for (const s of otras) await tx.sesionPack.update({ where: { id: s.id }, data: { estado: "LIBERADA", motivo: "Se anuló la venta del pack" } });
  const vuelve = p.desdePortal && p.sesiones.some(s => s.estado === "USADA") && !await tx.packCliente.count({ where: { sedeId: p.sedeId, clienteId: p.clienteId, ventaId: null, anuladoEn: null } });
  if (vuelve) await tx.packCliente.update({ where: { id: p.id }, data: { ventaId: null } });
  else {
    for (const s of p.sesiones.filter(x => x.estado === "USADA")) await tx.sesionPack.update({ where: { id: s.id }, data: { estado: "LIBERADA", motivo: "Se anuló la venta del pack" } });
    await tx.packCliente.update({ where: { id: p.id }, data: { anuladoEn: new Date(), motivoAnulacion: motivo.slice(0, 300) } });
  }
  return { packClienteId: p.id, vuelveASinPagar: vuelve, turnosLiberados: otras.length };
}

// ─── Recepción: devolver una sesión, vender y consultar ───────────────────────

/** Le devuelve al pack una sesión perdida (faltó o canceló tarde), con motivo. Solo la administración. */
export async function devolverSesion(db: Database, actorId: string, organizacionId: string, sesionId: string, motivo: string) {
  exigirIds(sesionId);
  const texto = motivo.normalize("NFC").trim().replace(/\s+/g, " ");
  await db.$transaction(async tx => {
    const s = await tx.sesionPack.findFirst({ where: { id: sesionId, organizacionId }, select: { packClienteId: true, packCliente: { select: { sedeId: true } } } });
    if (!s) throw new AccesoDenegado();
    if (!(await sedesConPermiso(tx, actorId, organizacionId, "comision:configurar")).ids.has(s.packCliente.sedeId)) throw new AccesoDenegado();
    if (texto.length < 3 || texto.length > 200) throw new DatosInvalidos("Escribí por qué se devuelve la sesión (3 a 200 caracteres)");
    const p = await packBloqueado(tx, organizacionId, s.packClienteId), sesion = p.sesiones.find(x => x.id === sesionId)!;
    if (p.anuladoEn) throw new DatosInvalidos("El pack está anulado");
    if (sesion.estado !== "PERDIDA") throw new DatosInvalidos("Solo se devuelve una sesión perdida");
    await tx.sesionPack.update({ where: { id: sesionId }, data: { estado: "LIBERADA", motivo: `Devuelta: ${texto}` } });
    await auditar(tx, organizacionId, actorId, "pack.devolverSesion", "PackCliente", p.id, { sesionId, numero: sesion.numero, antes: sesion.motivo, motivo: texto });
  });
}

const paraMostrar = (p: PackConSesiones, ahora: Date) => ({
  id: p.id, nombre: p.nombre, servicioId: p.servicioId, servicio: p.servicio.nombre, sedeId: p.sedeId, sede: p.sede.nombre, timezone: p.sede.timezone, sesiones: textoSesiones(p),
  precio: p.precio.toFixed(2), vigenciaDias: p.vigenciaDias, desdePortal: p.desdePortal, compradoEn: p.createdAt, ventaId: p.ventaId, ventaEstado: p.venta?.estado ?? null, anuladoEn: p.anuladoEn, motivoAnulacion: p.motivoAnulacion,
  ...resumenPack({ ...p, pagado: p.venta?.estado === "COMPLETADA", anulado: !!p.anuladoEn }, sesionesDe(p), aLocal(ahora, p.sede.timezone).fecha),
});

/** Los packs de la clienta en las sedes que ve quien consulta, con cada sesión y su turno. */
export async function packsDeFicha(db: Database, actorId: string, organizacionId: string, clienteId: string, ahora = new Date()) {
  exigirIds(clienteId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "cliente:leer");
  const administra = (await sedesConPermiso(db, actorId, organizacionId, "comision:configurar")).ids;
  const packs = await db.packCliente.findMany({
    where: { organizacionId, clienteId, sedeId: { in: [...ids] } }, orderBy: { createdAt: "desc" },
    include: { ...conSesiones, sesiones: { ...conSesiones.sesiones, include: { reservaItem: { select: { profesional: { select: { nombre: true, apellido: true } } } }, ventaItem: { select: { ventaId: true, profesionalId: true, comisionPct: true, correcciones: conCorrecciones, profesional: { select: { nombre: true, apellido: true } } } } } } },
  });
  return packs.map(p => ({
    ...paraMostrar(p, ahora), puedeDevolver: !p.anuladoEn && administra.has(p.sedeId),
    turnos: p.sesiones.map(s => ({
      id: s.id, numero: s.numero, estado: s.estado, inicio: s.inicio, motivo: s.motivo, reservaId: s.reservaId, ventaId: s.ventaItem?.ventaId ?? null,
      profesional: nombrePersona((s.ventaItem ? asignacion(s.ventaItem).correccion?.aProfesional ?? s.ventaItem.profesional : null) ?? s.reservaItem?.profesional),
    })),
  }));
}

/** Packs vendidos de la sede, los más nuevos primero (Ventas › Packs). */
export async function packsDeSede(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()) {
  await exigirSedeVenta(db, actorId, organizacionId, sedeId, "venta:leer");
  const packs = await db.packCliente.findMany({ where: { organizacionId, sedeId }, include: { ...conSesiones, cliente: { select: { id: true, nombre: true, apellido: true } } }, orderBy: { createdAt: "desc" }, take: 200 });
  return packs.map(p => ({ ...paraMostrar(p, ahora), cliente: { id: p.cliente.id, nombre: nombrePersona(p.cliente) } }));
}

const packActivo = (organizacionId: string, sedeId: string) => ({ organizacionId, sedeId, activo: true });
const ofrecido = (p: { id: string; nombre: string; servicioId: string; sesionesPagas: number; sesionesBonificadas: number; precio: Prisma.Decimal; vigenciaDias: number; servicio: { nombre: string } }) =>
  ({ id: p.id, nombre: p.nombre, servicioId: p.servicioId, servicio: p.servicio.nombre, sesiones: textoSesiones(p), precio: p.precio.toFixed(2), vigenciaDias: p.vigenciaDias });

/** Lo que necesita la pantalla de venta de un pack sin turno. */
export async function datosVentaPack(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  await exigirSedeVenta(db, actorId, organizacionId, sedeId, "venta:registrar");
  const packs = await db.pack.findMany({ where: packActivo(organizacionId, sedeId), include: { servicio: { select: { nombre: true } } }, orderBy: { nombre: "asc" } });
  return {
    packs: packs.map(ofrecido), medios: await mediosHabilitados(db, organizacionId, sedeId), redondeo: await redondeoSede(db, organizacionId, sedeId),
    cajaAbierta: await hayCajaAbierta(db, actorId, organizacionId, sedeId).catch(() => false),
  };
}

export type PackParaUsar = { packClienteId: string; nombre: string; servicioId: string; disponibles: number; total: number; vence: string | null; porPagar: boolean; precio: string; reservaItemId: string | null };

/**
 * Para el cobro de un turno (ya autorizado): los packs que se pueden vender y los de la clienta que se pueden usar.
 * `reservaItemId`: el servicio del turno que ya tiene una sesión puesta.
 */
export async function packsParaCobrar(db: Database, organizacionId: string, sedeId: string, clienteId: string | null, reservaId: string, ahora = new Date()) {
  if (!clienteId) return { venta: [], clienta: [] as PackParaUsar[] };
  const [venta, propios] = await Promise.all([
    db.pack.findMany({ where: packActivo(organizacionId, sedeId), include: { servicio: { select: { nombre: true } } }, orderBy: { nombre: "asc" } }),
    packsUsables(db, organizacionId, sedeId, clienteId, ahora, reservaId),
  ]);
  return { venta: venta.map(ofrecido), clienta: propios };
}

/** Los packs de la clienta que le quedan por usar en la sede (o con una sesión puesta en `reservaId`). */
async function packsUsables(db: Database, organizacionId: string, sedeId: string, clienteId: string, ahora: Date, reservaId?: string): Promise<PackParaUsar[]> {
  const packs = await db.packCliente.findMany({ where: { organizacionId, sedeId, clienteId, anuladoEn: null }, include: conSesiones, orderBy: { createdAt: "asc" } });
  return packs.flatMap(p => {
    const r = paraMostrar(p, ahora), aca = p.sesiones.filter(s => s.reservaId === reservaId && !s.ventaItemId && (s.estado === "RESERVADA" || s.estado === "USADA"));
    const pagado = p.venta?.estado === "COMPLETADA";
    if (!aca.length && (!pagado || !r.disponibles)) return [];
    return [{ packClienteId: p.id, nombre: p.nombre, servicioId: p.servicioId, disponibles: pagado ? r.disponibles : 0, total: r.total, vence: r.vence, porPagar: !p.ventaId, precio: p.precio.toFixed(2), reservaItemId: aca[0]?.reservaItemId ?? null }];
  });
}

/** Al tomar un turno desde la agenda: los packs de la clienta con sesiones disponibles. */
export async function packsParaReservar(db: Database, actorId: string, organizacionId: string, sedeId: string, clienteId: string, ahora = new Date()) {
  exigirIds(sedeId, clienteId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(sedeId)) throw new AccesoDenegado();
  return (await packsUsables(db, organizacionId, sedeId, clienteId, ahora)).filter(p => p.disponibles > 0);
}

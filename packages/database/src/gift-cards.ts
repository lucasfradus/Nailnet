import { importe } from "@nailnet/domain/catalogo";
import { estadoGiftCard, generarCodigoGiftCard, normalizarCodigoGiftCard, vencimientoGiftCard, type GiftCardValida } from "@nailnet/domain/gift-cards";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, exigirIds } from "./access.ts";
import { centavos, exigirSedeVenta, hayCajaAbierta } from "./caja.ts";
import { encolarEmailGiftCard } from "./emails.ts";
import { mediosHabilitados, redondeoSede } from "./medios-pago.ts";

type Tx = Prisma.TransactionClient;

// Gift cards (reunión con Sicurella, 2026-12-02; doc 35). La venta y el canje viven en ventas.ts (son ítems
// de venta); acá, la emisión dentro de esa transacción y las consultas de recepción.

/**
 * Emite la gift card de una venta, en su transacción: código al portador único en la organización, vence a los
 * 6 meses y guarda el nombre y el precio de cada servicio al venderla. Si hay email, encola el envío del código.
 */
export async function emitirGiftCard(tx: Tx, organizacionId: string, sedeId: string, ventaId: string, g: GiftCardValida & { items: { servicioId: string; nombre: string; precio: bigint }[] }) {
  // Se verifica antes de insertar: un choque de código abortaría la transacción de la venta (31^8 códigos).
  let codigo = generarCodigoGiftCard();
  for (let i = 0; await tx.giftCard.count({ where: { organizacionId, codigo } }); i++) {
    if (i >= 5) throw new Error("No se pudo generar un código de gift card único");
    codigo = generarCodigoGiftCard();
  }
  const emitidaEn = new Date();
  const creada = await tx.giftCard.create({
    data: { organizacionId, sedeId, ventaId, codigo, compradorNombre: g.comprador, destinatarioNombre: g.destinatario, destinatarioEmail: g.email, mensaje: g.mensaje, emitidaEn, venceEn: vencimientoGiftCard(emitidaEn) },
    select: { id: true, codigo: true },
  });
  await tx.giftCardItem.createMany({ data: g.items.map((it, posicion) => ({ organizacionId, giftCardId: creada.id, posicion, servicioId: it.servicioId, servicioNombre: it.nombre, precio: importe(it.precio) })) });
  if (g.email) await encolarEmailGiftCard(tx, { organizacionId, giftCardId: creada.id });
  return creada;
}

const conItems = {
  sede: { select: { nombre: true } },
  items: { orderBy: { posicion: "asc" as const }, select: { id: true, servicioId: true, servicioNombre: true, precio: true, canjeadoEn: true, ventaItem: { select: { ventaId: true } } } },
};
type ConItems = Prisma.GiftCardGetPayload<{ include: typeof conItems }>;

function resumen(g: ConItems, ahora: Date) {
  return {
    id: g.id, codigo: g.codigo, sedeId: g.sedeId, sede: g.sede.nombre, ventaId: g.ventaId,
    comprador: g.compradorNombre, destinatario: g.destinatarioNombre, email: g.destinatarioEmail, mensaje: g.mensaje,
    emitidaEn: g.emitidaEn, venceEn: g.venceEn, estado: estadoGiftCard(g, ahora),
    total: importe(g.items.reduce((t, i) => t + centavos(i.precio), 0n)),
    items: g.items.map(i => ({ id: i.id, servicioId: i.servicioId, servicio: i.servicioNombre, precio: i.precio.toFixed(2), canjeadoEn: i.canjeadoEn, ventaCanje: i.ventaItem?.ventaId ?? null })),
  };
}
export type GiftCardResumen = ReturnType<typeof resumen>;

/**
 * Busca una gift card por código para canjearla en el cobro de esta sede. Recepción tipea el código como sea
 * (mayúsculas, espacios, sin «SIC»). Devuelve la tarjeta aunque no se pueda usar acá, con el motivo, para que
 * recepción pueda explicarlo; el canje vuelve a validar todo al cobrar.
 */
export async function buscarGiftCard(db: Database, actorId: string, organizacionId: string, sedeId: string, texto: string, ahora = new Date()) {
  exigirIds(sedeId);
  await exigirSedeVenta(db, actorId, organizacionId, sedeId, "venta:registrar");
  const codigo = normalizarCodigoGiftCard(texto);
  if (!codigo) throw new DatosInvalidos("El código tiene 8 letras y números, por ejemplo SIC-K7MQ-4XTB");
  const g = await db.giftCard.findFirst({ where: { organizacionId, codigo }, include: conItems });
  if (!g) throw new DatosInvalidos(`No encontramos la gift card ${codigo}`);
  const r = resumen(g, ahora);
  const problema = g.sedeId !== sedeId ? `Es de la sede ${r.sede}: solo se canjea donde se compró`
    : r.estado === "ANULADA" ? "Está anulada" : r.estado === "VENCIDA" ? "Está vencida" : r.estado === "USADA" ? "Ya se canjearon todos sus servicios" : null;
  return { ...r, problema };
}

/**
 * Lo que necesita la pantalla de venta: servicios que se pueden regalar en la sede (habilitados, con precio de
 * lista y sus precios fijos por medio), medios, redondeo y si hay caja abierta (para cobrar en efectivo).
 */
export async function datosVentaGiftCard(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  exigirIds(sedeId);
  await exigirSedeVenta(db, actorId, organizacionId, sedeId, "venta:registrar");
  const servicios = await db.servicio.findMany({
    where: { organizacionId, activo: true, sedes: { some: { sedeId, habilitado: true, precio: { not: null } } } },
    select: { id: true, nombre: true, duracionMinutos: true, categoria: { select: { nombre: true } }, sedes: { where: { sedeId }, select: { precio: true, preciosMedio: { select: { medioPagoId: true, precio: true } } } } },
    orderBy: [{ categoria: { orden: "asc" } }, { categoria: { nombre: "asc" } }, { nombre: "asc" }],
  });
  return {
    servicios: servicios.map(s => ({ id: s.id, nombre: s.nombre, categoria: s.categoria.nombre, duracionMinutos: s.duracionMinutos, precioLista: s.sedes[0]!.precio!.toFixed(2), fijos: Object.fromEntries(s.sedes[0]!.preciosMedio.map(f => [f.medioPagoId, f.precio.toFixed(2)])) })),
    medios: await mediosHabilitados(db, organizacionId, sedeId),
    redondeo: await redondeoSede(db, organizacionId, sedeId),
    cajaAbierta: await hayCajaAbierta(db, actorId, organizacionId, sedeId).catch(() => false),
  };
}

/** Gift cards de la sede, las más nuevas primero (Ventas › Gift cards). */
export async function listarGiftCards(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()) {
  exigirIds(sedeId);
  await exigirSedeVenta(db, actorId, organizacionId, sedeId, "venta:leer");
  const filas = await db.giftCard.findMany({ where: { organizacionId, sedeId }, include: conItems, orderBy: { emitidaEn: "desc" }, take: 200 });
  return filas.map(g => resumen(g, ahora));
}

/** La gift card que emitió una venta (para ir de la venta a su tarjeta), o null. */
export async function giftCardDeVenta(db: Database, actorId: string, organizacionId: string, ventaId: string) {
  exigirIds(ventaId);
  const g = await db.giftCard.findFirst({ where: { organizacionId, ventaId }, select: { id: true, codigo: true, sedeId: true } });
  if (!g) return null;
  await exigirSedeVenta(db, actorId, organizacionId, g.sedeId, "venta:leer");
  return { id: g.id, codigo: g.codigo };
}

/** Una gift card por id (detalle y comprobante para imprimir), si quien la pide ve su sede. */
export async function obtenerGiftCard(db: Database, actorId: string, organizacionId: string, giftCardId: string, ahora = new Date()) {
  exigirIds(giftCardId);
  const g = await db.giftCard.findFirst({ where: { organizacionId, id: giftCardId }, include: conItems });
  if (!g) return null;
  await exigirSedeVenta(db, actorId, organizacionId, g.sedeId, "venta:leer");
  return resumen(g, ahora);
}

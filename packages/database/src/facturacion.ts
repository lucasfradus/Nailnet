// Facturación electrónica (Facturante, Factura C a consumidor final) y recibos sin validez fiscal. Ver docs/36-facturacion.md.
//
// Qué se factura:
// - Automático (se puede apagar por sede): cada cobro que entra por Mercado Pago. La seña online se factura al
//   aprobarse el pago (todavía no hay venta) y un cobro con medio Mercado Pago (gift card online, QR o link en el
//   mostrador) al registrarse.
// - Manual: cualquier venta completada, por lo que falte facturar (total − lo ya facturado de la venta y de su seña).
// - Al anular una venta, cada factura emitida recibe su nota de crédito; las que no llegaron a emitirse se descartan.
//
// Cómo: el comprobante se crea antes de enviar (datos del emisor congelados y un código externo único) y se encola
// en la misma transacción. El worker lo toma (PENDIENTE → EMITIENDO) y lo envía una sola vez: si no se sabe si se
// emitió, queda INCIERTO y una persona lo revisa en el panel de Facturante antes de reintentar.
import { createHash, randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { importe } from "@nailnet/domain/catalogo";
import { normalizarCuit } from "@nailnet/domain/fiscal";
import type { Llavero } from "@nailnet/domain/secretos";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds } from "./access.ts";
import { centavos, exigirSedeVenta } from "./caja.ts";
import { encolarJob } from "./jobs.ts";
import { encolarEmailComprobante, encolarEmailRecibo } from "./emails.ts";
import { leerCredencial } from "./configuracion.ts";
import { senasUsadas } from "./saldo-favor.ts";

type Tx = Prisma.TransactionClient;
type Ambiente = "PRUEBA" | "PRODUCCION";

export const TIPO_JOB_FACTURA = "facturacion.emitir";
export const TIPO_JOB_CONCILIACION_FACTURAS = "facturacion.conciliacion";
/** Reintentos de un comprobante por errores pasajeros (Facturante caído, sin créditos) antes de quedar en ERROR. */
const MAX_INTENTOS = 5;
/** Un comprobante tomado hace más que esto sin resultado: el worker se cortó en medio del envío. */
const EMISION_COLGADA_MS = 15 * 60_000;

/** Mismo criterio que los pagos: producción solo con NAILNET_AMBIENTE=produccion. */
export const ambienteFacturacion = (): Ambiente => (process.env.NAILNET_AMBIENTE === "produccion" ? "PRODUCCION" : "PRUEBA");

const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);

// ─── Contrato con el proveedor (lo implementa @nailnet/integrations/facturante) ────

export type CredencialFacturante = { ambiente: Ambiente; usuario: string; password: string; companyId: number; subsidiaryId: number };
export type ReceptorComprobante = { tipoDocumento: "DNI" | "CUIT" | "CUIL" | "PASAPORTE"; documento: string; nombre: string; email?: string | null } | null;
export type PedidoFacturante = {
  clase: "FACTURA" | "NOTA_CREDITO"; posId: number; codigoExterno: string; fecha: string; receptor: ReceptorComprobante; condicionVenta: number;
  items: { descripcion: string; cantidad: number; precioUnitario: string }[];
  asociada?: { posId: number; prefijo: number; numero: number; cuit: string; fecha: string };
};
export type ResultadoFacturante = {
  idInterno: string | null; estado: "AUTORIZADO" | "RECHAZADO" | "EN_PROCESO"; numeroCompleto: string | null; numero: number | null; prefijo: number | null;
  cae: string | null; caeVence: string | null; pdfUrl: string | null; observaciones: string | null;
};
/**
 * Emisor de comprobantes. Errores esperados (por nombre, para no depender del paquete de integraciones):
 * `ErrorFacturante` (seguro que no se emitió; `reintentable` indica si vale la pena volver a probar) y
 * `ErrorEmisionIncierta` (no se sabe). Cualquier otro error del envío se trata como incierto.
 */
export type Facturador = {
  emitir(credencial: CredencialFacturante, pedido: PedidoFacturante): Promise<ResultadoFacturante>;
  consultar(credencial: CredencialFacturante, idInterno: string): Promise<ResultadoFacturante>;
};

/** Condición de venta de Facturante según el medio de cobro. */
const CONDICION: Record<string, number> = { EFECTIVO: 1, TARJETA_DEBITO: 2, TARJETA_CREDITO: 3, TRANSFERENCIA: 5, MERCADO_PAGO: 6, OTRO: 6 };
const CONDICION_MP = 6;

// ─── Emisor de la sede ────────────────────────────────────────────────────────

/** Emisor y punto de venta de la sede, si además tiene cuenta de Facturante con su punto de venta interno. */
async function emisorDeSede(tx: Tx | Database, organizacionId: string, sedeId: string, ambiente: Ambiente) {
  const fiscal = await tx.configuracionFiscalSede.findUnique({ where: { organizacionId_sedeId_ambiente: { organizacionId, sedeId, ambiente } }, include: { emisorFiscal: { select: { cuit: true, razonSocial: true } } } });
  if (!fiscal) return null;
  const cred = await tx.credencialProveedor.findUnique({ where: { sedeId_proveedor_ambiente: { sedeId, proveedor: "FACTURANTE", ambiente } }, select: { publicos: true } });
  const posId = (cred?.publicos as Record<string, unknown> | undefined)?.posId;
  if (!cred || typeof posId !== "string" || !/^\d+$/.test(posId)) return null;
  return { cuit: fiscal.emisorFiscal.cuit, razonSocial: fiscal.emisorFiscal.razonSocial, puntoVenta: fiscal.puntoVenta };
}

/** ¿Factura sola los cobros por Mercado Pago? Por defecto sí (null = encendida). */
async function automaticaActiva(tx: Tx | Database, sedeId: string) {
  const c = await tx.configuracionSede.findUnique({ where: { sedeId }, select: { facturaAutomaticaMp: true } });
  return c?.facturaAutomaticaMp !== false;
}

type DatosReceptor = { receptorTipoDocumento: "DNI" | "CUIT" | "CUIL" | "PASAPORTE" | null; receptorDocumento: string | null; receptorNombre: string | null; receptorEmail: string | null };

/** Receptor desde la ficha del cliente: con documento se identifica; sin él, consumidor final anónimo. */
function receptorDeCliente(c: { nombre: string; apellido: string | null; email: string | null; tipoDocumento: string | null; documento: string | null } | null | undefined): DatosReceptor {
  if (!c?.tipoDocumento || !c.documento) return { receptorTipoDocumento: null, receptorDocumento: null, receptorNombre: null, receptorEmail: c?.email ?? null };
  return { receptorTipoDocumento: c.tipoDocumento as "DNI", receptorDocumento: c.documento, receptorNombre: [c.apellido, c.nombre].filter(Boolean).join(", "), receptorEmail: c.email };
}

type NuevoComprobante = {
  organizacionId: string; sedeId: string; clase: "FACTURA" | "NOTA_CREDITO"; origen: "AUTOMATICO" | "MANUAL" | "ANULACION"; ambiente: Ambiente;
  emisor: { cuit: string; razonSocial: string; puntoVenta: number }; fecha: string; monto: bigint; descripcion: string; condicionVenta: number;
  ventaId?: string | null; cobroVentaId?: string | null; pagoId?: string | null; asociadoId?: string | null;
  receptor: DatosReceptor; solicitadoPorId: string;
};

/** Crea el comprobante (con su código externo) y encola la emisión en la misma transacción. */
async function crearComprobante(tx: Tx, c: NuevoComprobante) {
  const id = randomUUID();
  await tx.comprobanteFiscal.create({ data: {
    id, organizacionId: c.organizacionId, sedeId: c.sedeId, clase: c.clase, origen: c.origen, ambiente: c.ambiente,
    cuit: c.emisor.cuit, razonSocial: c.emisor.razonSocial, puntoVenta: c.emisor.puntoVenta,
    ventaId: c.ventaId ?? null, cobroVentaId: c.cobroVentaId ?? null, pagoId: c.pagoId ?? null, asociadoId: c.asociadoId ?? null,
    fecha: fechaDb(c.fecha), monto: importe(c.monto), descripcion: c.descripcion.slice(0, 200) || "Venta", condicionVenta: c.condicionVenta,
    ...c.receptor, codigoExterno: `NN-${c.clase === "FACTURA" ? "F" : "NC"}-${id}`, solicitadoPorId: c.solicitadoPorId,
  } });
  await encolarJob(tx, { tipo: TIPO_JOB_FACTURA, clave: `factura:${id}:0`, payload: { comprobanteId: id }, organizacionId: c.organizacionId, maxIntentos: 20 });
  return id;
}

/** Descripción del comprobante: lo vendido (sin lo bonificado ni lo canjeado con gift card, que va a 0). */
async function descripcionVenta(tx: Tx | Database, ventaId: string) {
  const items = await tx.ventaItem.findMany({ where: { ventaId, subtotal: { gt: 0 } }, orderBy: { posicion: "asc" }, select: { descripcion: true } });
  return items.map(i => i.descripcion).join(" + ").slice(0, 200) || "Venta";
}

async function fechaSede(tx: Tx | Database, sedeId: string) {
  const s = await tx.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  return aLocal(new Date(), s.timezone).fecha;
}

// ─── Automático: cobros por Mercado Pago ──────────────────────────────────────

/**
 * Factura un cobro con medio Mercado Pago al registrarse (en su transacción). No hace nada si la sede apagó la
 * facturación automática o no la tiene configurada para el ambiente.
 */
export async function facturarCobroMercadoPago(tx: Tx, organizacionId: string, actorId: string, cobro: { id: string; ventaId: string; sedeId: string; monto: bigint }) {
  if (cobro.monto <= 0n || !(await automaticaActiva(tx, cobro.sedeId))) return null;
  const ambiente = ambienteFacturacion();
  const emisor = await emisorDeSede(tx, organizacionId, cobro.sedeId, ambiente);
  if (!emisor) return null;
  const venta = await tx.venta.findUniqueOrThrow({ where: { id: cobro.ventaId }, select: { reserva: { select: { cliente: true } } } });
  return crearComprobante(tx, {
    organizacionId, sedeId: cobro.sedeId, clase: "FACTURA", origen: "AUTOMATICO", ambiente, emisor,
    fecha: await fechaSede(tx, cobro.sedeId), monto: cobro.monto, descripcion: await descripcionVenta(tx, cobro.ventaId), condicionVenta: CONDICION_MP,
    ventaId: cobro.ventaId, cobroVentaId: cobro.id, receptor: receptorDeCliente(venta.reserva?.cliente), solicitadoPorId: actorId,
  });
}

/** Factura la seña de un turno al aprobarse su pago de Mercado Pago (en la transacción que lo aplica). */
export async function facturarSena(tx: Tx, pago: { id: string; organizacionId: string; sedeId: string; ambiente: Ambiente; monto: Prisma.Decimal | string; reservaId: string | null }, actorId: string) {
  if (!pago.reservaId || !(await automaticaActiva(tx, pago.sedeId))) return null;
  if (await tx.comprobanteFiscal.count({ where: { pagoId: pago.id, clase: "FACTURA" } })) return null;
  const emisor = await emisorDeSede(tx, pago.organizacionId, pago.sedeId, pago.ambiente);
  if (!emisor) return null;
  const reserva = await tx.reserva.findUniqueOrThrow({ where: { id: pago.reservaId }, select: { cliente: true, items: { orderBy: { posicion: "asc" }, select: { servicio: { select: { nombre: true } } } } } });
  return crearComprobante(tx, {
    organizacionId: pago.organizacionId, sedeId: pago.sedeId, clase: "FACTURA", origen: "AUTOMATICO", ambiente: pago.ambiente, emisor,
    fecha: await fechaSede(tx, pago.sedeId), monto: centavos(pago.monto), descripcion: `Seña · ${reserva.items.map(i => i.servicio.nombre).join(" + ")}`, condicionVenta: CONDICION_MP,
    pagoId: pago.id, receptor: receptorDeCliente(reserva.cliente), solicitadoPorId: actorId,
  });
}

// ─── Manual ───────────────────────────────────────────────────────────────────

/** Una factura ocupa importe salvo descartada o revertida por una nota de crédito vigente. */
const facturaVigente: Prisma.ComprobanteFiscalWhereInput = {
  clase: "FACTURA", estado: { not: "DESCARTADO" },
  OR: [{ notaCredito: { is: null } }, { notaCredito: { is: { estado: "DESCARTADO" } } }],
};

/**
 * Lo que falta facturar de una venta: total − facturas vigentes de la venta − la de su seña − lo usado de saldo a
 * favor cuya seña ya se facturó al cobrarla (doc 68).
 */
async function faltaFacturar(tx: Tx | Database, venta: { id: string; total: Prisma.Decimal; pagoAnticipoId: string | null }) {
  const facturas = await tx.comprobanteFiscal.findMany({
    where: { AND: [facturaVigente, { OR: [{ ventaId: venta.id }, ...(venta.pagoAnticipoId ? [{ pagoId: venta.pagoAnticipoId }] : [])] }] },
    select: { monto: true },
  });
  const usadas = await senasUsadas(tx, venta.id);
  const conFactura = new Set((usadas.length ? await tx.comprobanteFiscal.findMany({ where: { AND: [facturaVigente, { pagoId: { in: usadas.map(u => u.pagoId) } }] }, select: { pagoId: true } }) : []).map(f => f.pagoId));
  return centavos(venta.total) - facturas.reduce((s, f) => s + centavos(f.monto), 0n) - usadas.filter(u => conFactura.has(u.pagoId)).reduce((s, u) => s + u.monto, 0n);
}

export type ReceptorManual = { tipoDocumento: string; documento: string; nombre: string } | null;

function validarReceptor(r: ReceptorManual): DatosReceptor | null {
  if (!r || (!r.documento.trim() && !r.nombre.trim())) return null;
  const tipo = r.tipoDocumento;
  if (!["DNI", "CUIT", "CUIL", "PASAPORTE"].includes(tipo)) throw new DatosInvalidos("Tipo de documento inválido");
  let documento = r.documento.replace(/[\s.-]/g, "");
  if (tipo === "CUIT" || tipo === "CUIL") {
    const n = normalizarCuit(documento);
    if (!n) throw new DatosInvalidos(`${tipo} inválido`);
    documento = n;
  } else if (tipo === "DNI" && !/^\d{6,9}$/.test(documento)) throw new DatosInvalidos("DNI inválido: entre 6 y 9 dígitos");
  else if (tipo === "PASAPORTE" && !/^[0-9A-Za-z]{5,20}$/.test(documento)) throw new DatosInvalidos("Pasaporte inválido");
  const nombre = r.nombre.normalize("NFC").trim().replace(/\s+/g, " ");
  if (nombre.length < 2 || nombre.length > 120) throw new DatosInvalidos("Indicá el nombre o la razón social del receptor");
  return { receptorTipoDocumento: tipo as "DNI", receptorDocumento: documento, receptorNombre: nombre, receptorEmail: null };
}

/**
 * Factura una venta completada por lo que falte facturar. Sin receptor se usa el de la ficha del cliente (si
 * tiene documento) o consumidor final. Funciona con la facturación automática apagada.
 */
export async function facturarVenta(db: Database, actorId: string, organizacionId: string, ventaId: string, receptor: ReceptorManual = null) {
  exigirIds(ventaId);
  const datosReceptor = validarReceptor(receptor);
  return db.$transaction(async tx => {
    const [fila] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM "Venta" WHERE id = ${ventaId}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
    if (!fila) throw new AccesoDenegado();
    const venta = await tx.venta.findUniqueOrThrow({ where: { id: ventaId }, select: { id: true, sedeId: true, estado: true, total: true, pagoAnticipoId: true, reserva: { select: { cliente: true } }, cobros: { where: { tipo: "COBRO", reverso: null }, select: { medio: true, monto: true } } } });
    await exigirSedeVenta(tx, actorId, organizacionId, venta.sedeId, "venta:registrar");
    if (venta.estado !== "COMPLETADA") throw new DatosInvalidos(venta.estado === "ANULADA" ? "La venta está anulada" : "La venta todavía no está cobrada por completo");
    const ambiente = ambienteFacturacion();
    const emisor = await emisorDeSede(tx, organizacionId, venta.sedeId, ambiente);
    if (!emisor) throw new DatosInvalidos("La sede no tiene configurada la facturación: cargá los datos fiscales y la cuenta de Facturante (con su punto de venta) en Configuración › Cobros y facturación");
    if (await compraDevuelta(tx, venta.id)) throw new DatosInvalidos("Mercado Pago devolvió esta compra: no se factura");
    const falta = await faltaFacturar(tx, venta);
    if (falta <= 0n) throw new DatosInvalidos("La venta ya está facturada");
    // Condición de venta: el medio con el que más se cobró (sin cobros en recepción, la seña: Mercado Pago).
    const mayor = venta.cobros.reduce<{ medio: string; monto: bigint } | null>((m, c) => { const v = centavos(c.monto); return !m || v > m.monto ? { medio: c.medio, monto: v } : m; }, null);
    const id = await crearComprobante(tx, {
      organizacionId, sedeId: venta.sedeId, clase: "FACTURA", origen: "MANUAL", ambiente, emisor,
      fecha: await fechaSede(tx, venta.sedeId), monto: falta, descripcion: await descripcionVenta(tx, venta.id), condicionVenta: (mayor && CONDICION[mayor.medio]) || CONDICION_MP,
      ventaId: venta.id, receptor: datosReceptor ?? receptorDeCliente(venta.reserva?.cliente), solicitadoPorId: actorId,
    });
    await auditar(tx, organizacionId, actorId, "venta.facturar", "Venta", ventaId, { comprobanteId: id, monto: importe(falta) });
    return { comprobanteId: id, monto: importe(falta) };
  });
}

// ─── Anulación ────────────────────────────────────────────────────────────────

/**
 * Al anular una venta (en su transacción): las facturas que no llegaron a emitirse se descartan y las demás
 * reciben su nota de crédito, que se emite cuando la factura esté autorizada. La seña sigue cobrada en Mercado
 * Pago, así que su factura no se toca.
 */
export async function revertirFacturasDeVenta(tx: Tx, organizacionId: string, actorId: string, ventaId: string, motivoDescarte = "Venta anulada antes de emitirse") {
  const facturas = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM "ComprobanteFiscal" WHERE "ventaId" = ${ventaId}::uuid AND "organizacionId" = ${organizacionId}::uuid AND clase = 'FACTURA' AND estado <> 'DESCARTADO' ORDER BY "createdAt" FOR UPDATE`;
  let descartadas = 0, notas = 0;
  for (const { id } of facturas) {
    const r = await revertirFactura(tx, id, actorId, motivoDescarte);
    if (r === "DESCARTADA") descartadas++;
    if (r === "NOTA_CREDITO") notas++;
  }
  return { descartadas, notas };
}

/**
 * La seña se devolvió (Mercado Pago informó el reembolso o un contracargo, en la transacción que lo aplica): su
 * factura se descarta si no llegó a emitirse o recibe su nota de crédito. Idempotente: una factura tiene como
 * mucho una nota de crédito.
 */
export async function revertirFacturaDeSena(tx: Tx, pagoId: string, actorId: string) {
  const [f] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM "ComprobanteFiscal" WHERE "pagoId" = ${pagoId}::uuid AND clase = 'FACTURA' AND estado <> 'DESCARTADO' FOR UPDATE`;
  return f ? revertirFactura(tx, f.id, actorId, "Seña devuelta antes de emitirse") : null;
}

/**
 * Mercado Pago devolvió la compra de una gift card online (reembolso o contracargo del pago que la pagó, en la
 * transacción que lo aplica): las facturas de su venta reciben el mismo trato que al anularla. La tarjeta no se
 * toca: la resuelve una persona (doc 35).
 */
export async function revertirFacturasDeGiftCardDevuelta(tx: Tx, organizacionId: string, actorId: string, ventaId: string) {
  return revertirFacturasDeVenta(tx, organizacionId, actorId, ventaId, "Gift card devuelta antes de emitirse");
}

/**
 * ¿La venta es una gift card online cuyo pago devolvió Mercado Pago? Un reembolso con motivo era un pago a devolver
 * (duplicado, monto distinto), no el que la pagó.
 */
async function compraDevuelta(tx: Tx | Database, ventaId: string) {
  return (await tx.pago.count({ where: { estado: "REEMBOLSADO", motivo: null, compraGiftCard: { giftCard: { ventaId } } } })) > 0;
}

/** Descarta la factura que no salió o le crea su nota de crédito (que se emite cuando la factura esté autorizada). */
async function revertirFactura(tx: Tx, id: string, actorId: string, motivoDescarte: string): Promise<"DESCARTADA" | "NOTA_CREDITO" | null> {
  const f = await tx.comprobanteFiscal.findUniqueOrThrow({ where: { id }, include: { notaCredito: { select: { id: true } } } });
  if (f.notaCredito || f.estado === "DESCARTADO") return null;
  if (f.estado === "PENDIENTE" || f.estado === "ERROR" || f.estado === "RECHAZADO") {
    await tx.comprobanteFiscal.update({ where: { id }, data: { estado: "DESCARTADO", error: motivoDescarte } });
    return "DESCARTADA";
  }
  await crearComprobante(tx, {
    organizacionId: f.organizacionId, sedeId: f.sedeId, clase: "NOTA_CREDITO", origen: "ANULACION", ambiente: f.ambiente,
    emisor: { cuit: f.cuit, razonSocial: f.razonSocial, puntoVenta: f.puntoVenta }, fecha: await fechaSede(tx, f.sedeId),
    monto: centavos(f.monto), descripcion: `Anulación · ${f.descripcion}`, condicionVenta: f.condicionVenta, ventaId: f.ventaId, pagoId: f.pagoId,
    asociadoId: f.id, receptor: { receptorTipoDocumento: f.receptorTipoDocumento, receptorDocumento: f.receptorDocumento, receptorNombre: f.receptorNombre, receptorEmail: f.receptorEmail },
    solicitadoPorId: actorId,
  });
  return "NOTA_CREDITO";
}

// ─── Worker: emisión y conciliación ──────────────────────────────────────────

async function credencial(db: Database, sedeId: string, ambiente: Ambiente, llavero?: Llavero): Promise<{ cred: CredencialFacturante; posId: number } | null> {
  const c = await leerCredencial(db, sedeId, "FACTURANTE", ambiente, llavero);
  if (!c) return null;
  const posId = Number(c.publicos.posId);
  if (!Number.isInteger(posId) || posId <= 0) return null;
  return { cred: { ambiente, usuario: c.secretos.usuario ?? "", password: c.secretos.password ?? "", companyId: Number(c.publicos.companyId), subsidiaryId: Number(c.publicos.subsidiaryId) }, posId };
}

const recortar = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Guarda el resultado de Facturante. AUTORIZADO sin número o CAE se sigue consultando (la base exige ambos). */
function datosResultado(r: ResultadoFacturante) {
  const completo = r.estado === "AUTORIZADO" && r.numero !== null && r.cae !== null;
  const estado: "AUTORIZADO" | "RECHAZADO" | "EN_PROCESO" = r.estado === "AUTORIZADO" ? (completo ? "AUTORIZADO" : "EN_PROCESO") : r.estado;
  return {
    estado, idExterno: r.idInterno, numeroCompleto: r.numeroCompleto, numero: r.numero, prefijo: r.prefijo, cae: r.cae,
    caeVence: r.caeVence ? fechaDb(r.caeVence) : null, pdfUrl: r.pdfUrl, observaciones: r.observaciones,
    error: r.estado === "RECHAZADO" ? (r.observaciones ?? "Rechazado por ARCA") : null, ...(completo ? { emitidoEn: new Date() } : {}),
  };
}

/**
 * Emite un comprobante encolado. Idempotente: solo envía si lo toma de PENDIENTE (→ EMITIENDO). Una nota de crédito
 * espera a que su factura esté autorizada (o se descarta si la factura no se emitió).
 */
export async function emitirComprobante(db: Database, facturador: Facturador, payload: unknown, llavero?: Llavero) {
  const comprobanteId = (payload as { comprobanteId?: unknown } | null)?.comprobanteId;
  if (typeof comprobanteId !== "string") return { resultado: "INVALIDO" };
  const c = await db.comprobanteFiscal.findUnique({ where: { id: comprobanteId }, include: { asociado: true } });
  if (!c) return { resultado: "INEXISTENTE" };
  if (c.estado !== "PENDIENTE") return { resultado: c.estado };
  if (c.clase === "NOTA_CREDITO") {
    const f = c.asociado!;
    if (["RECHAZADO", "ERROR", "DESCARTADO"].includes(f.estado)) {
      await db.comprobanteFiscal.updateMany({ where: { id: c.id, estado: "PENDIENTE" }, data: { estado: "DESCARTADO", error: "La factura no llegó a emitirse" } });
      return { resultado: "DESCARTADO" };
    }
    // La cola reintenta con espera creciente hasta que la factura se resuelva.
    if (f.estado !== "AUTORIZADO") throw new Error(`La factura ${f.id} todavía no está autorizada (${f.estado})`);
  }
  const tomado = await db.comprobanteFiscal.updateMany({ where: { id: c.id, estado: "PENDIENTE" }, data: { estado: "EMITIENDO", intentos: { increment: 1 }, error: null } });
  if (!tomado.count) return { resultado: "TOMADO" };

  // Todo lo que falle antes de enviar es seguro: no se emitió.
  let datos: { cred: CredencialFacturante; posId: number };
  let pedido: PedidoFacturante;
  try {
    const leidos = await credencial(db, c.sedeId, c.ambiente, llavero);
    if (!leidos) throw new Error("La sede no tiene cuenta de Facturante con punto de venta para este ambiente");
    datos = leidos;
    const f = c.asociado;
    pedido = {
      clase: c.clase, posId: datos.posId, codigoExterno: c.codigoExterno, fecha: fechaTexto(c.fecha),
      receptor: c.receptorTipoDocumento && c.receptorDocumento ? { tipoDocumento: c.receptorTipoDocumento, documento: c.receptorDocumento, nombre: c.receptorNombre ?? "", email: c.receptorEmail } : null,
      condicionVenta: c.condicionVenta, items: [{ descripcion: c.descripcion, cantidad: 1, precioUnitario: c.monto.toFixed(2) }],
      ...(f ? { asociada: { posId: datos.posId, prefijo: f.prefijo ?? f.puntoVenta, numero: f.numero!, cuit: f.cuit, fecha: fechaTexto(f.fecha) } } : {}),
    };
  } catch (e) {
    await db.comprobanteFiscal.update({ where: { id: c.id }, data: { estado: "ERROR", error: recortar(e) } });
    return { resultado: "ERROR" };
  }

  let r: ResultadoFacturante;
  try {
    r = await facturador.emitir(datos.cred, pedido);
  } catch (e) {
    const nombre = e instanceof Error ? e.name : "";
    if (nombre === "ErrorFacturante") {
      const reintentable = (e as { reintentable?: unknown }).reintentable === true && c.intentos + 1 < MAX_INTENTOS;
      await db.comprobanteFiscal.update({ where: { id: c.id }, data: { estado: reintentable ? "PENDIENTE" : "ERROR", error: recortar(e) } });
      if (reintentable) throw e; // la cola reintenta más tarde
      return { resultado: "ERROR" };
    }
    await db.comprobanteFiscal.update({ where: { id: c.id }, data: { estado: "INCIERTO", error: recortar(e) } });
    return { resultado: "INCIERTO" };
  }
  const d = datosResultado(r);
  await db.$transaction(async tx => {
    await tx.comprobanteFiscal.update({ where: { id: c.id }, data: d });
    if (d.estado === "AUTORIZADO") await avisarAutorizado(tx, c);
  });
  return { resultado: d.estado, numero: r.numeroCompleto };
}

/** Al autorizarse, el comprobante le llega por email a su receptor (si tiene email), una sola vez. */
async function avisarAutorizado(tx: Tx, c: { id: string; organizacionId: string; receptorEmail: string | null }) {
  if (c.receptorEmail) await encolarEmailComprobante(tx, { organizacionId: c.organizacionId, comprobanteId: c.id, envio: "auto" });
}

/**
 * Tarea periódica: consulta los comprobantes que Facturante dejó EN_PROCESO (solo lectura, nunca reemite) y pasa a
 * INCIERTO los que quedaron EMITIENDO porque el worker se cortó en medio del envío.
 */
export async function conciliarComprobantes(db: Database, facturador: Facturador, ahora = new Date(), llavero?: Llavero) {
  const colgados = await db.comprobanteFiscal.updateMany({
    where: { estado: "EMITIENDO", updatedAt: { lt: new Date(ahora.getTime() - EMISION_COLGADA_MS) } },
    data: { estado: "INCIERTO", error: "El envío se interrumpió: revisá en el panel de Facturante si el comprobante existe antes de reintentar" },
  });
  const enProceso = await db.comprobanteFiscal.findMany({ where: { estado: "EN_PROCESO", idExterno: { not: null } }, orderBy: { updatedAt: "asc" }, take: 50 });
  let resueltos = 0, fallas = 0;
  for (const c of enProceso) {
    try {
      const datos = await credencial(db, c.sedeId, c.ambiente, llavero);
      if (!datos) { fallas++; continue; }
      const d = datosResultado(await facturador.consultar(datos.cred, c.idExterno!));
      await db.$transaction(async tx => {
        const { count } = await tx.comprobanteFiscal.updateMany({ where: { id: c.id, estado: "EN_PROCESO" }, data: d });
        if (count && d.estado === "AUTORIZADO") await avisarAutorizado(tx, c);
      });
      if (d.estado !== "EN_PROCESO") resueltos++;
    } catch {
      fallas++;
    }
  }
  return { colgados: colgados.count, revisados: enProceso.length, resueltos, fallas };
}

/**
 * Vuelve a intentar un comprobante en ERROR, RECHAZADO o INCIERTO. Un INCIERTO solo debe reintentarse después de
 * comprobar en el panel de Facturante que no existe (la pantalla lo advierte).
 */
export async function reintentarComprobante(db: Database, actorId: string, organizacionId: string, comprobanteId: string) {
  exigirIds(comprobanteId);
  return db.$transaction(async tx => {
    const c = await tx.comprobanteFiscal.findFirst({ where: { id: comprobanteId, organizacionId } });
    if (!c) throw new AccesoDenegado();
    await exigirSedeVenta(tx, actorId, organizacionId, c.sedeId, "venta:registrar");
    await rearmarComprobante(tx, c);
    await auditar(tx, organizacionId, actorId, "comprobante.reintentar", "ComprobanteFiscal", c.id, { estadoAnterior: c.estado });
    return { ok: true };
  });
}

/**
 * Devuelve a la cola un comprobante en ERROR, RECHAZADO o INCIERTO (sin controlar permisos: lo hace quien llama,
 * la venta o la bandeja de incidencias). Una factura de una venta anulada o de una seña devuelta ya no se emite.
 */
export async function rearmarComprobante(tx: Tx, c: { id: string; organizacionId: string; clase: string; estado: string; intentos: number; ventaId: string | null; pagoId: string | null }) {
  if (!["ERROR", "RECHAZADO", "INCIERTO"].includes(c.estado)) throw new DatosInvalidos("Este comprobante no se puede reintentar");
  if (c.clase === "FACTURA" && c.ventaId) {
    const v = await tx.venta.findUniqueOrThrow({ where: { id: c.ventaId }, select: { estado: true } });
    if (v.estado === "ANULADA") throw new DatosInvalidos("La venta está anulada");
    if (await compraDevuelta(tx, c.ventaId)) throw new DatosInvalidos("Mercado Pago devolvió esta compra");
  }
  if (c.clase === "FACTURA" && !c.ventaId && c.pagoId) {
    const p = await tx.pago.findUniqueOrThrow({ where: { id: c.pagoId }, select: { estado: true } });
    if (p.estado === "REEMBOLSADO") throw new DatosInvalidos("La seña se devolvió");
  }
  const { count } = await tx.comprobanteFiscal.updateMany({ where: { id: c.id, estado: c.estado as "ERROR" }, data: { estado: "PENDIENTE", error: null } });
  if (!count) throw new DatosInvalidos("El comprobante cambió: recargá la página");
  await encolarJob(tx, { tipo: TIPO_JOB_FACTURA, clave: `factura:${c.id}:${c.intentos}`, payload: { comprobanteId: c.id }, organizacionId: c.organizacionId, maxIntentos: 20 });
}

// ─── Lectura para la venta ────────────────────────────────────────────────────

/** Comprobantes de una venta (los suyos y la factura de su seña), lo que falta facturar y qué se puede hacer. */
export async function comprobantesDeVenta(db: Database, actorId: string, organizacionId: string, ventaId: string) {
  exigirIds(ventaId);
  const venta = await db.venta.findFirst({ where: { id: ventaId, organizacionId }, select: {
    id: true, sedeId: true, estado: true, total: true, pagoAnticipoId: true, recibo: { select: { numero: true } },
    reserva: { select: { cliente: { select: { email: true } } } }, giftCard: { select: { compraOnline: { select: { compradorEmail: true } } } },
  } });
  if (!venta) throw new AccesoDenegado();
  const { puede } = await exigirSedeVenta(db, actorId, organizacionId, venta.sedeId, "venta:leer");
  const senas = [...(venta.pagoAnticipoId ? [venta.pagoAnticipoId] : []), ...(await senasUsadas(db, ventaId)).map(u => u.pagoId)];
  const lista = await db.comprobanteFiscal.findMany({
    where: { OR: [{ ventaId }, { pagoId: { in: senas } }] },
    orderBy: { createdAt: "asc" },
  });
  const configurada = !!(await emisorDeSede(db, organizacionId, venta.sedeId, ambienteFacturacion()));
  const devuelta = await compraDevuelta(db, venta.id);
  const falta = venta.estado === "COMPLETADA" && !devuelta ? await faltaFacturar(db, venta) : 0n;
  return {
    comprobantes: lista.map(c => ({
      id: c.id, clase: c.clase, origen: c.origen, estado: c.estado, ambiente: c.ambiente, deSena: c.pagoId !== null, monto: c.monto.toFixed(2), fecha: fechaTexto(c.fecha),
      numeroCompleto: c.numeroCompleto, cae: c.cae, caeVence: c.caeVence ? fechaTexto(c.caeVence) : null, pdfUrl: c.pdfUrl, error: c.error, observaciones: c.observaciones,
      receptor: c.receptorDocumento ? `${c.receptorNombre ?? ""} · ${c.receptorTipoDocumento} ${c.receptorDocumento}` : "Consumidor final",
    })),
    configurada, devuelta, faltaFacturar: importe(falta > 0n ? falta : 0n),
    // Para prellenar «Enviar por email»: la ficha de la clienta o quien compró la gift card online.
    emailCliente: venta.reserva?.cliente?.email ?? venta.giftCard?.compraOnline?.compradorEmail ?? null,
    puede: { facturar: puede("venta:registrar") && configurada && venta.estado === "COMPLETADA" && falta > 0n, reintentar: puede("venta:registrar"), recibo: puede("venta:registrar") && venta.estado !== "ANULADA", enviar: puede("venta:registrar") },
    recibo: venta.recibo ? { numero: venta.recibo.numero } : null,
  };
}

// ─── Envío por email ──────────────────────────────────────────────────────────

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validarEmail(para: string) {
  const e = para.trim().toLowerCase();
  if (!EMAIL.test(e) || e.length > 254) throw new DatosInvalidos("Email inválido");
  return e;
}

/** Un envío por destinatario y minuto: el doble clic no manda dos emails, pero se puede reenviar después. */
const claveEnvio = (para: string, ahora: Date) => `${createHash("sha256").update(para).digest("hex").slice(0, 16)}-${Math.floor(ahora.getTime() / 60_000)}`;

/** Manda por email una factura o nota de crédito autorizada (el PDF de Facturante va como enlace). */
export async function enviarComprobantePorEmail(db: Database, actorId: string, organizacionId: string, comprobanteId: string, para: string, ahora = new Date()) {
  exigirIds(comprobanteId);
  const email = validarEmail(para);
  return db.$transaction(async tx => {
    const c = await tx.comprobanteFiscal.findFirst({ where: { id: comprobanteId, organizacionId }, select: { id: true, sedeId: true, estado: true } });
    if (!c) throw new AccesoDenegado();
    await exigirSedeVenta(tx, actorId, organizacionId, c.sedeId, "venta:registrar");
    if (c.estado !== "AUTORIZADO") throw new DatosInvalidos("Solo se envía un comprobante autorizado");
    await encolarEmailComprobante(tx, { organizacionId, comprobanteId: c.id, envio: claveEnvio(email, ahora), para: email });
    await auditar(tx, organizacionId, actorId, "comprobante.enviar", "ComprobanteFiscal", c.id, { para: email });
    return { para: email };
  });
}

/** Manda por email el recibo de una venta (tiene que estar emitido). */
export async function enviarReciboPorEmail(db: Database, actorId: string, organizacionId: string, ventaId: string, para: string, ahora = new Date()) {
  exigirIds(ventaId);
  const email = validarEmail(para);
  return db.$transaction(async tx => {
    const v = await tx.venta.findFirst({ where: { id: ventaId, organizacionId }, select: { id: true, sedeId: true, recibo: { select: { numero: true } } } });
    if (!v) throw new AccesoDenegado();
    await exigirSedeVenta(tx, actorId, organizacionId, v.sedeId, "venta:registrar");
    if (!v.recibo) throw new DatosInvalidos("Emití el recibo antes de enviarlo");
    await encolarEmailRecibo(tx, { organizacionId, ventaId: v.id, envio: claveEnvio(email, ahora), para: email });
    await auditar(tx, organizacionId, actorId, "venta.recibo_enviar", "Venta", v.id, { para: email, numero: v.recibo.numero });
    return { para: email };
  });
}

// ─── Recibos sin validez fiscal ───────────────────────────────────────────────

/** Número de recibo con el formato de los comprobantes: 8 dígitos. */
export const numeroRecibo = (n: number) => String(n).padStart(8, "0");

/** Emite (o devuelve, si ya existe) el recibo de una venta, con el número correlativo siguiente de su sede. */
export async function emitirRecibo(db: Database, actorId: string, organizacionId: string, ventaId: string) {
  exigirIds(ventaId);
  return db.$transaction(async tx => {
    const venta = await tx.venta.findFirst({ where: { id: ventaId, organizacionId }, select: { id: true, sedeId: true, estado: true, recibo: { select: { numero: true } } } });
    if (!venta) throw new AccesoDenegado();
    await exigirSedeVenta(tx, actorId, organizacionId, venta.sedeId, "venta:registrar");
    if (venta.recibo) return { numero: venta.recibo.numero, nuevo: false };
    if (venta.estado === "ANULADA") throw new DatosInvalidos("La venta está anulada");
    // Serializa la numeración de la sede (y dos pedidos del mismo recibo): nadie toma el mismo número.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`recibo:${venta.sedeId}`}))`;
    const ya = await tx.reciboVenta.findUnique({ where: { ventaId }, select: { numero: true } });
    if (ya) return { numero: ya.numero, nuevo: false };
    const ultimo = await tx.reciboVenta.aggregate({ where: { sedeId: venta.sedeId }, _max: { numero: true } });
    const numero = (ultimo._max.numero ?? 0) + 1;
    await tx.reciboVenta.create({ data: { organizacionId, sedeId: venta.sedeId, ventaId, numero, emitidoPorId: actorId } });
    await auditar(tx, organizacionId, actorId, "venta.recibo", "Venta", ventaId, { numero });
    return { numero, nuevo: true };
  });
}

/** Datos del encabezado del recibo: sede y, si tiene, su identidad fiscal (para mostrar CUIT y razón social). */
export async function encabezadoRecibo(db: Database, actorId: string, organizacionId: string, ventaId: string) {
  exigirIds(ventaId);
  const venta = await db.venta.findFirst({ where: { id: ventaId, organizacionId }, select: { sedeId: true, recibo: { select: { numero: true, createdAt: true } }, sede: { select: { nombre: true, direccion: true, timezone: true } } } });
  if (!venta) throw new AccesoDenegado();
  await exigirSedeVenta(db, actorId, organizacionId, venta.sedeId, "venta:leer");
  if (!venta.recibo) return null;
  const fiscal = await db.configuracionFiscalSede.findUnique({ where: { organizacionId_sedeId_ambiente: { organizacionId, sedeId: venta.sedeId, ambiente: ambienteFacturacion() } }, include: { emisorFiscal: { select: { cuit: true, razonSocial: true } } } });
  return {
    numero: numeroRecibo(venta.recibo.numero), emitido: venta.recibo.createdAt, timezone: venta.sede.timezone,
    sede: { nombre: venta.sede.nombre, direccion: venta.sede.direccion }, emisor: fiscal ? { cuit: fiscal.emisorFiscal.cuit, razonSocial: fiscal.emisorFiscal.razonSocial } : null,
  };
}

// ─── Configuración ────────────────────────────────────────────────────────────

/** Estado de la facturación de la sede en el ambiente actual (para la configuración). Sin datos sensibles. */
export async function estadoFacturacionSede(db: Database, organizacionId: string, sedeId: string) {
  const ambiente = ambienteFacturacion();
  return { ambiente, lista: !!(await emisorDeSede(db, organizacionId, sedeId, ambiente)), automatica: await automaticaActiva(db, sedeId) };
}

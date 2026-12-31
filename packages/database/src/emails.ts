import { emailCodigoAcceso, emailFactura, emailGiftCard, emailInvitacion, emailRecibo, emailRecuperacion, emailReservaCancelada, emailReservaConfirmada, emailReservaReprogramada, fechaComprobante, fechaHora, type DatosEmailReserva, type MensajeEmail } from "@nailnet/domain/emails";
import { adjuntoCalendario, type AdjuntoEmail, type EventoTurno } from "@nailnet/domain/calendario";
import { enlaceMaps, whatsappLegible, enlaceWhatsapp } from "@nailnet/domain/sedes";
import { formatearCuit } from "@nailnet/domain/fiscal";
import { formatoPesos } from "@nailnet/domain/ventas";
import { RANGO_ENVIO, type EstadoEntrega } from "@nailnet/domain/resend";
import { cifrar, descifrar, type Llavero } from "@nailnet/domain/secretos";
import { tokenCancelacion, urlCancelacion } from "@nailnet/domain/enlace-cancelacion";
import { plazoCancelacion } from "@nailnet/contracts/publico";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { llaveroEntorno, plazoCancelacionOnline } from "./configuracion.ts";
import { ErrorPermanente, encolarJob, resumenError, type JobTomado } from "./jobs.ts";

type Tx = Prisma.TransactionClient;

/**
 * Emails transaccionales (P03). Ver docs/24-emails.md.
 *
 * - Se encolan en la misma transacción que el evento (outbox): si el cambio se revierte, no sale ningún
 *   email; si confirma, el trabajo existe aunque el proceso se caiga.
 * - La clave del trabajo es también la clave de idempotencia del proveedor y la de la evidencia
 *   (EnvioEmail): un mismo evento no genera dos emails, aunque el trabajo se ejecute dos veces.
 * - El payload lleva referencias. Los datos se leen al enviar: si la reserva cambió mientras tanto
 *   (se canceló, ya pasó), el email se omite y queda registrado por qué.
 * - El enlace de recuperación es un secreto: viaja cifrado con el llavero del servidor (doc 11).
 */
export const TIPO_EMAIL = {
  confirmada: "email.reserva_confirmada",
  cancelada: "email.reserva_cancelada",
  reprogramada: "email.reserva_reprogramada",
  recuperacion: "email.recuperacion",
  invitacion: "email.invitacion",
  codigoCliente: "email.codigo_cliente",
  giftCard: "email.gift_card",
  comprobante: "email.comprobante",
  recibo: "email.recibo",
} as const;
export const TIPOS_EMAIL: readonly string[] = Object.values(TIPO_EMAIL);

/** Lo que este módulo necesita para enviar. Lo arma el worker (Resend o transporte falso); las pruebas usan uno propio. */
export type TransporteEmail = {
  readonly nombre: "resend" | "simulado";
  /** Dirección del remitente: organizadora del `.ics` del turno. Sin ella, el turno sale sin calendario adjunto. */
  readonly remitente?: string;
  enviar(m: { para: string; asunto: string; html: string; texto: string; claveIdempotencia: string; etiquetas?: Record<string, string>; adjuntos?: AdjuntoEmail[] }, signal?: AbortSignal): Promise<{ id: string }>;
};

// ─── Encolar ─────────────────────────────────────────────────────────────────

type EventoReserva = { organizacionId: string; reservaId: string; tipo: string; estadoNuevo: string; detalle?: Prisma.InputJsonValue };

/**
 * Decide si un evento de reserva lleva email y lo encola. Lo llama `registrarEvento`, dentro de la
 * transacción del cambio:
 * - confirmada: reserva creada ya confirmada, o pendiente que se confirmó (seña aprobada);
 * - cancelada;
 * - reprogramada: un solo email con el horario nuevo (la reserva nueva no manda otra confirmación).
 * Sin email del cliente no se encola nada.
 */
export async function encolarEmailReserva(tx: Tx, ev: EventoReserva) {
  const d = (ev.detalle && typeof ev.detalle === "object" && !Array.isArray(ev.detalle) ? ev.detalle : {}) as Record<string, unknown>;
  let tipo: string;
  let payload: { reservaId: string; anteriorId?: string };
  // Doc 31, etapa 3b: `sentarTurno` reprograma con la clienta en el local; no hay nada que avisarle.
  if (d.sentada === true) return null;
  if (ev.tipo === "REPROGRAMADA" && typeof d.nuevaReservaId === "string") { tipo = TIPO_EMAIL.reprogramada; payload = { reservaId: d.nuevaReservaId, anteriorId: ev.reservaId }; }
  // Un cliente atendido en el momento (sin turno previo) no recibe confirmación: ya está en la sede.
  else if ((ev.tipo === "CREADA" && ev.estadoNuevo === "CONFIRMADA" && !d.reprogramadaDesde && !d.sinTurnoPrevio) || ev.tipo === "CONFIRMADA") { tipo = TIPO_EMAIL.confirmada; payload = { reservaId: ev.reservaId }; }
  else if (ev.tipo === "CANCELADA") { tipo = TIPO_EMAIL.cancelada; payload = { reservaId: ev.reservaId }; }
  else return null;
  const destino = await tx.reserva.findUnique({ where: { id: payload.reservaId }, select: { cliente: { select: { email: true } } } });
  if (!destino?.cliente?.email) return null;
  return encolarJob(tx, { tipo, clave: `${tipo}:${ev.reservaId}`, payload, organizacionId: ev.organizacionId });
}

const contextoRecuperacion = (tokenId: string) => `email.recuperacion|${tokenId}`;

/**
 * Encola el email de recuperación, en la transacción que emite el token. El enlace (que contiene el
 * token) va cifrado en el payload; en la base no queda en claro en ningún lado. Pocos intentos: el
 * enlace vence a los 30 minutos y después no tiene sentido mandarlo.
 */
export async function encolarEmailRecuperacion(tx: Tx, datos: { usuarioId: string; tokenId: string; enlace: string; llavero: Llavero }) {
  return encolarJob(tx, {
    tipo: TIPO_EMAIL.recuperacion, clave: `${TIPO_EMAIL.recuperacion}:${datos.tokenId}`, maxIntentos: 5,
    payload: { tokenId: datos.tokenId, usuarioId: datos.usuarioId, enlace: cifrar(datos.llavero, datos.enlace, contextoRecuperacion(datos.tokenId)) },
  });
}

const contextoCodigo =(codigoId: string) => `email.codigo_cliente|${codigoId}`;

/**
 * Código de acceso al portal (doc 33), en la transacción que lo emite. Como el enlace de recuperación,
 * viaja cifrado: en la base el código solo existe como hash. Pocos intentos: vence a los 10 minutos.
 */
export async function encolarEmailCodigoCliente(tx: Tx, datos: { organizacionId: string; codigoId: string; codigo: string; llavero: Llavero }) {
  return encolarJob(tx, {
    tipo: TIPO_EMAIL.codigoCliente, clave: `${TIPO_EMAIL.codigoCliente}:${datos.codigoId}`, maxIntentos: 3, organizacionId: datos.organizacionId,
    payload: { codigoId: datos.codigoId, codigo: cifrar(datos.llavero, datos.codigo, contextoCodigo(datos.codigoId)) },
  });
}

/** Gift card con email (doc 35): el código se manda a quien la recibe. Se arma al enviar, desde la base. */
export async function encolarEmailGiftCard(tx: Tx, datos: { organizacionId: string; giftCardId: string }) {
  return encolarJob(tx, { tipo: TIPO_EMAIL.giftCard, clave: `${TIPO_EMAIL.giftCard}:${datos.giftCardId}`, maxIntentos: 3, organizacionId: datos.organizacionId, payload: { giftCardId: datos.giftCardId } });
}

/**
 * Factura o nota de crédito autorizada (doc 36). `envio` distingue los envíos del mismo comprobante: «auto» al
 * autorizarse (a su receptor) o uno por pedido desde la venta (a `para`). Se arma al enviar, desde la base.
 */
export async function encolarEmailComprobante(tx: Tx | Database, datos: { organizacionId: string; comprobanteId: string; envio: string; para?: string | null }) {
  return encolarJob(tx, {
    tipo: TIPO_EMAIL.comprobante, clave: `${TIPO_EMAIL.comprobante}:${datos.comprobanteId}:${datos.envio}`, maxIntentos: 5, organizacionId: datos.organizacionId,
    payload: { comprobanteId: datos.comprobanteId, ...(datos.para ? { para: datos.para } : {}) },
  });
}

/** Recibo sin validez fiscal de una venta (doc 36), a pedido desde la venta. */
export async function encolarEmailRecibo(tx: Tx | Database, datos: { organizacionId: string; ventaId: string; envio: string; para: string }) {
  return encolarJob(tx, {
    tipo: TIPO_EMAIL.recibo, clave: `${TIPO_EMAIL.recibo}:${datos.ventaId}:${datos.envio}`, maxIntentos: 5, organizacionId: datos.organizacionId,
    payload: { ventaId: datos.ventaId, para: datos.para },
  });
}

const contextoInvitacion = (tokenId: string) => `email.invitacion|${tokenId}`;

/**
 * Encola el email con el enlace de activación, en la transacción que emite el token. Mismo cuidado que
 * la recuperación (enlace cifrado). Lleva la organización que invita: es la marca del email, aunque el
 * usuario ya pertenezca a otra. El enlace vale 72 h, así que se usan los intentos normales de la cola.
 */
export async function encolarEmailInvitacion(tx: Tx, datos: { organizacionId: string; usuarioId: string; tokenId: string; enlace: string; llavero: Llavero }) {
  return encolarJob(tx, {
    tipo: TIPO_EMAIL.invitacion, clave: `${TIPO_EMAIL.invitacion}:${datos.tokenId}`, organizacionId: datos.organizacionId,
    payload: { tokenId: datos.tokenId, usuarioId: datos.usuarioId, organizacionId: datos.organizacionId, enlace: cifrar(datos.llavero, datos.enlace, contextoInvitacion(datos.tokenId)) },
  });
}

// ─── Enviar ──────────────────────────────────────────────────────────────────

type Referencias = { organizacionId: string | null; reservaId?: string; usuarioId?: string };
/** El evento del turno para el `.ics`, sin la organizadora: la pone el transporte (es su remitente). */
type CalendarioArmado = Omit<EventoTurno, "organizador"> & { marca: string };
type Armado = (Referencias & { para: string; mensaje: MensajeEmail; calendario?: CalendarioArmado }) | (Referencias & { omitir: string });

const texto = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Tope de saltos al recorrer una cadena de reprogramaciones (una cadena real tiene pocos). */
const MAX_CADENA = 50;

/**
 * La reserva original de una cadena de reprogramaciones (cada reprogramación crea una reserva que apunta a
 * la que reemplaza) y cuántas veces se reprogramó. Da el UID del turno en los calendarios.
 */
export async function raizDeReserva(db: Database, reservaId: string): Promise<{ raizId: string; reprogramaciones: number }> {
  let actual = reservaId, saltos = 0;
  for (; saltos < MAX_CADENA; saltos++) {
    const r = await db.reserva.findUnique({ where: { id: actual }, select: { reemplazaId: true } });
    if (!r?.reemplazaId) break;
    actual = r.reemplazaId;
  }
  return { raizId: actual, reprogramaciones: saltos };
}

async function armarReserva(db: Database, job: Pick<JobTomado, "tipo" | "payload">, ahora: Date, conCalendario: boolean, enlaces: { portal: string | null; llavero: () => Llavero }): Promise<Armado> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  const reservaId = texto(p.reservaId), anteriorId = texto(p.anteriorId);
  if (!reservaId || (job.tipo === TIPO_EMAIL.reprogramada && !anteriorId)) throw new ErrorPermanente("Payload de email inválido");
  const r = await db.reserva.findUnique({
    where: { id: reservaId },
    select: {
      organizacionId: true, estado: true, saldoAFavor: { where: { tipo: "ACREDITACION" }, select: { monto: true } },
      sede: { select: { nombre: true, timezone: true, direccion: true, mapsUrl: true, whatsapp: true } },
      cliente: { select: { nombre: true, email: true } },
      items: { orderBy: { posicion: "asc" }, select: { inicio: true, fin: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true } } } },
    },
  });
  if (!r || !r.items.length) throw new ErrorPermanente("La reserva no existe");
  const ref: Referencias = { organizacionId: r.organizacionId, reservaId: anteriorId ?? reservaId };
  if (!r.cliente?.email) return { ...ref, omitir: "El cliente no tiene email" };
  if (r.items[0]!.inicio <= ahora) return { ...ref, omitir: "El turno ya empezó" };
  const esperado = job.tipo === TIPO_EMAIL.cancelada ? "CANCELADA" : "CONFIRMADA";
  // Una confirmación que llega tarde (el turno ya se canceló o se reprogramó) no se manda: el cliente
  // recibe el email del cambio, que es el que vale.
  if (r.estado !== esperado) return { ...ref, omitir: `La reserva ya no está ${esperado === "CANCELADA" ? "cancelada" : "confirmada"} (${r.estado})` };
  const org = await db.organizacion.findUniqueOrThrow({ where: { id: r.organizacionId }, select: { nombre: true } });
  const datos: DatosEmailReserva = {
    marca: org.nombre, sede: r.sede.nombre, timezone: r.sede.timezone, cliente: r.cliente.nombre,
    direccion: r.sede.direccion, mapsUrl: r.sede.mapsUrl, whatsapp: r.sede.whatsapp,
    items: r.items.map(i => ({ servicio: i.servicio.nombre, profesional: i.profesional.nombre, inicio: i.inicio })),
    conCalendario,
    // Doc 68. Sin la dirección del portal (una instalación sin configurar) el email sale igual, sin el botón.
    cancelar: job.tipo === TIPO_EMAIL.cancelada || !enlaces.portal ? null
      : { url: urlCancelacion(enlaces.portal, tokenCancelacion(enlaces.llavero(), reservaId)), plazo: plazoCancelacion(await plazoCancelacionOnline(db, r.organizacionId)) },
  };
  let mensaje: MensajeEmail;
  if (job.tipo === TIPO_EMAIL.reprogramada) {
    const anterior = await db.reservaItem.findFirst({ where: { reservaId: anteriorId! }, orderBy: { posicion: "asc" }, select: { inicio: true } });
    if (!anterior) throw new ErrorPermanente("La reserva original no existe");
    mensaje = emailReservaReprogramada({ ...datos, anterior: anterior.inicio });
  } else mensaje = job.tipo === TIPO_EMAIL.cancelada ? emailReservaCancelada({ ...datos, saldoAFavor: r.saldoAFavor.length ? formatoPesos(r.saldoAFavor.reduce((t, s) => t + centavos(s.monto), 0n)) : null }) : emailReservaConfirmada(datos);

  // El .ics: un evento del inicio del primero al fin del que termina último (con servicios a la vez, no
  // siempre es el último de la lista).
  const { raizId, reprogramaciones } = await raizDeReserva(db, reservaId);
  const lugar = `${org.nombre} ${r.sede.nombre}`;
  const mapa = enlaceMaps({ mapsUrl: r.sede.mapsUrl, direccion: r.sede.direccion, lugar });
  const servicios = r.items.map(i => i.servicio.nombre).join(" + ");
  const calendario: CalendarioArmado = {
    marca: org.nombre, reservaRaizId: raizId, reprogramaciones, cancelado: job.tipo === TIPO_EMAIL.cancelada,
    inicio: r.items[0]!.inicio, fin: r.items.reduce((f, i) => (i.fin > f ? i.fin : f), r.items[0]!.fin),
    titulo: `${servicios} · ${lugar}`,
    lugar: r.sede.direccion ? `${lugar}, ${r.sede.direccion}` : lugar,
    descripcion: [
      ...r.items.map(i => `${i.servicio.nombre} con ${i.profesional.nombre}, ${fechaHora(i.inicio, r.sede.timezone).hora} h`),
      ...(mapa ? [`Cómo llegar: ${mapa}`] : []),
      ...(r.sede.whatsapp ? [`Consultas o cambios por WhatsApp (${whatsappLegible(r.sede.whatsapp)}): ${enlaceWhatsapp(r.sede.whatsapp)}`] : []),
    ].join("\n"),
    url: mapa,
    asistente: { nombre: r.cliente.nombre, email: r.cliente.email },
  };
  return { ...ref, para: r.cliente.email, mensaje, ...(conCalendario ? { calendario } : {}) };
}

async function armarRecuperacion(db: Database, job: Pick<JobTomado, "payload">, ahora: Date, llavero: () => Llavero): Promise<Armado> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  const tokenId = texto(p.tokenId), cifrado = texto(p.enlace);
  if (!tokenId || !cifrado) throw new ErrorPermanente("Payload de email inválido");
  const t = await db.tokenRecuperacion.findUnique({
    where: { id: tokenId },
    select: { usadoEn: true, expiraEn: true, usuario: { select: { id: true, email: true, nombre: true, activo: true, membresias: { where: { activo: true, organizacion: { activo: true } }, orderBy: { createdAt: "asc" }, take: 1, select: { organizacion: { select: { id: true, nombre: true } } } } } } },
  });
  if (!t) throw new ErrorPermanente("El token de recuperación no existe");
  const org = t.usuario.membresias[0]?.organizacion ?? null;
  const ref: Referencias = { organizacionId: org?.id ?? null, usuarioId: t.usuario.id };
  // Usado, vencido o reemplazado por un pedido posterior (emitir uno nuevo consume los anteriores).
  if (t.usadoEn || t.expiraEn <= ahora) return { ...ref, omitir: "El enlace ya se usó, venció o fue reemplazado" };
  if (!t.usuario.activo || !org) return { ...ref, omitir: "Usuario deshabilitado" };
  const enlace = descifrar(llavero(), cifrado, contextoRecuperacion(tokenId));
  const minutos = Math.max(1, Math.floor((t.expiraEn.getTime() - ahora.getTime()) / 60_000));
  return { ...ref, para: t.usuario.email, mensaje: emailRecuperacion({ marca: org.nombre, nombre: t.usuario.nombre, enlace, minutos }) };
}

async function armarGiftCard(db: Database, job: Pick<JobTomado, "payload">): Promise<Armado> {
  const id = texto(((job.payload ?? {}) as Record<string, unknown>).giftCardId);
  if (!id) throw new ErrorPermanente("Payload de email inválido");
  const g = await db.giftCard.findUnique({
    where: { id },
    select: { organizacionId: true, codigo: true, compradorNombre: true, destinatarioNombre: true, destinatarioEmail: true, mensaje: true, venceEn: true, anuladaEn: true,
      sede: { select: { nombre: true, timezone: true, direccion: true, mapsUrl: true } }, items: { orderBy: { posicion: "asc" }, select: { servicioNombre: true } } },
  });
  if (!g) throw new ErrorPermanente("La gift card no existe");
  const ref: Referencias = { organizacionId: g.organizacionId };
  if (!g.destinatarioEmail) return { ...ref, omitir: "La gift card no tiene email" };
  if (g.anuladaEn) return { ...ref, omitir: "La gift card se anuló" };
  const org = await db.organizacion.findUniqueOrThrow({ where: { id: g.organizacionId }, select: { nombre: true } });
  return { ...ref, para: g.destinatarioEmail, mensaje: emailGiftCard({
    marca: org.nombre, sede: g.sede.nombre, direccion: g.sede.direccion, mapsUrl: g.sede.mapsUrl, timezone: g.sede.timezone, codigo: g.codigo,
    de: g.compradorNombre, para: g.destinatarioNombre, mensaje: g.mensaje, servicios: g.items.map(i => i.servicioNombre), vence: g.venceEn,
  }) };
}

const MEDIO_ETIQUETA: Record<string, string> = { EFECTIVO: "Efectivo", TRANSFERENCIA: "Transferencia", TARJETA_DEBITO: "Tarjeta de débito", TARJETA_CREDITO: "Tarjeta de crédito", MERCADO_PAGO: "Mercado Pago", OTRO: "Otro" };
// Como `centavos` de caja.ts (no se importa: caja → reservas → emails sería un ciclo).
const centavos = (d: Prisma.Decimal) => BigInt(new Prisma.Decimal(d).mul(100).toFixed(0));
const pesos = (d: Prisma.Decimal) => formatoPesos(centavos(d));
const fechaDia = (d: Date) => fechaComprobante(d.toISOString());

async function armarComprobante(db: Database, job: Pick<JobTomado, "payload">): Promise<Armado> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  const id = texto(p.comprobanteId);
  if (!id) throw new ErrorPermanente("Payload de email inválido");
  const c = await db.comprobanteFiscal.findUnique({
    where: { id },
    select: { organizacionId: true, clase: true, estado: true, numeroCompleto: true, fecha: true, monto: true, descripcion: true, razonSocial: true, cuit: true, cae: true, caeVence: true, pdfUrl: true, receptorEmail: true, sede: { select: { nombre: true } } },
  });
  if (!c) throw new ErrorPermanente("El comprobante no existe");
  const ref: Referencias = { organizacionId: c.organizacionId };
  const para = texto(p.para) ?? c.receptorEmail;
  if (!para) return { ...ref, omitir: "El comprobante no tiene email del receptor" };
  if (c.estado !== "AUTORIZADO" || !c.numeroCompleto) return { ...ref, omitir: `El comprobante no está autorizado (${c.estado})` };
  const org = await db.organizacion.findUniqueOrThrow({ where: { id: c.organizacionId }, select: { nombre: true } });
  return { ...ref, para, mensaje: emailFactura({
    marca: org.nombre, sede: c.sede.nombre, clase: c.clase, numero: c.numeroCompleto, fecha: fechaDia(c.fecha), monto: pesos(c.monto), descripcion: c.descripcion,
    emisor: c.razonSocial, cuit: formatearCuit(c.cuit), cae: c.cae, caeVence: c.caeVence ? fechaDia(c.caeVence) : null, pdfUrl: c.pdfUrl,
  }) };
}

async function armarRecibo(db: Database, job: Pick<JobTomado, "payload">): Promise<Armado> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  const ventaId = texto(p.ventaId), para = texto(p.para);
  if (!ventaId || !para) throw new ErrorPermanente("Payload de email inválido");
  const v = await db.venta.findUnique({
    where: { id: ventaId },
    select: {
      organizacionId: true, sedeId: true, estado: true, subtotal: true, descuento: true, total: true, anticipo: true, saldoAFavor: true, reservaId: true,
      recibo: { select: { numero: true, createdAt: true } }, sede: { select: { nombre: true, direccion: true, timezone: true } },
      reserva: { select: { clienteProvisional: true, cliente: { select: { nombre: true, apellido: true } } } },
      pack: { select: { cliente: { select: { nombre: true, apellido: true } } } },
      items: { orderBy: { posicion: "asc" }, select: { descripcion: true, subtotal: true, bonificado: true, canjeGiftCard: { select: { giftCard: { select: { codigo: true } } } } } },
      cobros: { orderBy: { createdAt: "asc" }, select: { id: true, tipo: true, medio: true, medioNombre: true, monto: true, revierteId: true } },
    },
  });
  if (!v) throw new ErrorPermanente("La venta no existe");
  const ref: Referencias = { organizacionId: v.organizacionId, reservaId: v.reservaId ?? undefined };
  if (!v.recibo) return { ...ref, omitir: "La venta no tiene recibo" };
  // Mismo criterio de ambiente que la facturación (facturacion.ts): producción solo con NAILNET_AMBIENTE=produccion.
  const ambiente = process.env.NAILNET_AMBIENTE === "produccion" ? "PRODUCCION" : "PRUEBA";
  const fiscal = await db.configuracionFiscalSede.findUnique({ where: { organizacionId_sedeId_ambiente: { organizacionId: v.organizacionId, sedeId: v.sedeId, ambiente } }, include: { emisorFiscal: { select: { cuit: true, razonSocial: true } } } });
  const org = await db.organizacion.findUniqueOrThrow({ where: { id: v.organizacionId }, select: { nombre: true } });
  const revertidos = new Set(v.cobros.flatMap(c => c.revierteId ? [c.revierteId] : []));
  const cobros = v.cobros.filter(c => c.tipo === "COBRO" && !revertidos.has(c.id));
  const saldo = centavos(v.total) - centavos(v.anticipo) - centavos(v.saldoAFavor) - cobros.reduce((s, c) => s + centavos(c.monto), 0n);
  const ficha = v.reserva?.cliente ?? v.pack?.cliente;
  const cliente = ficha ? `${ficha.nombre} ${ficha.apellido ?? ""}`.trim() : v.reserva?.clienteProvisional ?? null;
  const fecha = v.recibo.createdAt.toLocaleDateString("es-AR", { timeZone: v.sede.timezone, day: "2-digit", month: "2-digit", year: "numeric" });
  return { ...ref, para, mensaje: emailRecibo({
    marca: org.nombre, sede: v.sede.nombre, direccion: v.sede.direccion, numero: String(v.recibo.numero).padStart(8, "0"), fecha, cliente,
    emisor: fiscal ? { razonSocial: fiscal.emisorFiscal.razonSocial, cuit: formatearCuit(fiscal.emisorFiscal.cuit) } : null,
    items: v.items.map(i => [`${i.descripcion}${i.bonificado ? " (bonificado)" : i.canjeGiftCard ? ` (gift card ${i.canjeGiftCard.giftCard.codigo})` : ""}`, pesos(i.subtotal)]),
    totales: [
      ...(v.descuento.isZero() ? [] : [["Subtotal", pesos(v.subtotal)], ["Descuento", `− ${pesos(v.descuento)}`]] as [string, string][]),
      ["Total", pesos(v.total)],
      ...(v.anticipo.isZero() ? [] : [["Seña (Mercado Pago)", pesos(v.anticipo)]] as [string, string][]),
      ...(v.saldoAFavor.isZero() ? [] : [["Saldo a favor", pesos(v.saldoAFavor)]] as [string, string][]),
      ...cobros.map(c => [`Pagado · ${c.medioNombre ?? MEDIO_ETIQUETA[c.medio] ?? c.medio}`, pesos(c.monto)] as [string, string]),
      ...(saldo > 0n && v.estado !== "ANULADA" ? [["Saldo", formatoPesos(saldo)]] as [string, string][] : []),
    ],
    anulada: v.estado === "ANULADA",
  }) };
}

async function armarCodigoCliente(db: Database, job: Pick<JobTomado, "payload">, ahora: Date, llavero: () => Llavero): Promise<Armado> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  const codigoId = texto(p.codigoId), cifrado = texto(p.codigo);
  if (!codigoId || !cifrado) throw new ErrorPermanente("Payload de email inválido");
  const c = await db.codigoAccesoCliente.findUnique({ where: { id: codigoId }, select: { email: true, usadoEn: true, expiraEn: true, organizacion: { select: { id: true, nombre: true } } } });
  if (!c) throw new ErrorPermanente("El código de acceso no existe");
  const ref: Referencias = { organizacionId: c.organizacion.id };
  // Usado, vencido o anulado por un pedido posterior: mandarlo solo confundiría.
  if (c.usadoEn || c.expiraEn <= ahora) return { ...ref, omitir: "El código ya se usó, venció o fue reemplazado" };
  const codigo = descifrar(llavero(), cifrado, contextoCodigo(codigoId));
  const minutos = Math.max(1, Math.floor((c.expiraEn.getTime() - ahora.getTime()) / 60_000));
  return { ...ref, para: c.email, mensaje: emailCodigoAcceso({ marca: c.organizacion.nombre, codigo, minutos }) };
}

async function armarInvitacion(db: Database, job: Pick<JobTomado, "payload">, ahora: Date, llavero: () => Llavero): Promise<Armado> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  const tokenId = texto(p.tokenId), cifrado = texto(p.enlace), organizacionId = texto(p.organizacionId);
  if (!tokenId || !cifrado || !organizacionId) throw new ErrorPermanente("Payload de email inválido");
  const t = await db.tokenRecuperacion.findUnique({
    where: { id: tokenId },
    select: { usadoEn: true, expiraEn: true, usuario: { select: { id: true, email: true, nombre: true, activo: true, passwordHash: true, membresias: { where: { organizacionId }, select: { activo: true, organizacion: { select: { nombre: true, activo: true } } } } } } },
  });
  if (!t) throw new ErrorPermanente("El token de activación no existe");
  const ref: Referencias = { organizacionId, usuarioId: t.usuario.id };
  // Usado, vencido o reemplazado por otro enlace (emitir uno nuevo consume los anteriores).
  if (t.usadoEn || t.expiraEn <= ahora) return { ...ref, omitir: "El enlace ya se usó, venció o fue reemplazado" };
  if (t.usuario.passwordHash) return { ...ref, omitir: "El usuario ya activó su cuenta" };
  const m = t.usuario.membresias[0];
  if (!t.usuario.activo || !m?.activo || !m.organizacion.activo) return { ...ref, omitir: "Usuario deshabilitado" };
  const enlace = descifrar(llavero(), cifrado, contextoInvitacion(tokenId));
  return { ...ref, para: t.usuario.email, mensaje: emailInvitacion({ marca: m.organizacion.nombre, nombre: t.usuario.nombre, enlace, restanteMs: t.expiraEn.getTime() - ahora.getTime() }) };
}

export type ResultadoEmail = { envioId: string; estado: string; proveedorId?: string | null; motivo?: string; repetido?: boolean };

/**
 * Manejador de los trabajos `email.*`. Idempotente: si la evidencia ya registra el envío aceptado (el
 * trabajo se repite tras un lease vencido), no vuelve a enviar. Cada intento queda en EnvioEmail:
 * destinatario, asunto, intentos, último error y, al aceptarse, el id del proveedor.
 *
 * Errores: los transitorios se relanzan tal cual (la cola reintenta con espera creciente); los
 * permanentes llegan como ErrorPermanente (el worker traduce los del proveedor) y el envío queda FALLIDO.
 */
export async function procesarEmail(db: Database, transporte: TransporteEmail, job: Pick<JobTomado, "tipo" | "clave" | "payload" | "intentos" | "maxIntentos">, contexto: { ahora?: Date; llavero?: () => Llavero; signal?: AbortSignal; portal?: string | null } = {}): Promise<ResultadoEmail> {
  const ahora = contexto.ahora ?? new Date();
  const previo = await db.envioEmail.findUnique({ where: { clave: job.clave }, select: { id: true, estado: true, proveedorId: true, motivo: true } });
  // Ya aceptado por el proveedor (tiene id) u omitido: no se manda de nuevo. Un FALLIDO propio, sin id,
  // sí se reintenta si alguien rearma el trabajo (p. ej. después de verificar el dominio).
  if (previo && (previo.proveedorId || previo.estado === "OMITIDO")) return { envioId: previo.id, estado: previo.estado, proveedorId: previo.proveedorId, repetido: true };

  let armado: Armado;
  if (job.tipo === TIPO_EMAIL.recuperacion) armado = await armarRecuperacion(db, job, ahora, contexto.llavero ?? llaveroEntorno);
  else if (job.tipo === TIPO_EMAIL.codigoCliente) armado = await armarCodigoCliente(db, job, ahora, contexto.llavero ?? llaveroEntorno);
  else if (job.tipo === TIPO_EMAIL.invitacion) armado = await armarInvitacion(db, job, ahora, contexto.llavero ?? llaveroEntorno);
  else if (job.tipo === TIPO_EMAIL.giftCard) armado = await armarGiftCard(db, job);
  else if (job.tipo === TIPO_EMAIL.comprobante) armado = await armarComprobante(db, job);
  else if (job.tipo === TIPO_EMAIL.recibo) armado = await armarRecibo(db, job);
  else if (TIPOS_EMAIL.includes(job.tipo)) armado = await armarReserva(db, job, ahora, !!transporte.remitente, { portal: contexto.portal ?? null, llavero: contexto.llavero ?? llaveroEntorno });
  else throw new ErrorPermanente(`Tipo de email desconocido: ${job.tipo}`);

  const refs = { tipo: job.tipo, organizacionId: armado.organizacionId, reservaId: armado.reservaId ?? null, usuarioId: armado.usuarioId ?? null };
  if ("omitir" in armado) {
    const fila = await db.envioEmail.upsert({ where: { clave: job.clave }, create: { clave: job.clave, ...refs, estado: "OMITIDO", motivo: armado.omitir }, update: { estado: "OMITIDO", motivo: armado.omitir } });
    return { envioId: fila.id, estado: "OMITIDO", motivo: armado.omitir };
  }

  const datos = { destinatario: armado.para.slice(0, 320), asunto: armado.mensaje.asunto, proveedor: transporte.nombre };
  const fila = await db.envioEmail.upsert({
    where: { clave: job.clave },
    create: { clave: job.clave, ...refs, ...datos, estado: "PENDIENTE", intentos: 1 },
    update: { ...datos, intentos: { increment: 1 } },
    select: { id: true },
  });
  try {
    // El .ics va con el remitente como organizador: sin remitente conocido, el email sale sin él.
    const adjuntos = armado.calendario && transporte.remitente
      ? [adjuntoCalendario({ ...armado.calendario, organizador: { nombre: armado.calendario.marca, email: transporte.remitente } }, ahora)]
      : [];
    const { id } = await transporte.enviar({ para: armado.para, ...armado.mensaje, claveIdempotencia: job.clave, etiquetas: { tipo: job.tipo.replace(/^email\./, "") }, ...(adjuntos.length ? { adjuntos } : {}) }, contexto.signal);
    const estado = transporte.nombre === "simulado" ? "SIMULADO" : "ENVIADO";
    await db.envioEmail.update({ where: { id: fila.id }, data: { estado, proveedorId: id, enviadoEn: new Date(), ultimoError: null } });
    return { envioId: fila.id, estado, proveedorId: id };
  } catch (e) {
    const definitivo = e instanceof ErrorPermanente || job.intentos >= job.maxIntentos;
    await db.envioEmail.update({ where: { id: fila.id }, data: { estado: definitivo ? "FALLIDO" : "PENDIENTE", ultimoError: resumenError(e) } });
    throw e;
  }
}

// ─── Entrega (webhook del proveedor) ─────────────────────────────────────────

/**
 * Aplica un evento de entrega informado por el proveedor (entregado, demorado, rebotado, queja). Solo
 * avanza el estado: eventos repetidos o desordenados no lo hacen retroceder. Un id desconocido se
 * ignora (puede ser un email de otro ambiente que comparte la cuenta de Resend).
 */
export async function registrarEntregaEmail(db: Database, evento: { proveedorId: string; estado: EstadoEntrega; fecha: Date; motivo?: string | null }): Promise<"ACTUALIZADO" | "SIN_CAMBIO" | "DESCONOCIDO"> {
  for (let intento = 0; intento < 3; intento++) {
    const fila = await db.envioEmail.findUnique({ where: { proveedorId: evento.proveedorId.slice(0, 200) }, select: { id: true, estado: true } });
    if (!fila) return "DESCONOCIDO";
    if (RANGO_ENVIO[evento.estado]! <= RANGO_ENVIO[fila.estado]!) return "SIN_CAMBIO";
    const motivo = evento.motivo?.replace(/[\u0000-\u001f]+/g, " ").slice(0, 500) || null;
    // Condicional sobre el estado leído: dos eventos simultáneos no se pisan.
    const { count } = await db.envioEmail.updateMany({ where: { id: fila.id, estado: fila.estado }, data: { estado: evento.estado, eventoEn: evento.fecha, ...(motivo ? { motivo } : {}) } });
    if (count) return "ACTUALIZADO";
  }
  return "SIN_CAMBIO";
}

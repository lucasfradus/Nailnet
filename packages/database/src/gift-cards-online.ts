import { AccesoDenegado } from "@nailnet/domain";
import { aCentavos, importe } from "@nailnet/domain/catalogo";
import { generarToken, hashToken } from "@nailnet/domain/credenciales";
import { validarGiftCard } from "@nailnet/domain/gift-cards";
import { estadoPagoMercadoPago } from "@nailnet/domain/mercadopago";
import type { Llavero } from "@nailnet/domain/secretos";
import type { Database } from "./client.ts";
import { DatosInvalidos } from "./access.ts";
import { tokenMercadoPago } from "./configuracion.ts";
import { ambientePagos, encolarConsultaPago, TIPO_JOB_PAGO, type PagoExterno, type PasarelaMercadoPago, type ResultadoPago } from "./pagos.ts";
import { LimiteExcedido, serviciosPublicos, tokenConFormato } from "./publico.ts";
import { conReintento } from "./reservas.ts";
import { ACTOR_SISTEMA, registrarVentaGiftCardSistema } from "./ventas.ts";
import { revertirFacturasDeGiftCardDevuelta } from "./facturacion.ts";

// Gift cards compradas online desde el portal (doc 35, etapa 2). La compra guarda lo elegido y su precio; el
// pago es el mismo Checkout Pro de las señas (mismo webhook y mismo trabajo del worker). Al aprobarse se
// registra la venta de sistema y se emite la tarjeta; el código le llega por email a quien la recibe (o a
// quien la compró, si no indicó otro email) y el portal lo muestra al volver de Mercado Pago.

type Ambiente = "PRUEBA" | "PRODUCCION";
/** Lo que dura el link de pago. Si el pago llega después, la tarjeta se emite igual: el dinero ya entró. */
const VIDA_CHECKOUT_MS = 30 * 60_000;
const COMPRAS_POR_IP = 10, VENTANA_IP_MS = 60 * 60_000, RETORNOS_POR_COMPRA = 5;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type EntradaCompraGiftCard = { sedeId: string; servicioIds: string[]; comprador: { nombre: string; email: string }; destinatario: { nombre?: string | null; email?: string | null }; mensaje?: string | null };
type ServicioCompra = { servicioId: string; nombre: string; precio: string };

/**
 * Inicia la compra: valida, congela el precio de lista de cada servicio (los que la sede ofrece online), crea la
 * compra y su checkout, y pide la preferencia a Mercado Pago. Devuelve el token de consulta (una sola vez) y el link.
 */
export async function iniciarCompraGiftCard(db: Database, pasarela: PasarelaMercadoPago, entrada: EntradaCompraGiftCard & { ip?: string | null; urlApi: string; urlPortal: string }, ahora = new Date(), llavero?: Llavero): Promise<{ token: string; url: string }> {
  const compradorEmail = entrada.comprador.email.trim().toLowerCase();
  if (!EMAIL.test(compradorEmail) || compradorEmail.length > 254) throw new DatosInvalidos("Tu email es inválido: ahí te mandamos el comprobante");
  const g = validarGiftCard({ servicioIds: entrada.servicioIds, comprador: entrada.comprador.nombre, destinatario: entrada.destinatario.nombre, email: entrada.destinatario.email, mensaje: entrada.mensaje });
  if ("error" in g) throw new DatosInvalidos(g.error);
  // Solo lo que la sede ofrece online, al precio de lista del portal.
  const ofrecidos = new Map((await serviciosPublicos(db, entrada.sedeId)).map(s => [s.id, s]));
  const servicios: ServicioCompra[] = g.datos.servicioIds.map(id => {
    const s = ofrecidos.get(id);
    if (!s) throw new DatosInvalidos("Uno de los servicios ya no se ofrece online en esta sede");
    return { servicioId: s.id, nombre: s.nombre, precio: s.precio };
  });
  const total = servicios.reduce((t, s) => t + (aCentavos(s.precio) ?? 0n), 0n);
  const sede = await db.sede.findUniqueOrThrow({ where: { id: entrada.sedeId }, select: { organizacionId: true, nombre: true } });
  const ambiente = ambientePagos();
  const cuenta = await tokenMercadoPago(db, entrada.sedeId, ambiente, pasarela.renovarTokens ?? null, ahora, llavero);
  if (!cuenta) throw new DatosInvalidos("Esta sede todavía no vende gift cards online. Consultá en la sede.");
  if (entrada.ip) {
    const clave = hashToken(`gift:ip:${entrada.ip}`);
    if (await db.eventoPublico.count({ where: { tipo: "gift_card_online", clave, createdAt: { gte: new Date(ahora.getTime() - VENTANA_IP_MS) } } }) >= COMPRAS_POR_IP) throw new LimiteExcedido("Demasiados intentos desde esta conexión. Probá de nuevo más tarde.");
    await db.eventoPublico.create({ data: { tipo: "gift_card_online", clave } });
  }
  const { token, hash } = generarToken();
  const expiraEn = new Date(ahora.getTime() + VIDA_CHECKOUT_MS);
  const checkout = await db.$transaction(async tx => {
    const compra = await tx.compraGiftCard.create({ data: {
      organizacionId: sede.organizacionId, sedeId: entrada.sedeId, servicios, total: importe(total), compradorNombre: g.datos.comprador, compradorEmail,
      destinatarioNombre: g.datos.destinatario, destinatarioEmail: g.datos.email, mensaje: g.datos.mensaje, tokenHash: hash, expiraEn,
    }, select: { id: true } });
    return tx.checkoutPago.create({ data: { organizacionId: sede.organizacionId, sedeId: entrada.sedeId, compraGiftCardId: compra.id, proveedor: "MERCADO_PAGO", ambiente, monto: importe(total), expiraEn } });
  });
  // Mercado Pago exige HTTPS para notificar; en local la confirmación llega por el retorno.
  const urlNotificacion = entrada.urlApi.startsWith("https://") ? `${entrada.urlApi}/api/webhooks/mercadopago/${entrada.sedeId}` : null;
  const preferencia = await pasarela.crearPreferencia(cuenta.accessToken, {
    claveIdempotencia: checkout.id, referenciaExterna: checkout.id, monto: importe(total),
    titulo: `Gift card · ${servicios.map(s => s.nombre).join(" + ")} · ${sede.nombre}`.slice(0, 250),
    urlNotificacion, urlRetorno: `${entrada.urlPortal}/?giftcard=retorno`, expiraEn, ahora,
  }, ambiente);
  await db.checkoutPago.update({ where: { id: checkout.id }, data: { preferenciaId: preferencia.id, url: preferencia.url } });
  return { token, url: preferencia.url };
}

async function compraDelToken(db: Database, token: string | null) {
  if (!tokenConFormato(token)) throw new AccesoDenegado();
  const c = await db.compraGiftCard.findUnique({ where: { tokenHash: hashToken(token) }, include: { sede: { select: { nombre: true } }, giftCard: { select: { codigo: true, venceEn: true } } } });
  if (!c) throw new AccesoDenegado();
  return c;
}

/** Estado de la compra para el portal. Pagada: con el código (quien la compró puede verlo). */
export async function consultarCompraGiftCard(db: Database, token: string | null) {
  const c = await compraDelToken(db, token);
  return {
    estado: c.estado, total: c.total.toFixed(2), sede: c.sede.nombre, para: c.destinatarioNombre, email: c.destinatarioEmail ?? c.compradorEmail,
    servicios: (c.servicios as ServicioCompra[]).map(s => s.nombre),
    codigo: c.giftCard?.codigo ?? null, venceEn: c.giftCard?.venceEn.toISOString() ?? null,
  };
}

/** Volvió de Mercado Pago con un id de pago: se encola la misma consulta que dispara el webhook. */
export async function verificarPagoCompra(db: Database, token: string | null, pagoId: string) {
  const c = await compraDelToken(db, token);
  if (!/^\d{1,30}$/.test(pagoId)) throw new DatosInvalidos("Id de pago inválido");
  const origen = `retorno-gift:${c.id}`;
  const previos = await db.job.count({ where: { tipo: TIPO_JOB_PAGO, clave: { endsWith: `:${origen}` } } });
  const yaPedido = await db.job.count({ where: { clave: `mp:${ambientePagos()}:${pagoId}:${origen}` } });
  if (!yaPedido && previos >= RETORNOS_POR_COMPRA) throw new LimiteExcedido("Ya estamos verificando tu pago. Esperá unos minutos.");
  await encolarConsultaPago(db, { sedeId: c.sedeId, ambiente: ambientePagos(), pagoId, origen });
}

type EstadoGuardado = "EN_PROCESO" | "APROBADO" | "RECHAZADO" | "A_DEVOLVER" | "REEMBOLSADO";

/**
 * El pago de una compra de gift card (lo llama aplicarPago). Mismas reglas de idempotencia que la seña. Aprobado
 * con cuenta, moneda y monto correctos: venta de sistema + tarjeta, aunque el link haya vencido. Un segundo pago
 * aprobado de la misma compra queda A_DEVOLVER.
 */
export async function aplicarPagoCompra(db: Database, cuenta: { ambiente: Ambiente; cuentaId: string | null }, checkout: { id: string; compraGiftCardId: string; monto: { toFixed(n: number): string } }, pago: PagoExterno, ahora = new Date()): Promise<ResultadoPago> {
  const estadoExterno = estadoPagoMercadoPago(pago.status);
  const problemas: string[] = [];
  if (!cuenta.cuentaId || pago.cobradorId !== cuenta.cuentaId) problemas.push("la cuenta receptora no es la de la sede");
  if (pago.moneda !== "ARS") problemas.push(`moneda ${pago.moneda}`);
  if (aCentavos(pago.monto) !== aCentavos(checkout.monto.toFixed(2))) problemas.push(`monto ${pago.monto}, se esperaba ${checkout.monto.toFixed(2)}`);

  return conReintento(() => db.$transaction(async (tx): Promise<ResultadoPago> => {
    await tx.$queryRaw`SELECT id FROM "CompraGiftCard" WHERE id = ${checkout.compraGiftCardId}::uuid FOR UPDATE`;
    const compra = await tx.compraGiftCard.findUniqueOrThrow({ where: { id: checkout.compraGiftCardId } });
    const clave = { proveedor_ambiente_externoId: { proveedor: "MERCADO_PAGO" as const, ambiente: cuenta.ambiente, externoId: pago.id } };
    const existente = await tx.pago.findUnique({ where: clave });
    const guardar = (estado: EstadoGuardado, motivo: string | null) => {
      const aprobado = estado === "APROBADO" || estado === "A_DEVOLVER";
      const datos = { estado, estadoExterno: pago.status, detalleExterno: pago.statusDetail, monto: pago.monto, moneda: pago.moneda.slice(0, 10), motivo, ...(aprobado ? { aprobadoEn: existente?.aprobadoEn ?? pago.aprobadoEn ?? ahora } : {}) };
      return tx.pago.upsert({
        where: clave,
        create: { organizacionId: compra.organizacionId, sedeId: compra.sedeId, compraGiftCardId: compra.id, checkoutId: checkout.id, proveedor: "MERCADO_PAGO", ambiente: cuenta.ambiente, externoId: pago.id, ...datos },
        update: datos,
      });
    };
    if (estadoExterno === "REEMBOLSADO") {
      // Devolución o contracargo: la tarjeta no se toca sola, lo resuelve una persona. Si era el pago que la
      // pagó, sus facturas se revierten (doc 36); un pago a devolver no tenía venta.
      if (existente?.estado === "REEMBOLSADO") return { resultado: "SIN_CAMBIOS" };
      await guardar("REEMBOLSADO", existente?.motivo ?? null);
      if (existente?.estado === "APROBADO" && compra.giftCardId) {
        const tarjeta = await tx.giftCard.findUniqueOrThrow({ where: { id: compra.giftCardId }, select: { ventaId: true } });
        await revertirFacturasDeGiftCardDevuelta(tx, compra.organizacionId, ACTOR_SISTEMA, tarjeta.ventaId);
      }
      return { resultado: "REEMBOLSADO" };
    }
    if (existente && ["APROBADO", "A_DEVOLVER", "REEMBOLSADO"].includes(existente.estado)) return { resultado: "SIN_CAMBIOS" };
    if (estadoExterno !== "APROBADO") {
      if (existente?.estado === estadoExterno && existente.estadoExterno === pago.status) return { resultado: "SIN_CAMBIOS" };
      await guardar(estadoExterno, null);
      return { resultado: estadoExterno };
    }
    const aDevolver = async (motivo: string): Promise<ResultadoPago> => { await guardar("A_DEVOLVER", motivo); return { resultado: "A_DEVOLVER", motivo }; };
    if (problemas.length) return aDevolver(problemas.join("; "));
    if (compra.estado === "PAGADA") return aDevolver("la compra ya estaba pagada");
    await guardar("APROBADO", null);
    const servicios = compra.servicios as ServicioCompra[];
    const r = await registrarVentaGiftCardSistema(tx, compra.organizacionId, compra.sedeId, {
      id: compra.id, items: servicios.map(s => ({ servicioId: s.servicioId, nombre: s.nombre, precio: aCentavos(s.precio) ?? 0n })),
      comprador: compra.compradorNombre, destinatario: compra.destinatarioNombre, email: compra.destinatarioEmail ?? compra.compradorEmail, mensaje: compra.mensaje, pagoExternoId: pago.id,
    });
    await tx.compraGiftCard.update({ where: { id: compra.id }, data: { estado: "PAGADA", giftCardId: r.giftCard.id } });
    // La factura automática (si la hay) se creó con el cobro, sin ficha de cliente: le llega a quien la compró.
    await tx.comprobanteFiscal.updateMany({ where: { ventaId: r.ventaId, clase: "FACTURA", receptorEmail: null }, data: { receptorEmail: compra.compradorEmail } });
    return { resultado: "APROBADO" };
  }, { maxWait: 10_000, timeout: 20_000 }));
}

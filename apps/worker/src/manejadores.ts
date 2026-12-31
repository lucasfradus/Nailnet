import type { Database } from "@nailnet/database";
import { origen } from "@nailnet/domain/red";
import { renovarTokensPorVencer } from "@nailnet/database/configuracion";
import { ErrorPermanente, purgarJobsCompletados, type Manejador } from "@nailnet/database/jobs";
import { TIPO_JOB_CONCILIACION, TIPO_JOB_PAGO, conciliarPagos, procesarPagoMercadoPago, type PasarelaMercadoPago } from "@nailnet/database/pagos";
import { limpiarDatosPublicos } from "@nailnet/database/publico";
import { ErrorProveedor, buscarPagos, crearPreferencia, obtenerPago, refrescarTokens } from "@nailnet/integrations/mercadopago";
import { TIPOS_EMAIL, procesarEmail, type TransporteEmail } from "@nailnet/database/emails";
import { ErrorResend, enmascararEmail, transporteFalso, transporteResend } from "@nailnet/integrations/resend";
import { TIPO_JOB_BUSQUEDA_META, TIPO_JOB_META, buscarEventosMeta, procesarEventoMeta, type EnviarMeta } from "@nailnet/database/meta";
import { ErrorMeta, conversionesMeta } from "@nailnet/integrations/meta";
import { TIPO_JOB_CONCILIACION_FACTURAS, TIPO_JOB_FACTURA, conciliarComprobantes, emitirComprobante, type Facturador } from "@nailnet/database/facturacion";
import { consultarComprobante, emitirComprobante as emitirEnFacturante } from "@nailnet/integrations/facturante";

/** Facturante (doc 36): sin configuración global; cada sede trae su cuenta y el ambiente sale de NAILNET_AMBIENTE. */
const facturador: Facturador = {
  emitir: (credencial, pedido) => emitirEnFacturante(credencial, pedido),
  consultar: (credencial, id) => consultarComprobante(credencial, id),
};

/**
 * Transporte de emails (P03, doc 24):
 * - con RESEND_API_KEY (y RESEND_FROM, obligatorio con ella), Resend. RESEND_REPLY_TO, opcional, es
 *   adónde llegan las respuestas (útil mientras el remitente es de un dominio prestado);
 * - sin clave, fuera de producción o con EMAIL_SIMULADO=true, el transporte falso: no sale nada a la
 *   red y el mensaje se muestra en la consola (el contenido completo solo fuera de producción, porque el
 *   de recuperación lleva un enlace de acceso);
 * - sin clave en producción, ninguno: los trabajos de email quedan pendientes (no se pierden y /ready
 *   avisa que se atrasan) hasta que se configure.
 */
function crearTransporte(): TransporteEmail | null {
  const apiKey = process.env.RESEND_API_KEY;
  if (apiKey) {
    const de = process.env.RESEND_FROM;
    if (!de) throw new Error("RESEND_FROM es obligatoria junto con RESEND_API_KEY (p. ej. «Sicurella <turnos@dominio-verificado>»)");
    const responderA = process.env.RESEND_REPLY_TO || undefined;
    const resend = transporteResend({ apiKey, de, responderA });
    // Un 4xx de Resend (validación, dominio sin verificar, clave inválida) no se arregla reintentando: va
    // directo a revisión. Red, 429 y 5xx se relanzan tal cual y la cola reintenta.
    return { nombre: "resend", remitente: resend.remitente, enviar: (m, signal) => resend.enviar(m, signal).catch(e => { throw e instanceof ErrorResend ? new ErrorPermanente(e.message) : e; }) };
  }
  const produccion = process.env.NODE_ENV === "production";
  if (produccion && process.env.EMAIL_SIMULADO !== "true") return null;
  return transporteFalso({
    registrar: m => console.info(`[email simulado] ${enmascararEmail(m.para)} · ${m.asunto}${produccion ? "" : `\n${m.texto}\n`}`),
  });
}
const transporte = crearTransporte();
/** Para el botón «Cancelar turno» de los emails (doc 68). Sin esta variable salen sin el botón y derivan a la sede. */
const portal = origen(process.env.PORTAL_ORIGIN);
if (transporte && !portal) console.warn("Falta PORTAL_ORIGIN: los emails de turnos salen sin el botón «Cancelar turno»");
export const transporteEmail = transporte?.nombre ?? null;

/**
 * Aplicación de Mercado Pago de NailNet: renovar tokens solo necesita client id y secret. Sin ellas
 * los cobros usan el token guardado tal cual y no se renueva nada.
 */
const aplicacion = process.env.MP_APP_ID && process.env.MP_CLIENT_SECRET ? { clientId: process.env.MP_APP_ID, clientSecret: process.env.MP_CLIENT_SECRET } : null;

const pasarela: PasarelaMercadoPago = {
  crearPreferencia: (token, preferencia, ambiente) => crearPreferencia(token, preferencia, ambiente),
  obtenerPago: (token, id) => obtenerPago(token, id),
  buscarPagos: (token, referencia) => buscarPagos(token, referencia),
  ...(aplicacion ? { renovarTokens: (refreshToken: string) => refrescarTokens(aplicacion, refreshToken) } : {}),
};

/**
 * Conversiones de Meta (doc 46): solo con META_PIXEL_ID y META_ACCESS_TOKEN. Mal configurado no tira abajo el worker,
 * que también confirma señas: avisa en el log y no manda nada.
 */
function crearMeta(): EnviarMeta | null {
  const pixelId = process.env.META_PIXEL_ID?.trim(), token = process.env.META_ACCESS_TOKEN?.trim();
  if (!pixelId && !token) return null;
  try {
    const enviar = conversionesMeta({ pixelId: pixelId ?? "", token: token ?? "", codigoPrueba: process.env.META_TEST_EVENT_CODE?.trim() || undefined });
    return (evento, signal) => enviar(evento, signal).catch(e => { throw e instanceof ErrorMeta ? new ErrorPermanente(e.message) : e; });
  } catch (e) { console.warn(`Conversiones de Meta apagadas: ${e instanceof Error ? e.message : "configuración inválida"}`); return null; }
}
const meta = crearMeta();
export const metaHabilitado = meta !== null;

export const TIPO_RENOVACION_MP = "mercadopago.renovacion";
export const renovacionHabilitada = aplicacion !== null;

/**
 * Tipos de trabajo que este worker sabe ejecutar. Un tipo que no figura acá no se toma: queda
 * pendiente para un worker que lo conozca, sin gastar intentos. Cada manejador debe ser idempotente.
 */
export function manejadores(db: Database): Record<string, Manejador> {
  return {
    "mantenimiento.limpieza": async () => ({ ...await limpiarDatosPublicos(db), jobs: await purgarJobsCompletados(db) }),
    // R04: consulta el pago a Mercado Pago y lo aplica a la reserva. Solo credenciales o pedido inválidos
    // (400, 401, 403) van directo a revisión. Un 404 se reintenta: el pago puede no ser consultable
    // todavía segundos después de la notificación, y perderlo sería perder una seña cobrada.
    [TIPO_JOB_PAGO]: async job => {
      try { return await procesarPagoMercadoPago(db, pasarela, job.payload); }
      catch (e) { throw e instanceof ErrorProveedor && [400, 401, 403].includes(e.status) ? new ErrorPermanente(e.message) : e; }
    },
    // Busca pagos cuya notificación y retorno se perdieron (doc 23). Una sede que falla frena la vuelta, que se reintenta.
    [TIPO_JOB_CONCILIACION]: () => conciliarPagos(db, pasarela),
    // Doc 36: emite un comprobante encolado (una sola vez; lo incierto queda para revisión en la venta).
    [TIPO_JOB_FACTURA]: job => emitirComprobante(db, facturador, job.payload),
    // Consulta los comprobantes que ARCA todavía no autorizó y marca los envíos interrumpidos.
    [TIPO_JOB_CONCILIACION_FACTURAS]: () => conciliarComprobantes(db, facturador),
    // Renueva los tokens OAuth antes de que venzan, aunque la sede no esté cobrando. Una cuenta que
    // falla no frena a las demás; se vuelve a intentar en la próxima vuelta.
    ...(pasarela.renovarTokens ? { [TIPO_RENOVACION_MP]: () => renovarTokensPorVencer(db, pasarela.renovarTokens!) } : {}),
    // Doc 46: busca reservas, asistencias y ventas para avisarle a Meta, y manda cada una.
    ...(meta ? {
      [TIPO_JOB_BUSQUEDA_META]: () => buscarEventosMeta(db),
      [TIPO_JOB_META]: ((job, { signal }) => procesarEventoMeta(db, meta, job, signal)) satisfies Manejador,
    } : {}),
    // P03: confirmación, cancelación y reprogramación de turnos; recuperación de contraseña. Idempotentes:
    // la clave del trabajo es la Idempotency-Key de Resend y la de la evidencia (EnvioEmail).
    ...(transporte ? Object.fromEntries(TIPOS_EMAIL.map(tipo => [tipo, ((job, { signal }) => procesarEmail(db, transporte, job, { signal, portal })) satisfies Manejador])) : {}),
  };
}

/** Clave por hora: varias instancias encolan la misma limpieza y queda un solo trabajo. */
export const claveLimpieza = (ahora: Date) => `mantenimiento.limpieza:${ahora.toISOString().slice(0, 13)}`;
export const claveRenovacion = (ahora: Date) => `${TIPO_RENOVACION_MP}:${ahora.toISOString().slice(0, 13)}`;
/** Cada 10 minutos: la conciliación mira checkouts de las últimas horas, no hace falta más seguido. */
export const claveConciliacion = (ahora: Date) => `${TIPO_JOB_CONCILIACION}:${ahora.toISOString().slice(0, 15)}`;
export const claveConciliacionFacturas = (ahora: Date) => `${TIPO_JOB_CONCILIACION_FACTURAS}:${ahora.toISOString().slice(0, 15)}`;
export const claveBusquedaMeta = (ahora: Date) => `${TIPO_JOB_BUSQUEDA_META}:${ahora.toISOString().slice(0, 15)}`;
export { TIPO_JOB_BUSQUEDA_META, TIPO_JOB_CONCILIACION_FACTURAS };

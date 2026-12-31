import type { FuenteIncidencia, TipoIncidencia } from "./incidencias.ts";

/**
 * Incidencias en castellano claro (doc 28, «Textos para la sede»). Quien las resuelve es recepción o la
 * administración de la sede: no lee inglés ni códigos. El error crudo que guardan las fuentes (respuesta
 * de Resend, de Mercado Pago, de Facturante/ARCA, del worker) se traduce acá a «qué pasó / qué hacer»;
 * si no se reconoce, queda el texto genérico del tipo y el crudo solo se muestra en «Detalle técnico».
 *
 * Las reglas son patrones sobre el texto del proveedor: la primera que coincide gana, así que van de lo
 * más específico a lo más general. Un caso nuevo visto en producción se suma con su test.
 */
export type Explicacion = {
  /** Caso reconocido (estable, para tests); `generico` cuando el error no se reconoció o no había error. */
  caso: string;
  quePaso: string;
  queHacer: string;
  /** El arreglo es corregir el email de la clienta: la ficha ofrece «Corregir email» como botón principal. */
  corregirEmail: boolean;
};

type Regla = { caso: string; patron: RegExp; quePaso: string; queHacer: string };

const AVISAR_OTRO_MEDIO = "Si el aviso era importante, escribile por WhatsApp o llamala.";
const CORREGIR_EMAIL = "Confirmá el email con la clienta (por WhatsApp o en el local) y corregilo en su ficha. Después marcá la incidencia como resuelta.";
const AVISAR_ADMIN = "No es un problema de la clienta. Avisale a quien administra el sistema; cuando esté arreglado, reintentá.";

// ─── Emails: rebotes informados por el proveedor (motivo del webhook de Resend/SES) ──────────────────
const REBOTES: Regla[] = [
  { caso: "rebote_suprimido", patron: /suppress/i,
    quePaso: "Esta dirección ya había rebotado antes, así que el servicio de emails dejó de escribirle.",
    queHacer: CORREGIR_EMAIL },
  { caso: "buzon_lleno", patron: /(mailbox|inbox|casilla)[^.]{0,20}full|over ?quota|quota exceeded|insufficient (system )?storage|\b[45]\.2\.2\b/i,
    quePaso: "La casilla de la clienta está llena y no acepta más correos.",
    queHacer: `El email está bien escrito: no hace falta corregirlo. ${AVISAR_OTRO_MEDIO}` },
  { caso: "dominio_inexistente", patron: /(domain|host)[^.]{0,30}(not found|does ?n[o']t exist|not exist)|\b5\.1\.2\b|no mx|unrouteable|\bdns\b/i,
    quePaso: "El dominio del email (lo que va después de la @) no existe. Suele ser un error de tipeo, como «gmial.com» o «hotmial.com».",
    queHacer: CORREGIR_EMAIL },
  { caso: "buzon_inexistente", patron: /does ?n[o']t exist|not exist|no such (user|mailbox)|user unknown|unknown (user|recipient)|mailbox (is )?(unavailable|not found)|address not found|recipient address rejected|invalid (recipient|mailbox)|\b5\.1\.1\b|account[^.]{0,20}(disabled|inactive|deleted)/i,
    quePaso: "La casilla de email no existe: probablemente está mal escrita o la cuenta se dio de baja.",
    queHacer: CORREGIR_EMAIL },
  { caso: "rebote_bloqueado", patron: /spam|blocked|block ?list|blacklist|\bpolicy\b|\b5\.7\.\d\b/i,
    quePaso: "El servidor de correo de la clienta rechazó el email por sus filtros (lo tomó como correo no deseado).",
    queHacer: `El email no está mal escrito. ${AVISAR_OTRO_MEDIO}` },
  { caso: "rebote_temporal", patron: /soft bounce|transient|temporar|try again later|\b4\.\d\.\d\b/i,
    quePaso: "El servidor de correo de la clienta no aceptó el email en ese momento (un problema temporal de su lado).",
    queHacer: `No hace falta corregir el email. ${AVISAR_OTRO_MEDIO}` },
  { caso: "rebote_duro", patron: /hard bounce|permanent/i,
    quePaso: "El email de la clienta no acepta correo: la dirección no existe o está mal escrita.",
    queHacer: CORREGIR_EMAIL },
];

// ─── Errores al mandar (respuesta de la API de Resend o configuración del worker) ────────────────────
// El remitente va antes que el email inválido: «testing emails to your own email address» nombra un email.
const ENVIO_EMAIL: Regla[] = [
  { caso: "remitente_sin_verificar", patron: /domain[^\n]*not verified|verify a domain|testing emails to your own/i,
    quePaso: "El servicio de emails no tiene habilitado el remitente (el dominio de envío no está verificado).",
    queHacer: AVISAR_ADMIN },
  { caso: "email_invalido", patron: /validation_error[^\n]*(\bto\b|recipient|email address)|invalid [`'"]?to[`'"]?|invalid email/i,
    quePaso: "El email de la clienta está mal escrito, así que no se pudo mandar.",
    queHacer: CORREGIR_EMAIL },
  { caso: "email_configuracion", patron: /api[ _]?key|unauthori[sz]ed|RESEND_FROM|Remitente de Resend|respondió 40[13]\b/i,
    quePaso: "El sistema no pudo conectarse con el servicio de emails (falta configuración o la clave venció).",
    queHacer: AVISAR_ADMIN },
  { caso: "limite_envios", patron: /rate_limit|daily_quota|respondió 429\b/i,
    quePaso: "Se mandaron muchos emails juntos y el servicio frenó los envíos por un rato.",
    queHacer: "Reintentá en unos minutos." },
];

// ─── Mercado Pago (trabajos de consulta de pagos y renovación de la conexión) ─────────────────────────
const MERCADO_PAGO: Regla[] = [
  { caso: "mp_credenciales", patron: /Mercado Pago respondió 40[13]\b|invalid[_ ]access[_ ]token|unauthorized|invalid_grant/i,
    quePaso: "La conexión de la sede con Mercado Pago venció o se desconectó, así que el sistema no puede consultar los pagos.",
    queHacer: "Quien administra la sede tiene que volver a vincular Mercado Pago desde la configuración de la sede. Después reintentá." },
  { caso: "mp_pago_inexistente", patron: /Mercado Pago respondió 404\b|Id de pago inválido/i,
    quePaso: "Mercado Pago no encontró el pago que se quería consultar.",
    queHacer: "Buscalo en el panel de Mercado Pago. Si no existe, marcá la incidencia como resuelta." },
];

// ─── Facturante / ARCA (comprobantes fiscales) ────────────────────────────────────────────────────────
const FACTURACION: Regla[] = [
  { caso: "facturante_credenciales", patron: /autenticar en Facturante|Facturante respondió 401\b|credencial/i,
    quePaso: "El sistema no pudo entrar a Facturante con el usuario y la clave de la sede.",
    queHacer: "Quien administra la sede tiene que revisar las credenciales de Facturante. Después reintentá la emisión." },
  { caso: "arca_receptor", patron: /documento|\bcuit\b|\bcuil\b|\bdni\b|receptor|DocNro|DocTipo/i,
    quePaso: "ARCA no aceptó los datos de quien recibe la factura (documento o CUIT).",
    queHacer: "Revisá el documento en la ficha de la clienta o en la venta, corregilo y reintentá la emisión." },
  { caso: "arca_punto_venta", patron: /punto de venta|PtoVta/i,
    quePaso: "El punto de venta configurado no está habilitado en ARCA.",
    queHacer: "Quien administra la sede tiene que revisar el punto de venta en ARCA y en Facturante. Después reintentá la emisión." },
  { caso: "arca_fecha", patron: /fecha|CbteFch|FchServ/i,
    quePaso: "ARCA no aceptó la fecha de la factura.",
    queHacer: "Suele pasar con ventas de días anteriores. Consultá con quien administra antes de reintentar." },
  { caso: "arca_importe", patron: /importe|ImpTotal|ImpNeto/i,
    quePaso: "ARCA no aceptó el importe de la factura.",
    queHacer: "Consultá con quien administra antes de reintentar: puede haber un error en la venta." },
];

// ─── Común a cualquier proveedor ─────────────────────────────────────────────────────────────────────
const SIN_RESPUESTA: Regla = { caso: "sin_respuesta", patron: /no respondió|timeout|timed out|AbortError|ECONN|ETIMEDOUT|fetch failed|socket hang up|error de red/i,
  quePaso: "El servicio externo no respondió a tiempo (un corte momentáneo de internet o del proveedor).",
  queHacer: "Reintentá. Si vuelve a pasar, avisale a quien administra el sistema." };

// ─── Pagos a devolver: motivos que deja el sistema al registrar el pago (doc 23) ─────────────────────
const MOTIVOS_PAGO: { caso: string; patron: RegExp; quePaso: string }[] = [
  { caso: "pago_duplicado", patron: /ya tenía un pago aprobado|duplicado/i, quePaso: "La clienta pagó dos veces la seña del mismo turno." },
  { caso: "pago_reserva_cancelada", patron: /reserva estaba cancelada/i, quePaso: "Se cobró la seña de un turno que ya estaba cancelado." },
  { caso: "pago_tardio", patron: /retención vencida/i, quePaso: "El pago llegó tarde y, mientras tanto, otra persona tomó ese horario." },
  { caso: "pago_compra_ya_pagada", patron: /compra ya estaba pagada/i, quePaso: "Se cobró dos veces la misma gift card." },
  { caso: "pago_monto_distinto", patron: /monto|moneda/i, quePaso: "Se cobró un monto distinto al que correspondía." },
  { caso: "pago_otra_cuenta", patron: /cuenta/i, quePaso: "El pago entró en una cuenta de Mercado Pago que no es la de la sede." },
];

// ─── Texto base de cada tipo (cuando no hay error o no se reconoce) ──────────────────────────────────
const BASE: Record<TipoIncidencia, { quePaso: string; queHacer: string }> = {
  TRABAJO_FALLIDO: { quePaso: "Una tarea automática del sistema falló y no se va a volver a intentar sola.",
    queHacer: "Si sabés que la causa ya se arregló, reintentala. Si no, avisale a quien administra el sistema." },
  TRABAJO_ATRASADO: { quePaso: "Una tarea automática lleva más de 5 minutos esperando: el proceso que las ejecuta está caído o demorado.",
    queHacer: "No hace falta hacer nada: se retoma sola cuando el proceso vuelve. Si sigue así más de una hora, avisale a quien administra el sistema." },
  TRABAJO_TRABADO: { quePaso: "Una tarea automática quedó a mitad de camino.",
    queHacer: "No hace falta hacer nada: el sistema la retoma solo. Si sigue así más de una hora, avisale a quien administra el sistema." },
  PAGO_A_DEVOLVER: { quePaso: "Se cobró un pago que no corresponde y hay que devolverlo.",
    queHacer: "Devolvelo desde el panel de Mercado Pago (o acordá otra solución con la clienta) y registrá acá la devolución con el número de operación." },
  PAGO_SIN_IMPUTAR: { quePaso: "La clienta pagó la seña, pero el turno se canceló o se reprogramó y la seña quedó sin turno ni saldo a favor.",
    queHacer: "Hablá con la clienta: devolvele la seña desde Mercado Pago y registrá la devolución, o pasala al turno nuevo y marcá la incidencia como resuelta contando qué se hizo." },
  PAGO_AMBIGUO: { quePaso: "Mercado Pago dejó el pago «en proceso» hace más de media hora: todavía no se sabe si se cobró.",
    queHacer: "Buscalo en el panel de Mercado Pago antes de tocar el turno. Marcá la incidencia como revisada y, cuando se aclare, como resuelta." },
  PAGO_REEMBOLSADO_CON_TURNO: { quePaso: "Mercado Pago devolvió la seña (un reembolso o un desconocimiento de la clienta), pero el turno sigue en pie.",
    queHacer: "Hablá con la clienta y decidí si el turno se mantiene. Después marcá la incidencia como resuelta contando qué se decidió." },
  PAGO_GIFT_CARD_DEVUELTA: { quePaso: "Mercado Pago devolvió el pago de una gift card comprada online, pero la tarjeta todavía se puede usar. Su factura ya se anuló.",
    queHacer: "Si la tarjeta no se usó, anulá su venta: eso la anula y la incidencia se cierra sola. Si ya se canjeó, marcala como resuelta contando qué se decidió." },
  PAGO_DEVUELTO_SALDO_USADO: { quePaso: "Mercado Pago devolvió una seña que había quedado como saldo a favor, pero la clienta ya la usó en una venta.",
    queHacer: "Hablá con la clienta para cobrarle esa parte o decidí asumirla. Después marcá la incidencia como resuelta contando qué se hizo. Lo que no había usado ya se le descontó del saldo." },
  EMAIL_FALLIDO: { quePaso: "Un email para la clienta no se pudo mandar.",
    queHacer: `La clienta no recibió el aviso. ${AVISAR_OTRO_MEDIO}` },
  EMAIL_REBOTADO: { quePaso: "El email que le mandamos a la clienta volvió: la dirección no existe o no acepta correo.",
    queHacer: CORREGIR_EMAIL },
  EMAIL_QUEJA: { quePaso: "La clienta marcó nuestro email como spam (correo no deseado).",
    queHacer: "No le mandes más emails hasta hablar con ella. Preguntale si prefiere que le avisemos por WhatsApp." },
  COMPROBANTE_ERROR: { quePaso: "La factura no se pudo emitir. Es seguro que no salió.",
    queHacer: "Si sabés que la causa ya se arregló, reintentá la emisión. Si no, avisale a quien administra la sede." },
  COMPROBANTE_RECHAZADO: { quePaso: "ARCA rechazó la factura.",
    queHacer: "Corregí la causa y reintentá la emisión: sale con el mismo código, sin duplicarse. Si no sabés qué corregir, avisale a quien administra la sede." },
  COMPROBANTE_INCIERTO: { quePaso: "Facturante no respondió y no se sabe si la factura salió.",
    queHacer: "Buscala en el panel de Facturante con el código externo. Si existe, no reintentes: marcá la incidencia como resuelta. Si no existe, reintentá la emisión." },
  COMPROBANTE_DEMORADO: { quePaso: "La factura lleva más de dos horas esperando la autorización de ARCA.",
    queHacer: "El sistema la sigue consultando cada 10 minutos. Si no avanza, revisala en el panel de Facturante." },
  NOTA_STAFF: { quePaso: "Alguien del staff le dejó una nota a la administración.",
    queHacer: "Si ya lo tenés en cuenta, marcala como revisada. Cuando esté hecho, marcala como resuelta: quien la escribió ve ese estado en sus notas." },
};

/**
 * Qué pasó y qué hacer con una incidencia. `detalle` es el error crudo de la fuente (o el motivo del
 * pago); `tipoTrabajo`, el tipo del trabajo de la cola (elige el proveedor cuyos errores se miran).
 */
export function explicarIncidencia(i: { tipo: TipoIncidencia; detalle: string | null; tipoTrabajo?: string | null }): Explicacion {
  const e = explicar(i);
  return { ...e, corregirEmail: e.queHacer === CORREGIR_EMAIL };
}

function explicar(i: { tipo: TipoIncidencia; detalle: string | null; tipoTrabajo?: string | null }): Omit<Explicacion, "corregirEmail"> {
  const base = BASE[i.tipo];
  const detalle = (i.detalle ?? "").trim();
  const generico = { caso: "generico", ...base };
  if (!detalle) return generico;
  const regla = (reglas: readonly Regla[]) => {
    const r = reglas.find(x => x.patron.test(detalle));
    return r ? { caso: r.caso, quePaso: r.quePaso, queHacer: r.queHacer } : null;
  };

  switch (i.tipo) {
    case "EMAIL_REBOTADO": return regla(REBOTES) ?? generico;
    case "EMAIL_FALLIDO": return regla([...ENVIO_EMAIL, ...REBOTES, SIN_RESPUESTA]) ?? generico;
    case "TRABAJO_FALLIDO": {
      const tipo = i.tipoTrabajo ?? "";
      const propias = tipo.startsWith("email.") ? ENVIO_EMAIL
        : tipo.startsWith("pagos.") || tipo.startsWith("mercadopago.") ? MERCADO_PAGO
        : tipo.startsWith("facturacion.") ? FACTURACION : [];
      // Un email que no salió: para la sede lo importante es que el aviso no llegó.
      return regla([...propias, SIN_RESPUESTA])
        ?? (tipo.startsWith("email.") ? { caso: "generico", quePaso: BASE.EMAIL_FALLIDO.quePaso, queHacer: base.queHacer } : generico);
    }
    case "COMPROBANTE_ERROR": case "COMPROBANTE_RECHAZADO": return regla([...FACTURACION, SIN_RESPUESTA]) ?? generico;
    case "PAGO_A_DEVOLVER": {
      const r = MOTIVOS_PAGO.find(x => x.patron.test(detalle));
      return r ? { caso: r.caso, quePaso: `${r.quePaso} Hay que devolverlo.`, queHacer: base.queHacer } : generico;
    }
    default: return generico;
  }
}

// ─── Etiquetas legibles de tipos y estados ───────────────────────────────────────────────────────────

const EMAILS: Record<string, string> = {
  "email.reserva_confirmada": "Confirmación de turno", "email.reserva_cancelada": "Cancelación de turno",
  "email.reserva_reprogramada": "Reprogramación de turno", "email.recuperacion": "Recuperación de contraseña",
  "email.invitacion": "Invitación al sistema", "email.comprobante": "Envío de factura", "email.recibo": "Envío de recibo",
  "email.gift_card": "Envío de gift card", "email.codigo_cliente": "Código para entrar al portal",
};
/** «email.reserva_confirmada» → «Confirmación de turno». Un tipo nuevo, «Email». */
export const etiquetaEmail = (tipo: string) => EMAILS[tipo] ?? "Email";

const TRABAJOS: Record<string, string> = {
  "pagos.mercadopago": "Consulta de un pago de Mercado Pago", "mercadopago.renovacion": "Renovación de la conexión con Mercado Pago",
  "mantenimiento.limpieza": "Limpieza automática de datos", "facturacion.emitir": "Emisión de factura",
};
/** Tipo de trabajo de la cola en palabras: «email.recibo» → «Email: envío de recibo». Uno nuevo, «Tarea automática». */
export function etiquetaTrabajo(tipo: string): string {
  if (tipo.startsWith("email.")) return EMAILS[tipo] ? `Email: ${EMAILS[tipo].toLowerCase()}` : "Email";
  return TRABAJOS[tipo] ?? "Tarea automática";
}

/** Estado crudo en palabras («A_DEVOLVER» → «A devolver»). */
export const legible = (estado: string) => { const t = estado.toLowerCase().replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };

const ESTADOS_FUENTE: Record<FuenteIncidencia, Record<string, string>> = {
  TRABAJO: { PENDIENTE: "En espera", EN_PROCESO: "En proceso", COMPLETADO: "Completado", FALLIDO: "Falló", CANCELADO: "Cancelado" },
  PAGO: { EN_PROCESO: "En proceso", APROBADO: "Aprobado", RECHAZADO: "Rechazado", A_DEVOLVER: "A devolver", REEMBOLSADO: "Devuelto" },
  EMAIL: { PENDIENTE: "En espera", ENVIADO: "Enviado", SIMULADO: "Simulado (sin envío real)", ENTREGADO: "Entregado", DEMORADO: "Demorado", REBOTADO: "Rebotado", QUEJA: "Marcado como spam", FALLIDO: "No se pudo mandar", OMITIDO: "No se mandó (a propósito)" },
  COMPROBANTE: { PENDIENTE: "En espera", EMITIENDO: "Emitiéndose", EN_PROCESO: "Esperando a ARCA", AUTORIZADO: "Autorizado", ERROR: "No emitido", RECHAZADO: "Rechazado por ARCA", INCIERTO: "Sin confirmar", DESCARTADO: "Descartado" },
  NOTA: { ENVIADA: "Enviada" },
};
export const etiquetaEstadoFuente = (fuente: FuenteIncidencia, estado: string) => ESTADOS_FUENTE[fuente][estado] ?? legible(estado);

const ESTADOS_TURNO: Record<string, string> = {
  PENDIENTE_PAGO: "Esperando la seña", PAGO_EN_REVISION: "Seña en revisión", CONFIRMADA: "Confirmado", ATENDIDA: "Atendido",
  AUSENTE: "La clienta no vino", CANCELADA: "Cancelado", EXPIRADA: "Vencido sin pagar",
};
export const etiquetaEstadoTurno = (estado: string) => ESTADOS_TURNO[estado] ?? legible(estado);

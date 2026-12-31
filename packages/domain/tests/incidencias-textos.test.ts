import { test } from "node:test";
import assert from "node:assert/strict";
import type { TipoIncidencia } from "../src/incidencias.ts";
import { etiquetaEmail, etiquetaEstadoFuente, etiquetaEstadoTurno, etiquetaTrabajo, explicarIncidencia, legible } from "../src/incidencias-textos.ts";

const caso = (tipo: TipoIncidencia, detalle: string | null, tipoTrabajo?: string) => explicarIncidencia({ tipo, detalle, tipoTrabajo }).caso;
/** Ningún texto para la sede tiene inglés ni códigos del proveedor. */
const castellano = (t: string) => !/\b(the|email address|bounce|error|failed|validation|status|null|undefined)\b/i.test(t) && !/[A-Z]{3,}_[A-Z]/.test(t);

test("email rebotado: el caso real de producción (rebote duro sin motivo) y los rebotes conocidos", () => {
  // Texto tal cual lo guardó el webhook de Resend en producción (captura de Lucas, 2026-12-17).
  const real = "The recipient's email provider sent a hard bounce message, but didn't specify the reason for the hard bounce. We recommend removing the recipient's email address from your mailing list.";
  const e = explicarIncidencia({ tipo: "EMAIL_REBOTADO", detalle: real });
  assert.equal(e.caso, "rebote_duro");
  assert.equal(e.corregirEmail, true, "el botón principal es «Corregir email»");
  assert.match(e.quePaso, /no existe o está mal escrita/);
  assert.match(e.queHacer, /corregilo en su ficha/);

  assert.equal(caso("EMAIL_REBOTADO", "Mailbox does not exist"), "buzon_inexistente");
  assert.equal(caso("EMAIL_REBOTADO", "550 5.1.1 The email account that you tried to reach does not exist."), "buzon_inexistente");
  assert.equal(caso("EMAIL_REBOTADO", "smtp; 550 5.1.1 <x@y.com>: Recipient address rejected: User unknown"), "buzon_inexistente");
  assert.equal(caso("EMAIL_REBOTADO", "Domain gmial.com does not exist (no MX record)"), "dominio_inexistente");
  assert.equal(caso("EMAIL_REBOTADO", "552 5.2.2 The email account that you tried to reach is over quota"), "buzon_lleno");
  assert.equal(caso("EMAIL_REBOTADO", "Mailbox full"), "buzon_lleno");
  assert.equal(caso("EMAIL_REBOTADO", "The recipient's email address is on the suppression list because it has a recent history of producing hard bounces."), "rebote_suprimido");
  assert.equal(caso("EMAIL_REBOTADO", "554 5.7.1 Message rejected due to spam content"), "rebote_bloqueado");
  assert.equal(caso("EMAIL_REBOTADO", "The recipient's email provider sent a soft bounce (transient) message."), "rebote_temporal");
  // Lleno o bloqueado: el email está bien, no se ofrece corregirlo.
  assert.equal(explicarIncidencia({ tipo: "EMAIL_REBOTADO", detalle: "Mailbox full" }).corregirEmail, false);
  assert.equal(explicarIncidencia({ tipo: "EMAIL_REBOTADO", detalle: "blocked as spam" }).corregirEmail, false);
});

test("email no enviado o trabajo de email fallido: errores de la API de Resend y de configuración", () => {
  assert.equal(caso("EMAIL_FALLIDO", "Resend respondió 422 validation_error: Invalid `to` field. The email address needs to follow the `email@example.com` format."), "email_invalido");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorPermanente: Resend respondió 422 validation_error: Invalid `to` field.", "email.reserva_confirmada"), "email_invalido");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorPermanente: Resend respondió 403 validation_error: The sicurella57.ar domain is not verified. Please, add and verify your domain.", "email.recibo"), "remitente_sin_verificar");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorPermanente: Resend respondió 403 validation_error: You can only send testing emails to your own email address", "email.recibo"), "remitente_sin_verificar");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorPermanente: Resend respondió 401 missing_api_key: Missing API key in the authorization header", "email.invitacion"), "email_configuracion");
  assert.equal(caso("TRABAJO_FALLIDO", "Error: RESEND_FROM es obligatoria junto con RESEND_API_KEY", "email.invitacion"), "email_configuracion");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorResendTransitorio: Resend respondió 429 rate_limit_exceeded: Too many requests", "email.recibo"), "limite_envios");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorResendTransitorio: Resend no respondió: TimeoutError", "email.recibo"), "sin_respuesta");
  // El webhook «email.failed» también puede traer un rebote.
  assert.equal(caso("EMAIL_FALLIDO", "Mailbox does not exist"), "buzon_inexistente");
  // Un trabajo de email con un error desconocido se presenta como «el email no salió».
  const raro = explicarIncidencia({ tipo: "TRABAJO_FALLIDO", detalle: "TypeError: Cannot read properties of undefined (reading 'x')", tipoTrabajo: "email.recibo" });
  assert.equal(raro.caso, "generico");
  assert.match(raro.quePaso, /email/);
});

test("Mercado Pago, Facturante y ARCA", () => {
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorPermanente: Mercado Pago respondió 401: invalid access token", "pagos.mercadopago"), "mp_credenciales");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorPermanente: invalid_grant", "mercadopago.renovacion"), "mp_credenciales");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorPermanente: Mercado Pago respondió 404: Payment not found", "pagos.mercadopago"), "mp_pago_inexistente");
  assert.equal(caso("TRABAJO_FALLIDO", "ErrorTransitorio: Mercado Pago no respondió: AbortError", "pagos.mercadopago"), "sin_respuesta");
  assert.equal(caso("COMPROBANTE_ERROR", "No se pudo autenticar en Facturante. Facturante respondió 401: Usuario o contraseña incorrectos"), "facturante_credenciales");
  assert.equal(caso("COMPROBANTE_RECHAZADO", "10015: El campo DocNro es inválido"), "arca_receptor");
  assert.equal(caso("COMPROBANTE_RECHAZADO", "El punto de venta no se encuentra habilitado"), "arca_punto_venta");
  assert.equal(caso("COMPROBANTE_RECHAZADO", "10016: El campo CbteFch no puede ser anterior"), "arca_fecha");
  assert.equal(caso("COMPROBANTE_RECHAZADO", "10048: El campo ImpTotal debe ser igual a la suma"), "arca_importe");
  assert.equal(caso("COMPROBANTE_RECHAZADO", "Algo que nunca vimos"), "generico");
});

test("pagos a devolver: los motivos que deja el sistema", () => {
  assert.equal(caso("PAGO_A_DEVOLVER", "la reserva ya tenía un pago aprobado"), "pago_duplicado");
  assert.equal(caso("PAGO_A_DEVOLVER", "la reserva estaba cancelada"), "pago_reserva_cancelada");
  assert.equal(caso("PAGO_A_DEVOLVER", "el pago llegó con la retención vencida y el horario ya no está disponible"), "pago_tardio");
  assert.equal(caso("PAGO_A_DEVOLVER", "la compra ya estaba pagada"), "pago_compra_ya_pagada");
  assert.equal(caso("PAGO_A_DEVOLVER", "monto distinto"), "pago_monto_distinto");
  assert.match(explicarIncidencia({ tipo: "PAGO_A_DEVOLVER", detalle: "la reserva estaba cancelada" }).quePaso, /Hay que devolverlo/);
});

test("lo desconocido: texto genérico del tipo, en castellano, sin el crudo", () => {
  const tipos: TipoIncidencia[] = ["TRABAJO_FALLIDO", "TRABAJO_ATRASADO", "TRABAJO_TRABADO", "PAGO_A_DEVOLVER", "PAGO_SIN_IMPUTAR", "PAGO_AMBIGUO", "PAGO_REEMBOLSADO_CON_TURNO",
    "PAGO_GIFT_CARD_DEVUELTA", "PAGO_DEVUELTO_SALDO_USADO", "EMAIL_FALLIDO", "EMAIL_REBOTADO", "EMAIL_QUEJA", "COMPROBANTE_ERROR", "COMPROBANTE_RECHAZADO", "COMPROBANTE_INCIERTO", "COMPROBANTE_DEMORADO"];
  const crudo = "Unexpected status 418 FOO_BAR: teapot";
  for (const tipo of tipos) {
    for (const detalle of [null, "", crudo]) {
      const e = explicarIncidencia({ tipo, detalle, tipoTrabajo: "otro.desconocido" });
      assert.equal(e.caso, "generico", `${tipo} ${detalle}`);
      assert.ok(e.quePaso.length > 10 && e.queHacer.length > 10, tipo);
      assert.ok(!e.quePaso.includes("teapot") && !e.queHacer.includes("teapot"), "el crudo nunca va al texto");
      assert.ok(castellano(e.quePaso) && castellano(e.queHacer), `${tipo}: ${e.quePaso} / ${e.queHacer}`);
    }
  }
});

test("etiquetas legibles de emails, tareas y estados", () => {
  assert.equal(etiquetaEmail("email.reserva_confirmada"), "Confirmación de turno");
  assert.equal(etiquetaEmail("email.nuevo_tipo"), "Email");
  assert.equal(etiquetaTrabajo("email.recibo"), "Email: envío de recibo");
  assert.equal(etiquetaTrabajo("pagos.mercadopago"), "Consulta de un pago de Mercado Pago");
  assert.equal(etiquetaTrabajo("otro.desconocido"), "Tarea automática");
  assert.equal(etiquetaEstadoFuente("EMAIL", "REBOTADO"), "Rebotado");
  assert.equal(etiquetaEstadoFuente("EMAIL", "QUEJA"), "Marcado como spam");
  assert.equal(etiquetaEstadoFuente("PAGO", "A_DEVOLVER"), "A devolver");
  assert.equal(etiquetaEstadoFuente("COMPROBANTE", "INCIERTO"), "Sin confirmar");
  assert.equal(etiquetaEstadoFuente("TRABAJO", "UN_ESTADO_NUEVO"), "Un estado nuevo");
  assert.equal(etiquetaEstadoTurno("EXPIRADA"), "Vencido sin pagar");
  assert.equal(legible("PAGO_EN_REVISION"), "Pago en revision");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { ErrorResend, ErrorResendTransitorio, enmascararEmail, remitenteValido, transporteFalso, transporteResend } from "../src/resend.ts";

type Llamada = { url: string; init: RequestInit };
function falso(status: number, cuerpo: unknown, llamadas: Llamada[] = []) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    llamadas.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}
const KEY = "re_clave_secreta_123456";
const DE = "Sicurella <turnos@example.com>";
const mensaje = { para: "lucia@example.com", asunto: "Tu turno está confirmado", html: "<p>Hola</p>", texto: "Hola", claveIdempotencia: "email.reserva_confirmada:abc", etiquetas: { tipo: "reserva_confirmada", mal: "con espacio" } };

test("envía con idempotencia, texto y etiquetas válidas", async () => {
  const llamadas: Llamada[] = [];
  const t = transporteResend({ apiKey: KEY, de: DE, fetch: falso(200, { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" }, llamadas) });
  assert.equal(t.nombre, "resend");
  assert.deepEqual(await t.enviar(mensaje), { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
  const { url, init } = llamadas[0]!;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.method, "POST");
  const h = init.headers as Record<string, string>;
  assert.equal(h.Authorization, `Bearer ${KEY}`);
  assert.equal(h["Idempotency-Key"], "email.reserva_confirmada:abc");
  const cuerpo = JSON.parse(String(init.body));
  assert.deepEqual(cuerpo, { from: DE, to: ["lucia@example.com"], subject: "Tu turno está confirmado", html: "<p>Hola</p>", text: "Hola", tags: [{ name: "tipo", value: "reserva_confirmada" }] });
});

test("adjuntos en base64 con su Content-Type, y el remitente sin el nombre", async () => {
  const llamadas: Llamada[] = [];
  const t = transporteResend({ apiKey: KEY, de: DE, fetch: falso(200, { id: "x2" }, llamadas) });
  assert.equal(t.remitente, "turnos@example.com");
  assert.equal(transporteResend({ apiKey: KEY, de: "turnos@example.com" }).remitente, "turnos@example.com");
  const ics = "BEGIN:VCALENDAR\r\nSUMMARY:Uñas\r\nEND:VCALENDAR\r\n";
  await t.enviar({ ...mensaje, adjuntos: [{ nombre: "turno.ics", contenido: ics, tipo: "text/calendar; charset=utf-8; method=REQUEST" }] });
  const cuerpo = JSON.parse(String(llamadas[0]!.init.body));
  assert.deepEqual(cuerpo.attachments, [{ filename: "turno.ics", content: Buffer.from(ics, "utf8").toString("base64"), content_type: "text/calendar; charset=utf-8; method=REQUEST" }]);
  // Sin adjuntos, el cuerpo no lleva la clave.
  await t.enviar(mensaje);
  assert.ok(!("attachments" in JSON.parse(String(llamadas[1]!.init.body))));
});

test("reply_to solo si se configura y con formato válido", async () => {
  const llamadas: Llamada[] = [];
  const t = transporteResend({ apiKey: KEY, de: "Sicurella <turnos@mail.clic.example>", responderA: "Sicurella <hola@sicurella.example>", fetch: falso(200, { id: "x1" }, llamadas) });
  await t.enviar(mensaje);
  const cuerpo = JSON.parse(String(llamadas[0]!.init.body));
  assert.equal(cuerpo.reply_to, "Sicurella <hola@sicurella.example>");
  assert.equal(cuerpo.from, "Sicurella <turnos@mail.clic.example>");
  assert.throws(() => transporteResend({ apiKey: KEY, de: DE, responderA: "hola@sicurella.example\r\nBcc: otro@example.com" }));
  assert.throws(() => transporteResend({ apiKey: KEY, de: DE, responderA: "" }));
});

test("errores: transitorios se reintentan, permanentes van a revisión, sin la API key", async () => {
  const enviar = (status: number, cuerpo: unknown) => transporteResend({ apiKey: KEY, de: DE, fetch: falso(status, cuerpo) }).enviar(mensaje);
  for (const [status, cuerpo] of [[500, { name: "internal_server_error" }], [503, null], [429, { name: "rate_limit_exceeded", message: "Too many requests" }], [409, { name: "concurrent_idempotent_requests" }]] as const) {
    await assert.rejects(enviar(status, cuerpo), ErrorResendTransitorio, String(status));
  }
  for (const [status, nombre] of [[422, "validation_error"], [403, "validation_error"], [401, "missing_api_key"], [409, "invalid_idempotent_request"], [400, "invalid_idempotency_key"]] as const) {
    await assert.rejects(enviar(status, { name: nombre, message: `fallo con ${KEY}` }), (e: unknown) => e instanceof ErrorResend && e.status === status && e.message.includes(nombre) && !e.message.includes(KEY));
  }
  // Red caída o tiempo agotado.
  await assert.rejects(transporteResend({ apiKey: KEY, de: DE, fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch }).enviar(mensaje), ErrorResendTransitorio);
  // 200 sin id: no se sabe si salió; se reintenta con la misma clave (Resend no duplica).
  await assert.rejects(enviar(200, {}), ErrorResendTransitorio);
});

test("configuración inválida falla al arrancar", () => {
  assert.throws(() => transporteResend({ apiKey: "", de: DE }));
  assert.throws(() => transporteResend({ apiKey: KEY, de: "sin arroba" }));
  assert.ok(remitenteValido("turnos@sicurella.com.ar"));
  assert.ok(remitenteValido("Sicurella <turnos@sicurella.com.ar>"));
  assert.ok(!remitenteValido("Sicurella\r\n<turnos@sicurella.com.ar>"));
});

test("transporte falso: registra sin red y respeta la idempotencia", async () => {
  const vistos: string[] = [];
  const t = transporteFalso({ registrar: m => vistos.push(m.asunto) });
  const a = await t.enviar(mensaje);
  const b = await t.enviar(mensaje);
  assert.equal(a.id, b.id);
  assert.match(a.id, /^simulado-[0-9a-f]{24}$/);
  assert.equal(t.enviados.length, 1);
  assert.deepEqual(vistos, ["Tu turno está confirmado"]);
  assert.notEqual((await t.enviar({ ...mensaje, claveIdempotencia: "otra" })).id, a.id);
});

test("email enmascarado para logs", () => {
  assert.equal(enmascararEmail("lucia@example.com"), "l***@example.com");
  assert.equal(enmascararEmail("roto"), "***");
});

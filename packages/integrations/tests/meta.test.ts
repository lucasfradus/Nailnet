import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ErrorMeta, ErrorMetaTransitorio, conversionesMeta, telefonoInternacional } from "../src/meta.ts";

type Llamada = { url: string; init: RequestInit };
const falso = (status: number, cuerpo: unknown, llamadas: Llamada[] = []) => (async (url: string | URL | Request, init?: RequestInit) => {
  llamadas.push({ url: String(url), init: init ?? {} });
  return new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const TOKEN = "EAAtoken_secreto";
const evento = {
  nombre: "Schedule", eventoId: "reserva-1", fecha: new Date("2026-12-29T12:00:00.900Z"), lugar: "web" as const, email: " Lucia@Example.com ", telefono: "11 5555-1234",
  fbp: "fb.1.1.2", fbc: null, userAgent: "Mozilla/5.0", paginaUrl: "https://turnos.example/verdi", valor: 36250, categoria: "Reserva", sede: "Verdi", ordenId: "1",
};

test("teléfono: formatos argentinos comunes llegan al mismo número; lo que no se puede saber queda afuera", () => {
  for (const t of ["1155551234", "+5491155551234", "5491155551234", "+541155551234", "01155551234", "011 15-5555-1234", "111555551234", "+54 9 11 5555-1234"]) assert.equal(telefonoInternacional(t), "5491155551234", t);
  for (const t of ["2214567890", "0221 15 456-7890", "+5492214567890"]) assert.equal(telefonoInternacional(t), "5492214567890", t);
  assert.equal(telefonoInternacional("02323 15 45-6789"), "5492323456789");
  assert.equal(telefonoInternacional("+59899123456"), "59899123456");
  for (const t of ["55551234", "1555551234", "", "999"]) assert.equal(telefonoInternacional(t), null, t);
});

test("evento web: email y teléfono solo como hash, token en la cabecera", async () => {
  const llamadas: Llamada[] = [];
  await conversionesMeta({ pixelId: "4378753459074076", token: TOKEN, codigoPrueba: "TEST1", fetch: falso(200, { events_received: 1 }, llamadas) })(evento);
  const { url, init } = llamadas[0]!;
  assert.equal(url, "https://graph.facebook.com/v27.0/4378753459074076/events");
  assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(String(init.body)), { test_event_code: "TEST1", data: [{
    event_name: "Schedule", event_time: 1798545600, event_id: "reserva-1", action_source: "website", event_source_url: "https://turnos.example/verdi",
    user_data: { em: [sha("lucia@example.com")], ph: [sha("5491155551234")], fbp: "fb.1.1.2", client_user_agent: "Mozilla/5.0" },
    custom_data: { content_category: "Reserva", sede: "Verdi", order_id: "1", value: 36250, currency: "ARS" },
  }] });
  assert.doesNotMatch(String(init.body), /lucia|55551234/i);
});

test("evento del local: sin página ni navegador, y sin valor si no hay importe", async () => {
  const llamadas: Llamada[] = [];
  await conversionesMeta({ pixelId: "12345", token: TOKEN, fetch: falso(200, { events_received: 1 }, llamadas) })({ ...evento, nombre: "TurnoAtendido", lugar: "local", valor: null });
  const cuerpo = JSON.parse(String(llamadas[0]!.init.body));
  assert.equal(cuerpo.data[0].action_source, "physical_store");
  assert.ok(!("event_source_url" in cuerpo.data[0]) && !("client_user_agent" in cuerpo.data[0].user_data) && !("value" in cuerpo.data[0].custom_data) && !("test_event_code" in cuerpo));
});

test("errores: token vencido y límites se reintentan, un evento inválido no, y nunca se muestra el token", async () => {
  const enviar = (status: number, cuerpo: unknown) => conversionesMeta({ pixelId: "12345", token: TOKEN, fetch: falso(status, cuerpo) })(evento);
  for (const [status, cuerpo] of [[500, null], [429, null], [400, { error: { code: 190, message: "expired" } }], [403, { error: { code: 200 } }], [400, { error: { code: 100, is_transient: true } }], [200, {}]] as const) await assert.rejects(enviar(status, cuerpo), ErrorMetaTransitorio, String(status));
  await assert.rejects(enviar(400, { error: { code: 100, message: `Invalid parameter ${TOKEN}` } }), (e: unknown) => e instanceof ErrorMeta && !e.message.includes(TOKEN));
  await assert.rejects(conversionesMeta({ pixelId: "12345", token: TOKEN, fetch: (async () => { throw new TypeError("x"); }) as typeof fetch })(evento), ErrorMetaTransitorio);
  await assert.rejects(conversionesMeta({ pixelId: "12345", token: TOKEN, fetch: falso(200, {}) })({ ...evento, email: null, telefono: "123", fbp: null }), ErrorMeta);
  assert.throws(() => conversionesMeta({ pixelId: "abc", token: TOKEN }));
});

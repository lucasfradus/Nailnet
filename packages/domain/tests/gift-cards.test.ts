import assert from "node:assert/strict";
import { test } from "node:test";
import { emailGiftCard } from "../src/emails.ts";
import { estadoGiftCard, generarCodigoGiftCard, normalizarCodigoGiftCard, validarGiftCard, vencimientoGiftCard } from "../src/gift-cards.ts";

test("gift card: código al portador, sin caracteres confundibles", () => {
  const codigos = new Set(Array.from({ length: 200 }, generarCodigoGiftCard));
  assert.ok([...codigos].every(c => /^SIC-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(c)), "sin I, L, O, 0 ni 1");
  assert.ok(codigos.size > 195, "al azar");
  assert.equal(normalizarCodigoGiftCard(" sic-k7mq 4xtb "), "SIC-K7MQ-4XTB");
  assert.equal(normalizarCodigoGiftCard("k7mq4xtb"), "SIC-K7MQ-4XTB");
  assert.equal(normalizarCodigoGiftCard("K7MQ-4XT0"), null, "el 0 no existe en el alfabeto");
  assert.equal(normalizarCodigoGiftCard("K7MQ"), null);
});

test("gift card: vence a los 6 meses; estado", () => {
  assert.equal(vencimientoGiftCard(new Date("2026-12-03T15:00:00Z")).toISOString(), "2027-06-03T15:00:00.000Z");
  assert.equal(vencimientoGiftCard(new Date("2026-08-31T12:00:00Z")).toISOString(), "2027-02-28T12:00:00.000Z", "último día del mes");
  const base = { anuladaEn: null, venceEn: new Date("2027-06-03T00:00:00Z"), items: [{ canjeadoEn: null }, { canjeadoEn: new Date() }] };
  const ahora = new Date("2027-01-01T00:00:00Z");
  assert.equal(estadoGiftCard(base, ahora), "VIGENTE");
  assert.equal(estadoGiftCard(base, new Date("2027-07-01T00:00:00Z")), "VENCIDA");
  assert.equal(estadoGiftCard({ ...base, items: [{ canjeadoEn: new Date() }] }, ahora), "USADA");
  assert.equal(estadoGiftCard({ ...base, anuladaEn: new Date() }, ahora), "ANULADA");
});

test("gift card: datos de la venta", () => {
  assert.deepEqual(validarGiftCard({ servicioIds: ["a"], comprador: "  Marta ", destinatario: "", email: " LUCIA@Example.com ", mensaje: " ¡Feliz! " }),
    { datos: { servicioIds: ["a"], comprador: "Marta", destinatario: null, email: "lucia@example.com", mensaje: "¡Feliz!" } });
  assert.ok("error" in validarGiftCard({ servicioIds: [], comprador: "Marta" }));
  assert.ok("error" in validarGiftCard({ servicioIds: ["a"], comprador: " " }));
  assert.ok("error" in validarGiftCard({ servicioIds: ["a"], comprador: "Marta", email: "no-es-email" }));
  assert.ok("error" in validarGiftCard({ servicioIds: Array(7).fill("a"), comprador: "Marta" }));
});

test("gift card: email con el código, escapado", () => {
  const m = emailGiftCard({ marca: "Sicurella", sede: "Centro", direccion: "Av. Cabildo 1234", timezone: "America/Argentina/Buenos_Aires", codigo: "SIC-K7MQ-4XTB", de: "Marta <b>", para: "Lucía", mensaje: "¡Feliz cumple!", servicios: ["Semi", "Pies"], vence: new Date("2027-06-03T15:00:00Z") });
  assert.equal(m.asunto, "Marta <b> te regaló una gift card de Sicurella");
  for (const parte of ["SIC-K7MQ-4XTB", "Semi + Pies", "Av. Cabildo 1234", "3 de junio de 2027", "¡Feliz cumple!"]) assert.ok(m.texto.includes(parte), parte);
  assert.ok(m.html.includes("Marta &lt;b&gt;") && !m.html.includes("Marta <b>"));
  assert.throws(() => emailGiftCard({ marca: "S", sede: "C", timezone: "UTC", codigo: "XX", de: "M", para: null, mensaje: null, servicios: ["S"], vence: new Date() }));
});

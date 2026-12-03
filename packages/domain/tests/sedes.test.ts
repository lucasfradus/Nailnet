import assert from "node:assert/strict";
import { test } from "node:test";
import { enlaceWhatsapp, normalizarWhatsapp, problemaSlug, slugDesdeNombre, slugLibre, whatsappLegible } from "../src/sedes.ts";

test("WhatsApp de la sede: formato internacional para wa.me", () => {
  assert.deepEqual(normalizarWhatsapp("+54 9 11 1234-5678"), { numero: "5491112345678" });
  assert.deepEqual(normalizarWhatsapp("5491112345678"), { numero: "5491112345678" });
  // 10 dígitos (área + número, sin 0 ni 15): se completa como celular argentino.
  assert.deepEqual(normalizarWhatsapp("(11) 1234-5678"), { numero: "5491112345678" });
  assert.deepEqual(normalizarWhatsapp("351 555 1234"), { numero: "5493515551234" });
  assert.ok("error" in normalizarWhatsapp("011 15 1234-5678"), "0 de larga distancia");
  assert.ok("error" in normalizarWhatsapp("1234"), "corto");
  assert.ok("error" in normalizarWhatsapp("11-CASA-123"), "letras");
  assert.equal(enlaceWhatsapp("5491112345678"), "https://wa.me/5491112345678");
  assert.equal(whatsappLegible("5491112345678"), "+54 9 11 1234-5678");
  assert.equal(whatsappLegible("5493515551234"), "+5493515551234");
});

test("el slug sale del nombre sin acentos ni símbolos", () => {
  assert.equal(slugDesdeNombre("Lomada"), "lomada");
  assert.equal(slugDesdeNombre("  Núñez · Centro  "), "nunez-centro");
  assert.equal(slugDesdeNombre("Sede #1 (Pilar)"), "sede-1-pilar");
  assert.equal(slugDesdeNombre("¡¡!!"), "");
  assert.ok(slugDesdeNombre("a".repeat(80)).length <= 60);
});

test("valida formato y rutas reservadas", () => {
  assert.equal(problemaSlug("lomada-sur"), null);
  assert.match(problemaSlug("")!, /vacía/);
  assert.match(problemaSlug("Lomada")!, /minúsculas/);
  assert.match(problemaSlug("lomada--sur")!, /minúsculas/);
  assert.match(problemaSlug("-lomada")!, /minúsculas/);
  assert.match(problemaSlug("mis-turnos")!, /reservada/);
});

test("busca el primer slug libre", () => {
  assert.equal(slugLibre("Lomada", new Set()), "lomada");
  assert.equal(slugLibre("Lomada", new Set(["lomada", "lomada-2"])), "lomada-3");
  assert.equal(slugLibre("Assets", new Set()), "assets-2");
  assert.equal(slugLibre("???", new Set()), "sede");
  const largo = slugLibre("b".repeat(70), new Set(["b".repeat(60)]));
  assert.equal(largo, `${"b".repeat(58)}-2`);
});

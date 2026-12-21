import assert from "node:assert/strict";
import { test } from "node:test";
import { enlaceMaps, enlaceWhatsapp, normalizarMapsUrl, normalizarWhatsapp, problemaSlug, slugDesdeNombre, slugLibre, whatsappDeTelefono, whatsappLegible } from "../src/sedes.ts";

test("enlace de Google Maps de la sede: solo de Google Maps y en https", () => {
  assert.deepEqual(normalizarMapsUrl(" https://maps.app.goo.gl/AbC123 "), { url: "https://maps.app.goo.gl/AbC123" });
  assert.deepEqual(normalizarMapsUrl("maps.app.goo.gl/AbC123"), { url: "https://maps.app.goo.gl/AbC123" });
  assert.deepEqual(normalizarMapsUrl("http://www.google.com/maps/place/Sicurella/@-34.4,-58.9,17z"), { url: "https://www.google.com/maps/place/Sicurella/@-34.4,-58.9,17z" });
  assert.ok("url" in normalizarMapsUrl("https://www.google.com.ar/maps?cid=123"));
  assert.ok("url" in normalizarMapsUrl("https://maps.google.com/?cid=123"));
  assert.ok("url" in normalizarMapsUrl("https://goo.gl/maps/AbC123"));
  assert.ok("url" in normalizarMapsUrl("https://g.page/sicurella"));
  assert.ok("error" in normalizarMapsUrl("https://www.google.com/search?q=sicurella"), "Google, pero no Maps");
  assert.ok("error" in normalizarMapsUrl("https://goo.gl/otra-cosa"), "acortador de Google fuera de Maps");
  assert.ok("error" in normalizarMapsUrl("https://maps.app.goo.gl.example.com/x"), "otro dominio");
  assert.ok("error" in normalizarMapsUrl("https://evil.com/maps.app.goo.gl"), "otro dominio");
  assert.ok("error" in normalizarMapsUrl("https://user@maps.app.goo.gl/x"), "con usuario");
  assert.ok("error" in normalizarMapsUrl("javascript:alert(1)"));
  assert.ok("error" in normalizarMapsUrl(`https://maps.app.goo.gl/${"x".repeat(600)}`), "largo");
});

test("adónde lleva la dirección: la ficha o una búsqueda", () => {
  assert.equal(enlaceMaps({ mapsUrl: "https://maps.app.goo.gl/AbC123", direccion: "Av. Cabildo 1234" }), "https://maps.app.goo.gl/AbC123");
  assert.equal(enlaceMaps({ direccion: "Av. Cabildo 1234", lugar: "Sicurella Centro" }), "https://www.google.com/maps/search/?api=1&query=Sicurella%20Centro%2C%20Av.%20Cabildo%201234");
  assert.equal(enlaceMaps({ direccion: "Av. Cabildo 1234" }), "https://www.google.com/maps/search/?api=1&query=Av.%20Cabildo%201234");
  assert.equal(enlaceMaps({ direccion: null, mapsUrl: null }), null);
});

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
  assert.equal(enlaceWhatsapp("5491112345678", "Hola Ana! Tu turno"), "https://wa.me/5491112345678?text=Hola%20Ana!%20Tu%20turno");
});

test("WhatsApp de una clienta: entiende el teléfono como se carga en Argentina", () => {
  assert.equal(whatsappDeTelefono("1144445555"), "5491144445555");
  assert.equal(whatsappDeTelefono("(11) 4444-5555"), "5491144445555");
  assert.equal(whatsappDeTelefono("+54 9 11 4444-5555"), "5491144445555");
  assert.equal(whatsappDeTelefono("54 11 4444 5555"), "5491144445555", "sin el 9 del celular");
  assert.equal(whatsappDeTelefono("011 15 4444-5555"), "5491144445555", "0 y 15");
  assert.equal(whatsappDeTelefono("11 15 4444 5555"), "5491144445555", "solo el 15");
  assert.equal(whatsappDeTelefono("0351 15 555-1234"), "5493515551234", "característica de 3");
  assert.equal(whatsappDeTelefono("02966 15 55-1234"), "5492966551234", "característica de 4");
  assert.equal(whatsappDeTelefono("0054 9 351 555 1234"), "5493515551234");
  assert.equal(whatsappDeTelefono("4444-5555"), null, "sin característica no se sabe de dónde es");
  assert.equal(whatsappDeTelefono("123"), null);
  assert.equal(whatsappDeTelefono(""), null);
  assert.equal(whatsappDeTelefono(null), null);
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

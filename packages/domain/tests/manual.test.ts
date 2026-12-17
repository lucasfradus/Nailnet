import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buscarEnManual, leerSeccion, parsearManual } from "../src/manual.ts";

// Conector MCP, etapa 2 (doc 38): el parser encuentra los capítulos 1 a 16 y la Parte 4, y las preguntas
// reales de recepción y administración traen la sección correcta.
const manual = parsearManual(readFileSync(new URL("../../../docs/manual/manual-usuario.md", import.meta.url), "utf8"));

test("parser: capítulos 1 a 16, pantallas de la Parte 4 y sin imágenes", () => {
  const numeros = manual.capitulos.filter(c => c.numero !== null).map(c => c.numero);
  assert.deepEqual(numeros, Array.from({ length: 16 }, (_, i) => i + 1));
  const pantallas = manual.capitulos.filter(c => c.parte.startsWith("Parte 4") && c.slug.startsWith("pantalla-"));
  for (const p of ["Inicio", "Recepción", "Agenda", "Caja", "Mi cuenta"]) assert.ok(pantallas.some(x => x.titulo === p), `falta la pantalla ${p}`);
  assert.ok(manual.capitulos.some(c => c.slug === "glosario"));
  assert.ok(manual.version);
  for (const c of manual.capitulos) assert.ok(!/!\[[^\]]*\]\(/.test(c.texto), `quedó una imagen en ${c.titulo}`);
  const slugs = manual.capitulos.flatMap(c => [c.slug, ...c.secciones.map(s => s.slug)]);
  assert.equal(new Set(slugs).size, slugs.length - manual.capitulos.filter(c => c.secciones[0]?.slug === c.slug).length);
});

test("leer una sección por número, slug o título", () => {
  assert.equal(leerSeccion(manual, "6")?.titulo, "6. Llega una clienta");
  assert.equal(leerSeccion(manual, "capítulo 13")?.titulo, "13. Catálogo y precios");
  assert.match(leerSeccion(manual, "3-abrir-el-dia/abrir-la-caja")?.titulo ?? "", /Abrir la caja/);
  assert.match(leerSeccion(manual, "nailnet://manual/pantalla-mi-cuenta")?.texto ?? "", /Conexiones con asistentes/);
  assert.match(leerSeccion(manual, "Gift cards")?.titulo ?? "", /8\. Cobrar › Gift cards/);
  assert.equal(leerSeccion(manual, "una sección que no existe"), null);
});

const PREGUNTAS: [string, number, RegExp][] = [
  ["¿Cómo abro la caja a la mañana?", 3, /^Abrir la caja/],
  ["Llega una clienta sin turno y no hay nadie libre, ¿qué hago?", 6, /lista de espera/],
  ["¿Cómo sé si un turno vino por la web?", 5, /^Cómo reconocerlos/],
  ["La clienta no vino, ¿cómo lo marco?", 7, /^La clienta no vino/],
  ["Marqué ausente a la clienta equivocada", 7, /^Si la marcaste mal/],
  ["¿Cómo cobro con dos medios de pago?", 8, /^Cómo paga/],
  ["¿Cómo vendo una gift card?", 8, /^Gift cards/],
  ["Me falta plata al cerrar la caja", 9, /^Cerrar la caja/],
  ["¿Qué es una incidencia?", 10, /^Lo que falla por detrás/],
  ["¿Cómo cargo las vacaciones de una profesional?", 12, /^Francos, licencias y vacaciones/],
  ["¿Cómo cambio el precio de un servicio?", 13, /^Cambiar un precio, la duración o la seña/],
  ["¿Por qué el efectivo sale más barato?", 13, /^Medios de pago: descuentos y recargos/],
  ["¿Cómo registro una compra de esmaltes?", 14, /^Registrar una compra/],
  ["¿Cómo le doy acceso a alguien nuevo del equipo?", 15, /^Dar de alta a alguien del equipo/],
  ["¿Dónde veo cuánto vendimos en el mes?", 16, /^Reportes/],
];

test("las 15 preguntas de prueba traen la sección correcta entre las 3 primeras", () => {
  const fallas: string[] = [];
  for (const [pregunta, capitulo, seccion] of PREGUNTAS) {
    const resultados = buscarEnManual(manual, pregunta);
    const ok = resultados.some(r => r.seccion.capitulo.startsWith(`${capitulo}.`) && seccion.test(r.seccion.titulo));
    if (!ok) fallas.push(`${pregunta} → ${resultados.map(r => `${r.seccion.capitulo} › ${r.seccion.titulo}`).join(" | ")}`);
  }
  assert.deepEqual(fallas, []);
});

test("una consulta sin palabras útiles no devuelve nada", () => {
  assert.deepEqual(buscarEnManual(manual, "¿qué?"), []);
});

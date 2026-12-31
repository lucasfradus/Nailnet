import { test } from "node:test";
import assert from "node:assert/strict";
import { capturarEnlaceCancelar, enlaceCancelar, olvidarEnlaceCancelar } from "../src/enlace-cancelar.ts";

// Enlace «Cancelar turno» del email (doc 68).
const BASE = "https://turnos.example";
function pestana() {
  const mapa = new Map<string, string>();
  return { getItem: (k: string) => mapa.get(k) ?? null, setItem: (k: string, v: string) => void mapa.set(k, v), removeItem: (k: string) => void mapa.delete(k) };
}

test("saca el secreto de la dirección y lo conserva al recargar, solo en esa ruta", () => {
  const almacen = pestana();
  assert.equal(capturarEnlaceCancelar(`${BASE}/cancelar#v1.abc.def`, almacen), "/cancelar");
  assert.equal(enlaceCancelar(), "v1.abc.def");
  assert.equal(capturarEnlaceCancelar(`${BASE}/cancelar`, almacen), null, "recarga: ya estaba limpia");
  assert.equal(enlaceCancelar(), "v1.abc.def");
  olvidarEnlaceCancelar(almacen);
  assert.equal(enlaceCancelar(), null);
  capturarEnlaceCancelar(`${BASE}/cancelar`, almacen);
  assert.equal(enlaceCancelar(), null, "olvidado de verdad");
});

test("otra ruta no se toca y sin almacenamiento sirve igual", () => {
  assert.equal(capturarEnlaceCancelar(`${BASE}/verdi#algo`, pestana()), null);
  const roto = { getItem() { throw new Error("bloqueado"); }, setItem() { throw new Error("bloqueado"); }, removeItem() { throw new Error("bloqueado"); } };
  assert.equal(capturarEnlaceCancelar(`${BASE}/cancelar/#v1.x.y`, roto), "/cancelar");
  assert.equal(enlaceCancelar(), "v1.x.y");
  olvidarEnlaceCancelar(roto);
});

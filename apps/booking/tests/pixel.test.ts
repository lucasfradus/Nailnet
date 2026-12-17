import { test } from "node:test";
import assert from "node:assert/strict";
import { compra, datosServicios, idPixel, primeraVez } from "../src/pixel.ts";

// Pixel de Meta (doc 46): lo que se manda y cuándo, sin navegador ni script de Meta.

test("id del pixel: solo dígitos; cualquier otra cosa deja el pixel apagado", () => {
  assert.equal(idPixel("1234567890123456"), "1234567890123456");
  assert.equal(idPixel(" 1234567890 "), "1234567890");
  assert.equal(idPixel(undefined), null);
  assert.equal(idPixel(""), null);
  assert.equal(idPixel("abc123"), null);
  assert.equal(idPixel("123\"></script>"), null);
});

test("servicios: ids, nombres, cantidad y total de lista en ARS", () => {
  const datos = datosServicios([{ id: "s1", nombre: "Manos", precio: "20000" }, { id: "s2", nombre: "Pies", precio: "15000" }]);
  assert.deepEqual(datos, { content_type: "product", content_ids: ["s1", "s2"], content_name: "Manos + Pies", num_items: 2, value: 35000, currency: "ARS" });
  assert.equal(datosServicios([{ id: "s1", nombre: "Manos", precio: "20000" }], "5000").value, 5000);
});

test("compra: el valor es lo pagado y no lleva datos personales", () => {
  const datos = compra(["Manos", "Pies"], "8000", "Seña");
  assert.equal(datos.value, 8000);
  assert.equal(datos.content_category, "Seña");
  assert.deepEqual(Object.keys(datos).sort(), ["content_category", "content_name", "content_type", "currency", "num_items", "value"]);
});

test("primeraVez: mide una sola vez por clave, y sin almacenamiento no se traba", () => {
  const mapa = new Map<string, string>();
  const almacen = { getItem: (k: string) => mapa.get(k) ?? null, setItem: (k: string, v: string) => void mapa.set(k, v) };
  assert.equal(primeraVez("sena.t1", almacen), true);
  assert.equal(primeraVez("sena.t1", almacen), false);
  assert.equal(primeraVez("sena.t2", almacen), true);
  const roto = { getItem: () => { throw new Error("bloqueado"); }, setItem: () => {} };
  assert.equal(primeraVez("x", roto), true);
});

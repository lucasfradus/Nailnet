import { test } from "node:test";
import assert from "node:assert/strict";
import { compra, datosServicios, idPixel, leerCookiesMeta, primeraVez } from "../src/pixel.ts";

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
  const datos = datosServicios([{ id: "s1", nombre: "Manos", precio: "20000", categoria: "Nails" }, { id: "s2", nombre: "Pies", precio: "15000", categoria: "Nails" }], "Centro", "Reserva");
  assert.deepEqual(datos, {
    content_type: "product", content_ids: ["s1", "s2"], content_name: "Manos + Pies",
    contents: [{ id: "s1", quantity: 1, item_price: 20000 }, { id: "s2", quantity: 1, item_price: 15000 }],
    num_items: 2, value: 35000, currency: "ARS", content_category: "Reserva", categoria_servicio: "Nails", sede: "Centro",
  });
});

test("compra: el valor es lo pagado y no lleva datos personales", () => {
  const datos = compra(["Manos", "Pies"], "8000", "Seña", "Centro");
  assert.equal(datos.value, 8000);
  assert.equal(datos.content_category, "Seña");
  assert.deepEqual(Object.keys(datos).sort(), ["content_category", "content_name", "content_type", "currency", "num_items", "sede", "value"]);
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

test("cookies de Meta: solo las del pixel y con su forma", () => {
  assert.deepEqual(leerCookiesMeta("a=1; _fbp=fb.1.1798547834672.123456; _fbc=fb.1.1798547834672.IwAR_x-9"), { fbp: "fb.1.1798547834672.123456", fbc: "fb.1.1798547834672.IwAR_x-9" });
  assert.deepEqual(leerCookiesMeta("x_fbp=fb.1.1.1; _fbc=<script>"), { fbp: null, fbc: null });
});

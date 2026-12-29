import { test } from "node:test";
import assert from "node:assert/strict";
import { agruparPrendas, compararTalles, leerTalles, mismoNombre, proponerJuego, resumenPrendas, validarBaja, validarFechaUniforme, validarMotivoUniforme, validarNota, validarPrenda, validarPrendas, type PrendaCatalogo } from "../src/uniformes.ts";

const talles = (id: string, ...ts: string[]) => ts.map(talle => ({ productoId: `${id}-${talle}`, talle }));
const CATALOGO: PrendaCatalogo[] = [
  { id: "ch", nombre: "Chaqueta", porJuego: 2, talles: talles("ch", "40", "42") },
  { id: "pa", nombre: "Pantalón", porJuego: 2, talles: talles("pa", "42", "44") },
  { id: "co", nombre: "Chomba", porJuego: 0, talles: talles("co", "M") },
];

test("entrega: cada prenda con su talle, sin repetir y en enteros", () => {
  const v = validarPrendas([{ prenda: "pa", talle: "44", cantidad: "2" }, { prenda: "ch", talle: "42", cantidad: "2" }], CATALOGO);
  assert.ok("lineas" in v);
  assert.equal(resumenPrendas(v.lineas), "Chaqueta 42 × 2 · Pantalón 44 × 2");
  assert.deepEqual(v.lineas.map(l => l.productoId), ["ch-42", "pa-44"]);
  // Una fila en 0 no necesita talle.
  assert.deepEqual(validarPrendas([{ prenda: "ch", talle: "40", cantidad: 1 }, { prenda: "pa", talle: "", cantidad: "0" }], CATALOGO), { lineas: [{ productoId: "ch-40", prenda: "Chaqueta", talle: "40", cantidad: 1 }] });
  const error = (...f: Parameters<typeof validarPrendas>[0]) => { const r = validarPrendas(f, CATALOGO); return "error" in r ? r.error : null; };
  assert.match(error()!, /al menos una/);
  assert.match(error({ prenda: "ch", talle: "", cantidad: "2" })!, /talle de Chaqueta/);
  assert.match(error({ prenda: "ch", talle: "44", cantidad: "2" })!, /talle de Chaqueta/); // existe, pero en el pantalón
  assert.match(error({ prenda: "gorro", talle: "M", cantidad: "1" })!, /Prenda/);
  for (const cantidad of ["1,5", "-1", "x", "1.0"]) assert.match(error({ prenda: "ch", talle: "42", cantidad })!, /entero/);
  assert.match(error({ prenda: "ch", talle: "42", cantidad: "21" })!, /Hasta 20/);
  assert.match(error({ prenda: "ch", talle: "42", cantidad: "1" }, { prenda: "ch", talle: "42", cantidad: "1" })!, /dos veces/);
});

test("propone un juego con los últimos talles que se siguen usando", () => {
  assert.deepEqual(proponerJuego(CATALOGO, new Map([["ch", "42"], ["pa", "L"]])), [{ prenda: "ch", talle: "42", cantidad: 2 }, { prenda: "pa", talle: null, cantidad: 2 }]);
});

test("agrupa lo que tiene, en orden y sin tocar lo que recibe", () => {
  const filas = [{ prenda: "Pantalón", posicion: 2, talle: "44", cantidad: 1 }, { prenda: "Chaqueta", posicion: 1, talle: "42", cantidad: 2 }, { prenda: "Pantalón", posicion: 2, talle: "44", cantidad: 1 }, { prenda: "Chaqueta", posicion: 1, talle: "40", cantidad: 0 }];
  assert.deepEqual(agruparPrendas(filas), [{ prenda: "Chaqueta", talle: "42", cantidad: 2 }, { prenda: "Pantalón", talle: "44", cantidad: 2 }]);
  assert.equal(filas[0]!.cantidad, 1);
});

test("los recibos anteriores se leen como se firmaron", () => {
  assert.equal(resumenPrendas([{ prenda: "AMBO", talle: "M", cantidad: 2 }, { prenda: "PANTALON", talle: "L", cantidad: 2 }]), "Ambo M × 2 · Pantalón L × 2");
});

test("talles: se escriben de a varios, con letras o números, y se ordenan", () => {
  const leer = (t: string) => { const r = leerTalles(t); return "talles" in r ? r.talles : r.error; };
  assert.deepEqual(leer("40, 42,44 , 42"), ["40", "42", "44"]);
  assert.deepEqual(leer("s m xl"), ["S", "M", "XL"]);
  assert.deepEqual(leer("Talle U; 38/40"), ["TALLE U", "38/40"]);
  assert.deepEqual(leer("  "), []);
  for (const mal of ["demasiado largo", "<b>", "-"]) assert.match(String(leer(mal)), /Talle inválido/);
  assert.match(String(leer(Array.from({ length: 31 }, (_, i) => i + 1).join(","))), /Hasta 30/);
  assert.deepEqual(["ÚNICO", "XL", "100", "44", "S", "8", "XXS", "M"].sort(compararTalles), ["XXS", "S", "M", "XL", "8", "44", "100", "ÚNICO"]);
});

test("prenda: nombre y cuántas lleva un juego", () => {
  assert.deepEqual(validarPrenda({ nombre: "  Chomba  piqué ", porJuego: "" }), { nombre: "Chomba piqué", porJuego: 0 });
  for (const p of [{ nombre: "X", porJuego: "1" }, { nombre: "x".repeat(41), porJuego: "1" }, { nombre: "Gorro", porJuego: "1.5" }, { nombre: "Gorro", porJuego: "21" }, { nombre: "Gorro", porJuego: "-1" }]) assert.ok("error" in validarPrenda(p));
  assert.ok(mismoNombre("Pantalón", " pantalon ") && !mismoNombre("Pantalón", "Pantalones"));
});

test("fecha: ni futura ni anterior a la entrega", () => {
  assert.equal(validarFechaUniforme("2024-03-01", "2026-12-26"), null);
  assert.match(validarFechaUniforme("2026-12-27", "2026-12-26")!, /futura/);
  assert.match(validarFechaUniforme("2026-02-30", "2026-12-26")!, /inválida/);
  assert.match(validarFechaUniforme("0024-03-01", "2026-12-26")!, /inválida/);
  assert.match(validarFechaUniforme("2026-12-01", "2026-12-26", "2026-12-10")!, /anterior a la entrega/);
});

test("baja: no más de lo que tiene; rotura y pérdida, con motivo", () => {
  assert.deepEqual(validarBaja({ tipo: "DEVOLUCION", cantidad: "2" }, 2), { tipo: "DEVOLUCION", cantidad: 2, motivo: null });
  assert.deepEqual(validarBaja({ tipo: "PERDIDA", cantidad: "1", motivo: "  La  perdió " }, 2), { tipo: "PERDIDA", cantidad: 1, motivo: "La perdió" });
  assert.ok("error" in validarBaja({ tipo: "ROTURA", cantidad: "1", motivo: " " }, 2));
  assert.ok("error" in validarBaja({ tipo: "PERDIDA", cantidad: "1" }, 2));
  assert.ok("error" in validarBaja({ tipo: "DEVOLUCION", cantidad: "3" }, 2));
  assert.ok("error" in validarBaja({ tipo: "DEVOLUCION", cantidad: "0" }, 2));
  assert.ok("error" in validarBaja({ tipo: "REGALO", cantidad: "1" }, 2));
  assert.ok("error" in validarNota("x".repeat(301)));
  assert.deepEqual(validarNota("  "), { nota: null });
  assert.ok("error" in validarMotivoUniforme("no"));
});

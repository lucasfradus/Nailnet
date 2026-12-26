import { test } from "node:test";
import assert from "node:assert/strict";
import { agruparPrendas, proponerJuego, resumenPrendas, validarBaja, validarFechaUniforme, validarMotivoUniforme, validarNota, validarPrendas } from "../src/uniformes.ts";

test("entrega: cada prenda con su talle, sin repetir y en enteros", () => {
  const v = validarPrendas([{ prenda: "PANTALON", talle: "L", cantidad: "2" }, { prenda: "AMBO", talle: "M", cantidad: "2" }]);
  assert.ok("lineas" in v);
  assert.equal(resumenPrendas(v.lineas), "Ambo M × 2 · Pantalón L × 2");
  // Una fila en 0 no necesita talle.
  assert.deepEqual(validarPrendas([{ prenda: "AMBO", talle: "S", cantidad: 1 }, { prenda: "PANTALON", talle: "", cantidad: "0" }]), { lineas: [{ prenda: "AMBO", talle: "S", cantidad: 1 }] });
  const error = (...f: Parameters<typeof validarPrendas>[0]) => { const r = validarPrendas(f); return "error" in r ? r.error : null; };
  assert.match(error()!, /al menos una/);
  assert.match(error({ prenda: "AMBO", talle: "", cantidad: "2" })!, /talle de Ambo/);
  assert.match(error({ prenda: "AMBO", talle: "XXXL", cantidad: "2" })!, /talle de Ambo/);
  assert.match(error({ prenda: "GORRO", talle: "M", cantidad: "1" })!, /Prenda/);
  for (const cantidad of ["1,5", "-1", "x", "1.0"]) assert.match(error({ prenda: "AMBO", talle: "M", cantidad })!, /entero/);
  assert.match(error({ prenda: "AMBO", talle: "M", cantidad: "21" })!, /Hasta 20/);
  assert.match(error({ prenda: "AMBO", talle: "M", cantidad: "1" }, { prenda: "AMBO", talle: "M", cantidad: "1" })!, /dos veces/);
});

test("propone un juego con los últimos talles, y agrupa lo que tiene", () => {
  assert.deepEqual(proponerJuego({ AMBO: "M" }), [{ prenda: "AMBO", talle: "M", cantidad: 2 }, { prenda: "PANTALON", talle: null, cantidad: 2 }]);
  const filas = [{ prenda: "PANTALON", talle: "L", cantidad: 1 }, { prenda: "AMBO", talle: "XL", cantidad: 1 }, { prenda: "AMBO", talle: "S", cantidad: 1 }, { prenda: "PANTALON", talle: "L", cantidad: 1 }, { prenda: "AMBO", talle: "M", cantidad: 0 }] as const;
  assert.equal(resumenPrendas(agruparPrendas(filas)), "Ambo S × 1 · Ambo XL × 1 · Pantalón L × 2");
  assert.equal(filas[0].cantidad, 1, "no toca lo que recibe");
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

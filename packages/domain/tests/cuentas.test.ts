import { test } from "node:test";
import assert from "node:assert/strict";
import { aPorcentaje, derivadosDeCobro, derivadosDeSalida, esAlivio, medioValidoParaCuenta, porcentajeDe, saldosDe, validarAjusteCuenta, validarAporte, validarCondicionCuenta, validarCondicionMedio, validarPase, vigenteEn } from "../src/cuentas.ts";

test("porcentajes: exactos, al centavo y sin negativos", () => {
  assert.deepEqual(["3,5", "3.50", "", "100", "0,01 %"].map(aPorcentaje), [350n, 350n, 0n, 10000n, 1n]);
  assert.deepEqual(["-1", "100,01", "3,555", "abc"].map(aPorcentaje), [null, null, null, null]);
  assert.equal(porcentajeDe(10_000_000n, 350n), 350_000n);
  assert.equal(porcentajeDe(1n, 5000n), 1n, "medio centavo sube");
  assert.equal(porcentajeDe(1n, 4999n), 0n);
});

test("cobro por Transferencias CC: $100.000 dejan $96.500 a acreditar a los 3 días", () => {
  const d = derivadosDeCobro(10_000_000n, "2026-12-30", { comisionPct: 350n, acreditacionDias: 3 }, { cashbackPct: 100n, cashbackSobre: "SALIDAS" });
  assert.deepEqual(d, [{ tipo: "COMISION", monto: -350_000n, porcentaje: 350n, disponibleDesde: "2027-01-02" }]);
  const movs = [{ monto: 10_000_000n, disponibleDesde: "2027-01-02" }, ...d];
  assert.deepEqual(saldosDe(movs, "2027-01-01"), { disponible: 0n, aAcreditar: 9_650_000n });
  assert.deepEqual(saldosDe(movs, "2027-01-02"), { disponible: 9_650_000n, aAcreditar: 0n });
});

test("cashback: sobre lo que sale o sobre lo que se cobra, nunca los dos", () => {
  const salidas = { cashbackPct: 100n, cashbackSobre: "SALIDAS" as const }, cobros = { cashbackPct: 100n, cashbackSobre: "COBROS" as const };
  assert.equal(derivadosDeSalida(5_000_000n, "2026-12-30", salidas)[0]!.monto, 50_000n);
  assert.deepEqual(derivadosDeSalida(5_000_000n, "2026-12-30", cobros), []);
  assert.deepEqual(derivadosDeSalida(5_000_000n, "2026-12-30", null), []);
  assert.deepEqual(derivadosDeCobro(100n, "2026-12-30", { comisionPct: 0n, acreditacionDias: 0 }, cobros).map(x => [x.tipo, x.monto]), [["CASHBACK", 1n]]);
});

test("rige la última condición que ya empezó; con la misma fecha, la última cargada", () => {
  const cs = [{ desde: "2026-12-01", n: 1 }, { desde: "2027-01-01", n: 2 }, { desde: "2026-12-01", n: 3 }];
  assert.equal(vigenteEn(cs, "2026-11-30"), null);
  assert.equal(vigenteEn(cs, "2026-12-31")!.n, 3);
  assert.equal(vigenteEn(cs, "2027-01-01")!.n, 2);
});

test("validaciones", () => {
  const hoy = "2026-12-30";
  assert.ok("error" in validarPase({ origenId: "a", destinoId: "a", monto: "1", motivo: "Alivio de caja" }));
  assert.ok("error" in validarPase({ origenId: "a", destinoId: "b", monto: "0", motivo: "Alivio de caja" }));
  assert.ok("error" in validarPase({ origenId: "a", destinoId: "b", monto: "10", motivo: "x" }));
  assert.deepEqual(validarAjusteCuenta({ monto: "-1500,50", motivo: "Diferencia con el banco" }), { monto: -150_050n, motivo: "Diferencia con el banco" });
  assert.ok("error" in validarAjusteCuenta({ monto: "0", motivo: "Diferencia con el banco" }));
  assert.ok("error" in validarAporte({ monto: "100", aportante: "" }));
  assert.ok("error" in validarCondicionMedio({ comision: "3,5", dias: "3", desde: "2026-12-29" }, hoy), "no rige hacia atrás");
  assert.ok("error" in validarCondicionMedio({ comision: "3,5", dias: "61", desde: hoy }, hoy));
  assert.deepEqual(validarCondicionMedio({ comision: "3,5", dias: "", desde: hoy }, hoy), { comisionPct: 350n, acreditacionDias: 0, desde: hoy });
  assert.ok("error" in validarCondicionCuenta({ cashback: "1", sobre: "OTRA", desde: hoy }, hoy));
  assert.deepEqual([esAlivio("RECEPCION", "EFECTIVO"), esAlivio("EFECTIVO", "RECEPCION"), esAlivio("RECEPCION", "APORTES")], [true, false, false]);
  assert.deepEqual([medioValidoParaCuenta("DIGITAL", "EFECTIVO"), medioValidoParaCuenta("EFECTIVO", "TRANSFERENCIA"), medioValidoParaCuenta("APORTES", "OTRO")], [false, false, true]);
});

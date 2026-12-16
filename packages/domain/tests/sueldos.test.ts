import { test } from "node:test";
import assert from "node:assert/strict";
import { lineasHoras, lineasSueldo, modalidadDelDia, textoMinutos, vaAComision, validarAjusteManual, validarModalidad, type Modalidad } from "../src/sueldos.ts";

const $ = (pesos: number) => BigInt(pesos) * 100n;
const sueldo = (id: string, desde: string, pesos: number, tipo: Modalidad["tipo"] = "SUELDO"): Modalidad => ({ id, tipo, desde, sueldoMensual: $(pesos), tarifaHora: null });
const hora = (id: string, desde: string, pesos: number): Modalidad => ({ id, tipo: "HORA", desde, sueldoMensual: null, tarifaHora: $(pesos) });

test("modalidad: valida el importe según el tipo", () => {
  assert.deepEqual(validarModalidad({ tipo: "SUELDO", sueldoMensual: "900000", desde: "2026-12-01" }), { tipo: "SUELDO", sueldoMensual: $(900_000), tarifaHora: null, desde: "2026-12-01" });
  assert.deepEqual(validarModalidad({ tipo: "HORA", tarifaHora: "5000,50", sueldoMensual: "1", desde: "2026-12-01" }), { tipo: "HORA", sueldoMensual: null, tarifaHora: 500_050n, desde: "2026-12-01" });
  assert.deepEqual(validarModalidad({ tipo: "COMISION", desde: "2026-12-01" }), { tipo: "COMISION", sueldoMensual: null, tarifaHora: null, desde: "2026-12-01" });
  assert.ok("error" in validarModalidad({ tipo: "SUELDO", desde: "2026-12-01" }));
  assert.ok("error" in validarModalidad({ tipo: "HORA", tarifaHora: "0", desde: "2026-12-01" }));
  assert.ok("error" in validarModalidad({ tipo: "OTRA", desde: "2026-12-01" }));
  assert.ok("error" in validarModalidad({ tipo: "COMISION", desde: "2026-02-30" }));
});

test("modalidad del día: la última que empezó ese día o antes; sin ninguna, comisión", () => {
  const ms = [sueldo("b", "2026-12-10", 1), sueldo("a", "2026-11-01", 1)];
  assert.equal(modalidadDelDia(ms, "2026-10-31"), null);
  assert.equal(modalidadDelDia(ms, "2026-12-09")?.id, "a");
  assert.equal(modalidadDelDia(ms, "2026-12-10")?.id, "b");
  assert.deepEqual([vaAComision(null), vaAComision(sueldo("x", "2026-01-01", 1)), vaAComision(sueldo("x", "2026-01-01", 1, "SUELDO_COMISION")), vaAComision(hora("x", "2026-01-01", 1))], [true, false, true, false]);
});

test("sueldo: mes completo entero; parcial, proporcional a los días; un tramo por mes y modalidad", () => {
  assert.deepEqual(lineasSueldo("2026-11-01", "2026-11-30", [sueldo("a", "2026-01-01", 900_000)]).map(l => [l.desde, l.hasta, l.dias, l.diasMes, l.monto]), [["2026-11-01", "2026-11-30", 30, 30, $(900_000)]]);
  // Del 16/11 al 15/12, con aumento el 01/12 y comisión pura antes del 20/11.
  const ls = lineasSueldo("2026-11-16", "2026-12-15", [hora("h", "2026-01-01", 1), sueldo("a", "2026-11-20", 900_000), sueldo("b", "2026-12-01", 1_240_000, "SUELDO_COMISION")]);
  assert.deepEqual(ls.map(l => [l.modalidadId, l.desde, l.hasta, l.dias, l.monto]), [["a", "2026-11-20", "2026-11-30", 11, $(330_000)], ["b", "2026-12-01", "2026-12-15", 15, $(600_000)]]);
  assert.equal(lineasSueldo("2026-12-01", "2026-12-01", [sueldo("a", "2026-01-01", 100)])[0]!.monto, 323n, "100 / 31 = 3,2258 → 3,23");
});

test("horas: tarifa × minutos de presencia, solo los días por hora", () => {
  const ms = [hora("h", "2026-12-01", 6_000), sueldo("s", "2026-12-03", 1)];
  const ls = lineasHoras([{ fecha: "2026-11-30", minutos: 480 }, { fecha: "2026-12-01", minutos: 450 }, { fecha: "2026-12-02", minutos: 0 }, { fecha: "2026-12-03", minutos: 300 }], ms);
  assert.deepEqual(ls.map(l => [l.fecha, l.minutos, l.monto]), [["2026-12-01", 450, $(45_000)]]);
  assert.equal(lineasHoras([{ fecha: "2026-12-01", minutos: 1 }], [hora("h", "2026-12-01", 100)])[0]!.monto, 167n, "100 / 60 = 1,666 → 1,67");
  assert.deepEqual([textoMinutos(450), textoMinutos(480), textoMinutos(25)], ["7 h 30 min", "8 h", "25 min"]);
});

test("ajuste manual: premio o descuento con motivo", () => {
  assert.equal(validarAjusteManual("", "  "), null);
  assert.deepEqual(validarAjusteManual("15000", "Premio de diciembre"), { monto: $(15_000), motivo: "Premio de diciembre" });
  assert.deepEqual(validarAjusteManual("-2500,50", "Faltante de caja"), { monto: -250_050n, motivo: "Faltante de caja" });
  assert.ok("error" in validarAjusteManual("0", "Premio")!);
  assert.ok("error" in validarAjusteManual("1000", "x")!);
  assert.ok("error" in validarAjusteManual("", "Premio")!);
});

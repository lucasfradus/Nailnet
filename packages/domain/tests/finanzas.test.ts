import test from "node:test";
import assert from "node:assert/strict";
import { tienePermiso, type Rol } from "../src/access.ts";
import { estadoDeResultados, flujoPorDia, porcentajeSobre, sumarMeses, validarPrevisto } from "../src/finanzas.ts";

test("los reportes financieros son solo del dueño; los operativos siguen para administración", () => {
  const puede = (rol: Rol, p: "reporte:leer" | "reporte:financiero") => tienePermiso(rol === "MASTER_FRANQUICIADOR" ? { rol, alcance: "ORGANIZACION", franquiciadoId: null, sedeId: null }
    : rol === "FRANQUICIADO" ? { rol, alcance: "FRANQUICIADO", franquiciadoId: "f", sedeId: null }
    : rol === "PROFESIONAL" ? { rol, alcance: "PROPIO", franquiciadoId: null, sedeId: null } : { rol, alcance: "SEDE", franquiciadoId: null, sedeId: "s" }, p);
  assert.deepEqual((["MASTER_FRANQUICIADOR", "FRANQUICIADO", "ADMIN_SEDE", "RECEPCIONISTA", "PROFESIONAL"] as const).map(r => [puede(r, "reporte:leer"), puede(r, "reporte:financiero")]),
    [[true, true], [true, true], [true, false], [false, false], [false, false]]);
});

test("resultado y margen operativo", () => {
  const e = estadoDeResultados([{ nombre: "Servicios", monto: 80_000n }, { nombre: "Productos", monto: 20_000n }], [{ nombre: "Personal", monto: 66_700n }]);
  assert.deepEqual([e.totalIngresos, e.totalEgresos, e.resultado, e.margen], [100_000n, 66_700n, 33_300n, 33.3]);
  assert.equal(estadoDeResultados([], [{ nombre: "Alquiler", monto: 100n }]).margen, null, "sin ingresos no hay margen");
  assert.deepEqual([porcentajeSobre(-1n, 3n), porcentajeSobre(2n, 3n)], [-33.3, 66.7]);
});

test("cashflow: el saldo manda en lo real y lo proyectado sigue desde hoy", () => {
  const filas = flujoPorDia({
    saldoInicial: 100n, saldoHoy: 170n, saldos: [{ fecha: "2027-01-01", saldo: 150n }, { fecha: "2027-01-02", saldo: 150n }, { fecha: "2027-01-03", saldo: 170n }],
    reales: [{ fecha: "2027-01-01", concepto: "cobros", monto: 60n }, { fecha: "2027-01-01", concepto: "gastos", monto: -10n }, { fecha: "2027-01-03", concepto: "aportes", monto: 25n }],
    proyectados: [{ fecha: "2027-01-05", concepto: "cobros", monto: 40n }, { fecha: "2027-01-03", concepto: "gastos", monto: -200n }],
  });
  assert.deepEqual(filas.map(f => [f.fecha, f.proyectado, f.ajustes, f.neto, f.saldo]), [
    ["2027-01-01", false, 0n, 50n, 150n], ["2027-01-03", false, -5n, 20n, 170n], ["2027-01-03", true, 0n, -200n, -30n], ["2027-01-05", true, 0n, 40n, 10n],
  ]);
});

test("gastos previstos: fechas, repetición mensual y validaciones", () => {
  assert.deepEqual([sumarMeses("2027-01-31", 1), sumarMeses("2027-01-31", 2), sumarMeses("2027-12-05", 1)], ["2027-02-28", "2027-03-31", "2028-01-05"]);
  const base = { fecha: "2027-01-31", monto: "1500,50", descripcion: " Alquiler  del local " };
  assert.deepEqual(validarPrevisto({ ...base, meses: "3" }, "2027-01-10"), { fechas: ["2027-01-31", "2027-02-28", "2027-03-31"], monto: 150_050n, descripcion: "Alquiler del local" });
  for (const mal of [{ fecha: "2027-01-09" }, { fecha: "2028-03-01" }, { monto: "0" }, { descripcion: "x" }, { meses: "13" }, { meses: "0" }]) assert.ok("error" in validarPrevisto({ ...base, ...mal }, "2027-01-10"), JSON.stringify(mal));
});

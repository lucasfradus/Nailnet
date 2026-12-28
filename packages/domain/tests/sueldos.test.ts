import { test } from "node:test";
import assert from "node:assert/strict";
import { lineasHoras, lineasMinimo, lineasSueldo, lineasSueldoSemanal, lunesDe, minutosReconocidos, modalidadDelDia, periodoSugerido, textoMinutos, vaAComision, validarAjusteManual, validarModalidad, type Modalidad } from "../src/sueldos.ts";

const $ = (pesos: number) => BigInt(pesos) * 100n;
const sueldo = (id: string, desde: string, pesos: number, tipo: Modalidad["tipo"] = "SUELDO"): Modalidad => ({ id, tipo, desde, sueldoMensual: $(pesos), tarifaHora: null });
const hora = (id: string, desde: string, pesos: number): Modalidad => ({ id, tipo: "HORA", desde, sueldoMensual: null, tarifaHora: $(pesos) });

const sinSemanal = { importeSemanal: null, toleranciaMinutos: null, hasta: null };

test("modalidad: valida el importe según el tipo", () => {
  assert.deepEqual(validarModalidad({ tipo: "SUELDO", sueldoMensual: "900000", desde: "2026-12-01" }), { tipo: "SUELDO", sueldoMensual: $(900_000), tarifaHora: null, desde: "2026-12-01", ...sinSemanal });
  assert.deepEqual(validarModalidad({ tipo: "HORA", tarifaHora: "5000,50", sueldoMensual: "1", desde: "2026-12-01" }), { tipo: "HORA", sueldoMensual: null, tarifaHora: 500_050n, desde: "2026-12-01", ...sinSemanal });
  assert.deepEqual(validarModalidad({ tipo: "COMISION", desde: "2026-12-01" }), { tipo: "COMISION", sueldoMensual: null, tarifaHora: null, desde: "2026-12-01", ...sinSemanal });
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

// ─── Modalidades semanales (doc 62) ───────────────────────────────────────────

const minimo = (id: string, desde: string, pesos: number, extra: Partial<Modalidad> = {}): Modalidad => ({ id, tipo: "MINIMO_SEMANAL", desde, sueldoMensual: null, tarifaHora: null, importeSemanal: $(pesos), ...extra });
// Semana del lunes 04/01/2027 al domingo 10/01/2027. Jornada: lunes a viernes, 8 h (40 h por semana).
const LUN = "2027-01-04", DOM = "2027-01-10";
const jornada = (f: string) => { const d = new Date(`${f}T00:00:00Z`).getUTCDay(); return d >= 1 && d <= 5 ? 480 : 0; };
const semanaCompleta = (lunes: string) => Array.from({ length: 5 }, (_, i) => ({ fecha: new Date(Date.parse(`${lunes}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), minutos: 480, entrada: 600, inicioJornada: 600 }));
const caso = (d: Partial<Parameters<typeof lineasMinimo>[0]> = {}) => lineasMinimo({ desde: LUN, hasta: DOM, modalidades: [minimo("m", "2026-12-01", 400_000)], previas: [], dias: semanaCompleta(LUN), jornada, nuevas: [], liquidadas: [], minimosPrevios: [], ...d });

test("modalidades semanales: importe, tolerancia y fin", () => {
  assert.deepEqual(validarModalidad({ tipo: "MINIMO_SEMANAL", importeSemanal: "400000", desde: "2026-12-14", hasta: "2027-01-13", tarifaHora: "1" }),
    { tipo: "MINIMO_SEMANAL", sueldoMensual: null, tarifaHora: null, importeSemanal: $(400_000), toleranciaMinutos: null, desde: "2026-12-14", hasta: "2027-01-13" });
  assert.deepEqual(validarModalidad({ tipo: "HORA_COMISION", tarifaHora: "8000", toleranciaMinutos: "60", desde: "2026-12-14", hasta: "2027-01-13" }),
    { tipo: "HORA_COMISION", sueldoMensual: null, tarifaHora: $(8_000), importeSemanal: null, toleranciaMinutos: 60, desde: "2026-12-14", hasta: null });
  assert.ok("error" in validarModalidad({ tipo: "MINIMO_SEMANAL", desde: "2026-12-14" }));
  assert.ok("error" in validarModalidad({ tipo: "SUELDO_SEMANAL", importeSemanal: "0", desde: "2026-12-14" }));
  assert.ok("error" in validarModalidad({ tipo: "HORA_COMISION", tarifaHora: "8000", toleranciaMinutos: "300", desde: "2026-12-14" }));
  assert.ok("error" in validarModalidad({ tipo: "MINIMO_SEMANAL", importeSemanal: "1", desde: "2026-12-14", hasta: "2026-12-13" }));
});

test("mínimo garantizado: reemplaza a las comisiones, no se suma; después del fin sigue a comisión", () => {
  const con = (pesos: number) => caso({ nuevas: [{ fecha: "2027-01-06", monto: $(pesos) }] })[0]!;
  assert.deepEqual([con(350_000).monto, con(350_000).aplica], [$(50_000), "MINIMO"], "350.000 + 50.000 = 400.000");
  assert.deepEqual([con(450_000).monto, con(450_000).aplica], [0n, "COMISIONES"], "450.000 paga 450.000");
  assert.match(con(350_000).nota, /350\.000.*400\.000.*se paga el mínimo/);
  const ms = [minimo("m", "2026-12-14", 400_000, { hasta: "2027-01-13" })];
  assert.equal(modalidadDelDia(ms, "2027-01-13")?.id, "m");
  assert.equal(modalidadDelDia(ms, "2027-01-14"), null);
  assert.ok(vaAComision(ms[0]!));
});

test("mínimo garantizado: semana por semana, aunque la liquidación abarque varias", () => {
  const r = caso({ hasta: "2027-01-17", dias: [...semanaCompleta(LUN), ...semanaCompleta("2027-01-11")], nuevas: [{ fecha: "2027-01-05", monto: $(700_000) }, { fecha: "2027-01-12", monto: $(100_000) }] });
  assert.deepEqual(r.map(l => [l.desde, l.hasta, l.monto]), [[LUN, DOM, 0n], ["2027-01-11", "2027-01-17", $(300_000)]], "lo que sobra una semana no cubre la otra");
});

test("mínimo garantizado: baja en proporción a la jornada no trabajada", () => {
  const cuatro = caso({ dias: semanaCompleta(LUN).slice(1) })[0]!;
  assert.deepEqual([cuatro.base, cuatro.faltan, cuatro.monto], [$(320_000), 480, $(320_000)], "faltó 1 de 5 días");
  const extra = caso({ dias: semanaCompleta(LUN).map((d, i) => i ? d : { ...d, minutos: 700 }) })[0]!;
  assert.equal(extra.base, $(400_000), "quedarse de más no sube el mínimo");
  assert.equal(caso({ jornada: () => 0, dias: [] })[0]!.base, $(400_000), "sin jornada cargada no hay descuento");
  assert.deepEqual(caso({ dias: [] }).map(l => [l.base, l.monto, l.faltan]), [[0n, 0n, 2400]], "si no fue ningún día no hay mínimo, y se ve por qué");
  // El local cerró el viernes por feriado: esa jornada no cuenta y el mínimo es entero.
  assert.equal(caso({ jornada: f => f === "2027-01-08" ? 0 : jornada(f), dias: semanaCompleta(LUN).slice(0, 4) })[0]!.base, $(400_000));
  // El mínimo termina el martes: valen dos de los cinco días de jornada.
  assert.equal(caso({ modalidades: [minimo("m", "2026-12-01", 400_000, { hasta: "2027-01-05" })] })[0]!.base, $(160_000));
});

test("mínimo garantizado: no se paga dos veces lo que se liquida en partes o se cobra tarde", () => {
  // Lunes a miércoles ya liquidados: 100.000 de comisión y 140.000 hasta el mínimo de esos tres días (240.000).
  const previas = [{ desde: LUN, hasta: "2027-01-06" }], minimosPrevios = [{ desde: LUN, hasta: "2027-01-06", base: $(240_000), monto: $(140_000) }];
  const liquidadas = [{ fecha: LUN, monto: $(100_000) }];
  const resto = caso({ desde: "2027-01-07", previas, minimosPrevios, liquidadas, nuevas: [{ fecha: "2027-01-08", monto: $(250_000) }] })[0]!;
  assert.deepEqual([resto.comisiones, resto.monto], [$(350_000), -$(90_000)], "240.000 + 250.000 − 90.000 = 400.000 en la semana");
  // Semana ya liquidada entera con el mínimo; la clienta paga después un servicio de esa semana.
  const antes = [{ desde: LUN, hasta: DOM, base: $(400_000), monto: $(50_000) }], periodo = { desde: "2027-01-11", hasta: "2027-01-17", previas: [{ desde: LUN, hasta: DOM }], dias: semanaCompleta("2027-01-11"), minimosPrevios: antes, liquidadas: [{ fecha: LUN, monto: $(350_000) }] };
  const tarde = (pesos: number) => caso({ ...periodo, nuevas: [{ fecha: "2027-01-05", monto: $(pesos) }] }).find(l => l.desde === LUN)!;
  assert.equal(tarde(30_000).monto, -$(30_000), "seguía por debajo del mínimo: ya estaba pago");
  assert.equal(tarde(80_000).monto, -$(50_000), "430.000 supera el mínimo: cobra los 30.000 de diferencia");
  assert.equal(caso({ ...periodo }).length, 1, "sin nada nuevo, la semana cerrada no se toca");
});

test("tolerancia por llegada tarde: por día, desde el inicio de la jornada", () => {
  const dia = (entrada: number, minutos: number) => ({ fecha: "2027-01-05", minutos, entrada, inicioJornada: 540 });
  assert.deepEqual(minutosReconocidos(dia(585, 615), 60), { minutos: 660, demora: 45, perdonada: true });
  assert.equal(minutosReconocidos(dia(600, 600), 60).minutos, 660, "justo 60 minutos todavía entra");
  assert.equal(minutosReconocidos(dia(601, 599), 60).minutos, 599, "si la supera, se descuenta toda la demora");
  assert.equal(minutosReconocidos(dia(585, 615), null).minutos, 615);
  assert.equal(minutosReconocidos({ fecha: "2027-01-05", minutos: 300, entrada: 700, inicioJornada: null }, 60).minutos, 300, "sin jornada ese día");
  const m: Modalidad = { id: "h", tipo: "HORA_COMISION", desde: "2027-01-01", sueldoMensual: null, tarifaHora: $(8_000), toleranciaMinutos: 60 };
  const [l] = lineasHoras([dia(585, 615)], [m]);
  assert.deepEqual([l!.minutos, l!.monto], [660, $(88_000)], "9 a 20 completo: 11 h × 8.000");
  assert.match(l!.nota!, /45 min tarde: dentro/);
  assert.ok(vaAComision(m));
});

test("sueldo semanal: entero por semana, proporcional si es parcial", () => {
  const m: Modalidad = { id: "s", tipo: "SUELDO_SEMANAL", desde: "2027-01-01", sueldoMensual: null, tarifaHora: null, importeSemanal: $(350_000) };
  assert.deepEqual(lineasSueldoSemanal(LUN, "2027-01-12", [m]).map(l => [l.desde, l.hasta, l.dias, l.monto]), [[LUN, DOM, 7, $(350_000)], ["2027-01-11", "2027-01-12", 2, $(100_000)]]);
  assert.equal(vaAComision(m), false);
});

test("período que propone la pantalla", () => {
  // Hoy, miércoles 13/01/2027.
  const p = (d: Partial<Parameters<typeof periodoSugerido>[0]>) => periodoSugerido({ frecuencia: "SEMANAL", hoy: "2027-01-13", ultima: null, arranque: null, ...d });
  assert.equal(lunesDe(DOM), LUN);
  assert.deepEqual(p({}), { desde: LUN, hasta: DOM }, "la semana pasada");
  assert.deepEqual(p({ ultima: DOM }), { desde: "2027-01-11", hasta: "2027-01-13" }, "la semana en curso, hasta hoy");
  assert.deepEqual(p({ ultima: "2026-12-30" }), { desde: "2026-12-31", hasta: "2027-01-03" }, "completa la semana que quedó cortada");
  assert.deepEqual(p({ arranque: "2027-01-07" }), { desde: "2027-01-07", hasta: DOM });
  assert.deepEqual([p({ arranque: "2027-01-14" }), p({ ultima: "2027-01-13" })], [null, null]);
  assert.deepEqual(p({ frecuencia: "MENSUAL" }), { desde: "2026-12-01", hasta: "2026-12-31" });
});

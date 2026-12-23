import { test } from "node:test";
import assert from "node:assert/strict";
import { descontarAdelantos, validarMotivoAdelanto, validarPedidoAdelanto } from "../src/comisiones.ts";
import { aPorcentajeComision, armarLiquidacion, diaSiguiente, periodosSeSuperponen, validarMotivoRechazoLiquidacion, validarPeriodoLiquidacion, comisionDe, comisionServicio, desdePorcentajeDecimal, estadoComision, periodosRapidos, porcentajeAplicable, porcentajeDecimal, porcentajeEditable, resumirComisiones, textoPorcentaje, validarMotivoBonificacion, validarMotivoCambioProfesional, validarPeriodo, type ServicioRealizado } from "../src/comisiones.ts";
import { tienePermiso, type Asignacion } from "../src/access.ts";

const $ = (pesos: number) => BigInt(pesos) * 100n;

test("porcentaje: lectura, Decimal y texto", () => {
  assert.equal(aPorcentajeComision("30"), 3000n);
  assert.equal(aPorcentajeComision("27,5"), 2750n);
  assert.equal(aPorcentajeComision(" 30 % "), 3000n);
  assert.equal(aPorcentajeComision("100"), 10000n);
  for (const malo of ["", "0", "-10", "100,01", "abc", "30,123"]) assert.equal(aPorcentajeComision(malo), null, malo);
  assert.equal(porcentajeDecimal(2750n), "27.50");
  assert.equal(desdePorcentajeDecimal("27.50"), 2750n);
  assert.equal(desdePorcentajeDecimal("30"), 3000n);
  assert.equal(textoPorcentaje(3000n), "30 %");
  assert.equal(textoPorcentaje(2750n), "27,5 %");
  assert.equal(porcentajeEditable(2725n), "27,25");
});

test("regla aplicable: la del servicio pisa a la de la categoría; sin regla no va a comisión", () => {
  const reglas = [{ servicioId: null, categoriaId: "manos", porcentaje: 3000n }, { servicioId: "kapping", categoriaId: null, porcentaje: 3500n }];
  assert.equal(porcentajeAplicable(reglas, "kapping", "manos"), 3500n);
  assert.equal(porcentajeAplicable(reglas, "semi", "manos"), 3000n);
  assert.equal(porcentajeAplicable(reglas, "masaje", "tratamientos"), null);
  assert.equal(porcentajeAplicable([], "semi", "manos"), null);
});

test("comisión: el ejemplo del usuario (sale 100, se lleva 30) y redondeo al centavo", () => {
  assert.equal(comisionDe($(100), 3000n), $(30));
  assert.equal(comisionDe($(13_900), 3000n), $(4_170));
  assert.equal(comisionDe(333n, 3000n), 100n, "99,9 centavos → 1 peso");
  assert.equal(comisionDe(0n, 3000n), 0n);
});

test("estado y comisión de cada servicio", () => {
  const base: ServicioRealizado = { estadoVenta: "COMPLETADA", bonificado: false, base: $(10_000), porcentaje: 3000n };
  assert.equal(estadoComision(base), "A_COBRAR");
  assert.equal(comisionServicio(base), $(3_000));
  assert.equal(estadoComision({ ...base, estadoVenta: "PENDIENTE" }), "PENDIENTE");
  assert.equal(comisionServicio({ ...base, estadoVenta: "PENDIENTE" }), $(3_000), "se informa lo que va a cobrar");
  assert.equal(estadoComision({ ...base, bonificado: true }), "A_COBRAR");
  assert.equal(comisionServicio({ ...base, bonificado: true }), $(3_000), "un bonificado paga la comisión normal a quien lo hizo");
  assert.equal(estadoComision({ ...base, porcentaje: null }), "SIN_COMISION");
  assert.equal(estadoComision({ ...base, base: null }), "SIN_COMISION", "ventas anteriores a las comisiones");
});

test("resumen del período: solo suma lo cobrado; pendientes aparte y bonificados contados", () => {
  const r = resumirComisiones([
    { estadoVenta: "COMPLETADA", bonificado: false, base: $(10_000), porcentaje: 3000n },
    { estadoVenta: "COMPLETADA", bonificado: false, base: $(9_000), porcentaje: 3000n },
    { estadoVenta: "PENDIENTE", bonificado: false, base: $(5_000), porcentaje: 3000n },
    { estadoVenta: "COMPLETADA", bonificado: true, base: $(10_000), porcentaje: 3000n },
    { estadoVenta: "COMPLETADA", bonificado: false, base: $(8_000), porcentaje: null },
  ]);
  assert.equal(r.realizados, 5);
  assert.deepEqual(r.aCobrar, { servicios: 3, base: $(29_000), comision: $(8_700) });
  assert.deepEqual(r.pendientes, { servicios: 1, comision: $(1_500) });
  assert.equal(r.bonificados, 1);
  assert.equal(r.sinComision, 1);
});

test("motivo de la bonificación y período de consulta", () => {
  assert.deepEqual(validarMotivoBonificacion("  Trabajo mal   hecho  "), { motivo: "Trabajo mal hecho" });
  assert.ok("error" in validarMotivoBonificacion("no"));
  assert.ok("error" in validarMotivoBonificacion(null));
  assert.deepEqual(validarMotivoCambioProfesional("  La atendió   Bea "), { motivo: "La atendió Bea" });
  for (const m of ["no", "   ", null, "x".repeat(201)]) assert.ok("error" in validarMotivoCambioProfesional(m));
  assert.deepEqual(validarPeriodo("2026-11-01", "2026-11-30"), { desde: "2026-11-01", hasta: "2026-11-30" });
  assert.ok("error" in validarPeriodo("2026-11-30", "2026-11-01"));
  assert.ok("error" in validarPeriodo("2026-02-30", "2026-03-01"));
  assert.ok("error" in validarPeriodo("2026-01-01", "2026-06-01"), "más de 93 días");
});

test("períodos rápidos", () => {
  const p = Object.fromEntries(periodosRapidos("2026-12-17").map(x => [x.clave, [x.desde, x.hasta]]));
  assert.deepEqual(p.semana, ["2026-12-14", "2026-12-17"], "lunes a hoy");
  assert.deepEqual(p.quincena, ["2026-12-16", "2026-12-17"]);
  assert.deepEqual(p.mes, ["2026-12-01", "2026-12-17"]);
  assert.deepEqual(p.anterior, ["2026-11-01", "2026-11-30"]);
  assert.deepEqual(Object.fromEntries(periodosRapidos("2026-03-05").map(x => [x.clave, [x.desde, x.hasta]])).anterior, ["2026-02-01", "2026-02-28"]);
});

test("permisos de comisiones por rol", () => {
  const a = (rol: Asignacion["rol"], alcance: Asignacion["alcance"], extra: Partial<Asignacion> = {}): Asignacion => ({ rol, alcance, franquiciadoId: null, sedeId: null, ...extra });
  const master = a("MASTER_FRANQUICIADOR", "ORGANIZACION"), admin = a("ADMIN_SEDE", "SEDE", { sedeId: "s" }), recepcion = a("RECEPCIONISTA", "SEDE", { sedeId: "s" }), profesional = a("PROFESIONAL", "PROPIO");
  assert.ok(tienePermiso(master, "comision:configurar") && tienePermiso(admin, "comision:leer") && tienePermiso(admin, "comision:configurar"));
  assert.ok(!tienePermiso(recepcion, "comision:leer"), "recepción no ve comisiones");
  assert.ok(tienePermiso(profesional, "comision:propia") && !tienePermiso(profesional, "comision:leer"));
  assert.ok(!tienePermiso(master, "comision:propia"));
});

test("permisos de liquidación: carga la administración; aprueba y paga el dueño (doc 42)", () => {
  const a = (rol: Asignacion["rol"], alcance: Asignacion["alcance"], extra: Partial<Asignacion> = {}): Asignacion => ({ rol, alcance, franquiciadoId: null, sedeId: null, ...extra });
  const master = a("MASTER_FRANQUICIADOR", "ORGANIZACION"), franquiciado = a("FRANQUICIADO", "FRANQUICIADO", { franquiciadoId: "f" }), admin = a("ADMIN_SEDE", "SEDE", { sedeId: "s" });
  for (const duenio of [master, franquiciado]) assert.ok(tienePermiso(duenio, "liquidacion:cargar") && tienePermiso(duenio, "liquidacion:aprobar") && tienePermiso(duenio, "liquidacion:pagar"));
  assert.deepEqual(["liquidacion:cargar", "liquidacion:aprobar", "liquidacion:pagar"].map(p => tienePermiso(admin, p as "liquidacion:cargar")), [true, false, false]);
  for (const otro of [a("RECEPCIONISTA", "SEDE", { sedeId: "s" }), a("PROFESIONAL", "PROPIO")]) assert.ok(!tienePermiso(otro, "liquidacion:cargar") && !tienePermiso(otro, "liquidacion:aprobar"));
});

test("liquidación: comisiones cobradas, pendientes aparte, ajustes por anuladas y total", () => {
  const s = (id: string, extra: Partial<ServicioRealizado> = {}) => ({ ventaItemId: id, estadoVenta: "COMPLETADA" as const, bonificado: false, base: 10_000_00n, porcentaje: 3000n, ...extra });
  const p = armarLiquidacion(
    [s("a"), s("b", { base: 15_500_00n, porcentaje: 4000n }), s("pend", { estadoVenta: "PENDIENTE" }), s("bon", { bonificado: true }), s("sin", { porcentaje: null }), s("cero", { base: 0n })],
    [{ ventaItemId: "x", base: 10_000_00n, porcentaje: 3000n, monto: 3_000_00n }],
  );
  assert.deepEqual(p.lineas.map(l => [l.ventaItemId, l.tipo, l.monto]), [["a", "COMISION", 3_000_00n], ["b", "COMISION", 6_200_00n], ["bon", "COMISION", 3_000_00n], ["x", "AJUSTE", -3_000_00n]]);
  assert.deepEqual([p.comisiones, p.ajustes, p.pendientes, p.total], [{ servicios: 3, monto: 12_200_00n }, { servicios: 1, monto: -3_000_00n }, { servicios: 1, comision: 3_000_00n }, 9_200_00n]);
  assert.equal(armarLiquidacion([], [{ ventaItemId: "x", base: 1n, porcentaje: 3000n, monto: 500n }]).total, -500n, "el total negativo lo rechaza quien cierra");
});

test("liquidación: período, superposición, día siguiente y motivo", () => {
  assert.deepEqual(validarPeriodoLiquidacion("2026-12-01", "2026-12-05", "2026-12-05"), { desde: "2026-12-01", hasta: "2026-12-05" });
  assert.match((validarPeriodoLiquidacion("2026-12-01", "2026-12-06", "2026-12-05") as { error: string }).error, /todavía no terminó/);
  assert.ok("error" in validarPeriodoLiquidacion("2026-12-05", "2026-12-01", "2026-12-10"));
  assert.ok(periodosSeSuperponen({ desde: "2026-12-01", hasta: "2026-12-15" }, { desde: "2026-12-15", hasta: "2026-12-31" }));
  assert.ok(!periodosSeSuperponen({ desde: "2026-12-01", hasta: "2026-12-15" }, { desde: "2026-12-16", hasta: "2026-12-31" }));
  assert.equal(diaSiguiente("2026-12-31"), "2027-01-01");
  assert.ok("error" in validarMotivoRechazoLiquidacion(" x "));
  assert.deepEqual(validarMotivoRechazoLiquidacion("  Faltó un   servicio "), { motivo: "Faltó un servicio" });
});

test("adelantos: se descuentan del más viejo al más nuevo hasta dejar el total en 0 (doc 42)", () => {
  const a = (id: string, monto: number, saldo = monto) => ({ adelantoId: id, monto: $(monto), saldo: $(saldo) });
  const r = descontarAdelantos($(50_000), [a("viejo", 30_000), a("parcial", 40_000, 25_000), a("nuevo", 10_000)]);
  assert.deepEqual(r.lineas, [{ adelantoId: "viejo", base: $(30_000), monto: -$(30_000) }, { adelantoId: "parcial", base: $(40_000), monto: -$(20_000) }]);
  assert.deepEqual([r.descontado, r.quedan], [$(50_000), $(15_000)], "5.000 del parcial y el nuevo entero quedan para la próxima");
  assert.deepEqual(descontarAdelantos($(80_000), [a("x", 10_000)]), { lineas: [{ adelantoId: "x", base: $(10_000), monto: -$(10_000) }], descontado: $(10_000), quedan: 0n });
  for (const total of [0n, -$(100)]) assert.deepEqual(descontarAdelantos(total, [a("x", 10_000)]), { lineas: [], descontado: 0n, quedan: $(10_000) });
  assert.deepEqual(descontarAdelantos($(100), [a("ya", 5_000, 0)]).lineas, [], "uno ya descontado no aparece");
  assert.deepEqual(validarMotivoAdelanto("  para   el alquiler "), { motivo: "para el alquiler" });
  assert.deepEqual(validarMotivoAdelanto(""), { motivo: null });
  assert.ok("error" in validarMotivoAdelanto("x".repeat(201)));
});

test("pedido de adelanto: monto mayor a cero y motivo opcional (doc 55)", () => {
  assert.deepEqual(validarPedidoAdelanto({ monto: "20000,50", motivo: "  a  cuenta " }), { monto: 2000050n, motivo: "a cuenta" });
  assert.deepEqual(validarPedidoAdelanto({ monto: "100", motivo: "" }), { monto: $(100), motivo: null });
  for (const malo of ["", "0", "-5", "abc"]) assert.ok("error" in validarPedidoAdelanto({ monto: malo }), malo);
  assert.ok("error" in validarPedidoAdelanto({ monto: "100", motivo: "x".repeat(201) }));
});

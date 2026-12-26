import { test } from "node:test";
import assert from "node:assert/strict";
import { contenidoReciboPago, estadoRecibo, validarObservacion } from "../src/recibos-staff.ts";

const base = { hasta: null, cantidad: null, clienta: "" };

test("recibo de pago: copia lo liquidado, aparta los adelantos y no nombra clientas", () => {
  const c = contenidoReciboPago({
    organizacion: "Sicurella", sede: "Centro", nombre: "Ana Pérez", desde: "2026-12-14", hasta: "2026-12-20", pagadoEl: "2026-12-21", medioPago: "EFECTIVO", total: 750000n,
    lineas: [
      { ...base, tipo: "SUELDO", monto: 500000n, fecha: "2026-12-14", hasta: "2026-12-20", cantidad: 7, servicio: "Sueldo" },
      { ...base, tipo: "HORAS", monto: 100000n, fecha: "2026-12-15", hasta: "2026-12-15", cantidad: 150, servicio: "Horas" },
      { ...base, tipo: "COMISION", monto: 300000n, fecha: "2026-12-16", servicio: "Semi", clienta: "Lucía P." },
      { ...base, tipo: "AJUSTE", monto: -100000n, fecha: "2026-12-10", servicio: "Kapping", clienta: "Marta G." },
      { ...base, tipo: "AJUSTE_MANUAL", monto: 50000n, fecha: "2026-12-20", servicio: "Premio", clienta: "Reemplazo del sábado" },
      { ...base, tipo: "ADELANTO", monto: -100000n, fecha: "2026-12-12", servicio: "Adelanto", clienta: "Alquiler" },
    ],
  });
  assert.deepEqual([c.generado, c.descontado, c.total, c.medioPago], ["850000", "-100000", "750000", "EFECTIVO"]);
  assert.deepEqual(c.lineas.map(l => `${l.concepto}: ${l.detalle}`), [
    "Sueldo: del 14/12/2026 al 20/12/2026", "Horas en el local: 15/12/2026 · 2 h 30 min", "Semi: 16/12/2026",
    "Kapping: 10/12/2026 · ajuste de lo ya liquidado", "Premio: Reemplazo del sábado",
  ]);
  assert.deepEqual(c.adelantos, [{ concepto: "Adelanto", detalle: "entregado el 12/12/2026", monto: "-100000" }]);
  assert.ok(!/Lucía|Marta/.test(JSON.stringify(c)));
});

test("recibo de pago en $0: los adelantos lo cubrieron, no hay medio", () => {
  const c = contenidoReciboPago({ organizacion: "S", sede: "C", nombre: "Ana", desde: "2026-12-14", hasta: "2026-12-20", pagadoEl: "2026-12-21", medioPago: "EFECTIVO", total: 0n,
    lineas: [{ ...base, tipo: "COMISION", monto: 100n, fecha: "2026-12-16", servicio: "Semi" }, { ...base, tipo: "ADELANTO", monto: -100n, fecha: "2026-12-12", servicio: "Adelanto" }] });
  assert.deepEqual([c.medioPago, c.total, c.generado], [null, "0", "100"]);
});

test("estado del recibo: un aviso no impide firmar y la firma lo cierra", () => {
  assert.equal(estadoRecibo({ firma: null, observaciones: [] }), "PENDIENTE");
  assert.equal(estadoRecibo({ firma: null, observaciones: [{}] }), "OBSERVADO");
  assert.equal(estadoRecibo({ firma: { tipo: "DIGITAL" }, observaciones: [{}] }), "FIRMADO");
  assert.equal(estadoRecibo({ firma: { tipo: "PAPEL" }, observaciones: [] }), "FIRMADO_PAPEL");
});

test("aviso: qué pasó y un comentario", () => {
  assert.deepEqual(validarObservacion({ tipo: "NO_RECIBIDO", comentario: "  No me  lo dieron " }), { tipo: "NO_RECIBIDO", comentario: "No me lo dieron" });
  assert.ok("error" in validarObservacion({ tipo: "OTRO", comentario: "No me lo dieron" }));
  assert.ok("error" in validarObservacion({ tipo: "NO_RECIBIDO", comentario: " " }));
  assert.ok("error" in validarObservacion({ tipo: "MONTO_NO_COINCIDE", comentario: "x".repeat(501) }));
});

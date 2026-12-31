import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { cancelableConfirmado, plazoCancelacion } from "@nailnet/contracts/publico";
import { reservaDeToken, tokenCancelacion, urlCancelacion } from "../src/enlace-cancelacion.ts";
import { repartirSaldo } from "../src/saldo-favor.ts";
import { llaveroDesde } from "../src/secretos.ts";
import { calcularVenta } from "../src/ventas.ts";

// Doc 68 · Cancelar desde el email y saldo a favor.

const clave = (v: number) => `v${v}:${randomBytes(32).toString("base64")}`;
const k1 = clave(1), k2 = clave(2);

test("el enlace identifica un solo turno, es siempre el mismo y no se puede inventar", () => {
  const llavero = llaveroDesde(k1, "v1"), id = randomUUID();
  const token = tokenCancelacion(llavero, id);
  assert.equal(token, tokenCancelacion(llavero, id), "reintentar el envío da el mismo enlace");
  assert.equal(reservaDeToken(llavero, token), id);
  const [v, , firma] = token.split(".");
  const otroId = tokenCancelacion(llavero, randomUUID()).split(".")[1];
  assert.equal(reservaDeToken(llavero, [v, otroId, firma].join(".")), null, "la firma de un turno no sirve para otro");
  for (const malo of [null, "", "x", token.slice(0, -1), `${token}a`, token.replace(/^v1/, "v9"), `v1.${"A".repeat(22)}.${"A".repeat(43)}`]) assert.equal(reservaDeToken(llavero, malo), null, String(malo));
  assert.equal(reservaDeToken(llaveroDesde(clave(1), "v1"), token), null, "otra clave");
  assert.equal(urlCancelacion("https://turnos.example", token), `https://turnos.example/cancelar#${token}`);
});

test("al rotar la clave, los enlaces ya enviados siguen sirviendo", () => {
  const id = randomUUID(), viejo = tokenCancelacion(llaveroDesde(k1, "v1"), id);
  const rotado = llaveroDesde(`${k1};${k2}`, "v2");
  assert.equal(reservaDeToken(rotado, viejo), id);
  assert.ok(tokenCancelacion(rotado, id).startsWith("v2."));
});

test("plazo: a 30 minutos se puede, a 29 no; en palabras", () => {
  const inicio = new Date("2099-10-13T15:00:00Z"), antes = (min: number) => new Date(inicio.getTime() - min * 60_000);
  assert.deepEqual([31, 30, 29].map(m => cancelableConfirmado(inicio, 30, antes(m))), [true, true, false]);
  assert.deepEqual([0, 1, 30, 60, 90, 1440].map(plazoCancelacion), ["hasta la hora del turno", "hasta 1 minuto antes", "hasta 30 minutos antes", "hasta 1 hora antes", "hasta 1 h 30 min antes", "hasta 24 horas antes"]);
});

test("el saldo se usa de la seña más vieja a la más nueva y nunca de más", () => {
  const c = [{ id: "a", disponible: 500n }, { id: "b", disponible: 0n }, { id: "c", disponible: 900n }];
  assert.deepEqual(repartirSaldo(c, 700n), [{ id: "a", monto: 500n }, { id: "c", monto: 200n }]);
  assert.deepEqual(repartirSaldo(c, 0n), []);
  assert.equal(repartirSaldo(c, 1401n), null);
  assert.equal(repartirSaldo(c, -1n), null);
});

test("venta: el saldo a favor va después de la seña, hasta cubrir el total", () => {
  const linea = [{ cantidad: 1000n, precioUnitario: 3_000_000n }];
  const t = calcularVenta(linea, 0n, 900_000n, 500_000n);
  assert.ok(!("error" in t));
  assert.deepEqual([t.total, t.saldoAFavor, t.aCobrar], [3_000_000n, 500_000n, 1_600_000n]);
  const sobra = calcularVenta(linea, 0n, 900_000n, 9_000_000n);
  assert.ok(!("error" in sobra));
  assert.deepEqual([sobra.saldoAFavor, sobra.aCobrar], [2_100_000n, 0n]);
  assert.ok("error" in calcularVenta(linea, 0n, 0n, -1n));
});

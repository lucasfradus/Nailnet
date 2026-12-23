import { test } from "node:test";
import assert from "node:assert/strict";
import { puestoAtiende, PUESTOS, validarLegajo } from "../src/personal.ts";

const HOY = "2026-12-22";

test("puestos: solo manicura, masajista y cosmetología atienden por defecto", () => {
  assert.deepEqual(PUESTOS.filter(puestoAtiende), ["MANICURA", "MASAJISTA", "COSMETOLOGA"]);
});

test("legajo: todo opcional, y lo cargado se normaliza", () => {
  const vacio = validarLegajo({}, HOY);
  assert.ok("legajo" in vacio && Object.values(vacio.legajo).every(x => x === null));
  const r = validarLegajo({ dni: "30123456", cuil: "27301234568", telefono: "11 5555-0000", email: " Ana@Mail.com ", cuenta: "ana.uñas" }, HOY);
  assert.ok("error" in r, "el alias no admite ñ");
  const ok = validarLegajo({ dni: "30123456", cuil: "27301234568", telefono: "11 5555-0000", email: " Ana@Mail.com ", cuenta: "ana.manos", ingreso: "2026-01-05", vinculo: "MONOTRIBUTO" }, HOY);
  assert.ok("legajo" in ok);
  assert.deepEqual([ok.legajo.dni, ok.legajo.cuil, ok.legajo.telefono, ok.legajo.email, ok.legajo.cuenta, ok.legajo.ingreso, ok.legajo.vinculo],
    ["30.123.456", "27-30123456-8", "1155550000", "ana@mail.com", "ANA.MANOS", "2026-01-05", "MONOTRIBUTO"]);
});

test("legajo: rechaza lo mal cargado", () => {
  const casos: [Record<string, string>, RegExp][] = [
    [{ dni: "123" }, /DNI/], [{ cuil: "27301234567" }, /CUIL no es válido/], [{ dni: "31123456", cuil: "27301234568" }, /no corresponde/],
    [{ telefono: "123" }, /Teléfono inválido/], [{ emergenciaTelefono: "abc" }, /emergencia/], [{ email: "ana" }, /Email/], [{ fechaNacimiento: "2027-01-01" }, /nacimiento/],
    [{ ingreso: "2026-02-30" }, /ingreso/], [{ ingreso: "2026-02-01", egreso: "2026-01-01" }, /anterior/], [{ vinculo: "X" }, /vínculo/], [{ cuenta: "123" }, /CBU/],
  ];
  for (const [d, error] of casos) { const r = validarLegajo(d, HOY); assert.ok("error" in r && error.test(r.error), JSON.stringify([d, r])); }
});

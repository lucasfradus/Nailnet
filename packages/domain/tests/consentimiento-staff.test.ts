import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BYTES_FIRMA, PREFIJO_FIRMA, validarFirmaDibujada, validarTextoConsentimientoStaff } from "../src/consentimiento-staff.ts";

const CABECERA = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (largo: number) => { const b = Buffer.alloc(largo, 7); Buffer.from(CABECERA).copy(b); return PREFIJO_FIRMA + b.toString("base64"); };

test("firma dibujada: PNG en data URL, ni vacía ni enorme", () => {
  const ok = validarFirmaDibujada(png(5000));
  assert.ok("png" in ok);
  assert.equal(ok.png.length, 5000);
  assert.deepEqual(validarFirmaDibujada(""), { error: "Falta la firma" });
  assert.deepEqual(validarFirmaDibujada("data:image/jpeg;base64,/9j/"), { error: "Falta la firma" });
  assert.deepEqual(validarFirmaDibujada(png(200)), { error: "Firmá en el recuadro antes de aceptar" });
  assert.deepEqual(validarFirmaDibujada(png(MAX_BYTES_FIRMA + 10)), { error: "La firma es demasiado grande" });
  assert.deepEqual(validarFirmaDibujada(PREFIJO_FIRMA + Buffer.alloc(5000, 1).toString("base64")), { error: "La firma no es una imagen válida" });
  assert.deepEqual(validarFirmaDibujada(PREFIJO_FIRMA + "no es base64!"), { error: "La firma no es una imagen válida" });
});

test("texto del consentimiento del staff", () => {
  assert.deepEqual(validarTextoConsentimientoStaff({ titulo: "  Compromiso   de confidencialidad ", texto: "\r\nTexto largo del compromiso.\r\nSegunda línea.  " }),
    { titulo: "Compromiso de confidencialidad", texto: "Texto largo del compromiso.\nSegunda línea." });
  assert.ok("error" in validarTextoConsentimientoStaff({ titulo: "", texto: "x".repeat(30) }));
  assert.ok("error" in validarTextoConsentimientoStaff({ titulo: "T", texto: "corto" }));
  assert.ok("error" in validarTextoConsentimientoStaff({ titulo: "x".repeat(121), texto: "x".repeat(30) }));
});

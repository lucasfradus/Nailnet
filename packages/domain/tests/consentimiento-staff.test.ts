import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BYTES_FIRMA, PREFIJO_FIRMA, camposDelTexto, cbuValido, completarTexto, cuitValido, validarDatosFirmante, validarFirmaDibujada,
  validarTextoConsentimientoStaff,
} from "../src/consentimiento-staff.ts";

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

test("datos de quien firma: marcadores del texto (doc 53)", () => {
  const texto = "Entre el Centro y {{nombre}}, DNI {{dni}}, CUIT {{ cuit }}, con domicilio en {{domicilio}}. Fecha: {{fecha}}. {{nombre}}";
  assert.deepEqual(camposDelTexto(texto), ["nombre", "dni", "cuit", "domicilio"]);
  assert.deepEqual(camposDelTexto("Sin marcadores, como la versión 1."), []);
  assert.equal(completarTexto("A {{nombre}} B {{fecha}} C {{dni}}", { nombre: "Ana Pérez" }, "21/12/2026"), "A Ana Pérez B 21/12/2026 C ……");
  assert.deepEqual(validarTextoConsentimientoStaff({ titulo: "Acuerdo", texto: "Texto con {{dnni}} mal escrito y {{fecha}}." }),
    { error: "El texto tiene marcadores que no existen: {{dnni}}" });
  assert.ok("texto" in validarTextoConsentimientoStaff({ titulo: "Acuerdo", texto: "Texto con {{dni}} y {{fecha}} bien escritos." }));
});

test("datos de quien firma: validación y formato", () => {
  assert.ok(cuitValido("27-30123456-8"));
  assert.ok(!cuitValido("27-30123456-7"));
  assert.ok(cbuValido("0140999800000123456784"));
  assert.ok(!cbuValido("0140999800000123456785"));
  const campos = ["nombre", "dni", "cuit", "domicilio", "condicion_fiscal", "cuenta"] as const;
  const ok = validarDatosFirmante(campos, {
    nombre: "  Ana   Pérez ", dni: "30123456", cuit: "27301234568", domicilio: "Av. Siempreviva 742, Pilar",
    condicion_fiscal: "Monotributista", cuenta: "ana.perez.mp", otro: "se descarta",
  });
  assert.deepEqual(ok, { datos: {
    nombre: "Ana Pérez", dni: "30.123.456", cuit: "27-30123456-8", domicilio: "Av. Siempreviva 742, Pilar",
    condicion_fiscal: "Monotributista", cuenta: "ANA.PEREZ.MP",
  } });
  // Solo se piden los campos del texto.
  assert.deepEqual(validarDatosFirmante(["dni"], { dni: "7.123.456", cuit: "basura" }), { datos: { dni: "7.123.456" } });
  assert.deepEqual(validarDatosFirmante(["dni"], {}), { error: "Completá: DNI" });
  assert.deepEqual(validarDatosFirmante(["nombre"], { nombre: "Ana" }), { error: "Escribí tu nombre y apellido completos" });
  assert.deepEqual(validarDatosFirmante(["dni"], { dni: "123" }), { error: "El DNI tiene que tener 7 u 8 números" });
  assert.deepEqual(validarDatosFirmante(["cuit"], { cuit: "27301234567" }), { error: "El CUIT o CUIL no es válido: revisá los 11 números" });
  assert.deepEqual(validarDatosFirmante(["dni", "cuit"], { dni: "30123457", cuit: "27301234568" }), { error: "El CUIT no corresponde a ese DNI" });
  assert.deepEqual(validarDatosFirmante(["condicion_fiscal"], { condicion_fiscal: "Otra" }), { error: "Elegí tu condición fiscal" });
  assert.deepEqual(validarDatosFirmante(["cuenta"], { cuenta: "0140 9998 0000 0123 4567 84" }), { datos: { cuenta: "0140999800000123456784" } });
  assert.ok("error" in validarDatosFirmante(["cuenta"], { cuenta: "0140999800000123456785" }));
  assert.ok("error" in validarDatosFirmante(["cuenta"], { cuenta: "ab" }));
});

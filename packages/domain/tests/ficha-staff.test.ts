import { test } from "node:test";
import assert from "node:assert/strict";
import { camposServicios, filtrarCategorias, pendientesFicha, porcentajeInvalido, resumenCategoria, type EstadoFicha } from "../src/ficha-staff.ts";

const s = (id: string, nombre: string) => ({ id, nombre });
const manos = { id: "m", nombre: "Manos", servicios: [s("semi", "Esmaltado semipermanente"), s("kap", "Kapping gel"), s("ret", "Retiro")] };
const depi = { id: "d", nombre: "Depilación", servicios: [s("pier", "Piernas"), s("axi", "Axilas")] };
const categorias = [manos, depi];
const habilitados = new Set(["semi", "kap", "axi"]);
const porcentajes = { "categoria:m": "40", "servicio:kap": "50", "servicio:pier": " 12,5 ", "servicio:ret": "" };

test("lo que se guarda no depende de lo que se ve: con cualquier filtro viaja todo", () => {
  const esperado = {
    vistos: ["categoria:m", "servicio:semi", "servicio:kap", "servicio:ret", "categoria:d", "servicio:pier", "servicio:axi"],
    servicioIds: ["semi", "kap", "axi"],
    // Piernas no está habilitado y conserva su %.
    reglas: [{ objetivo: "categoria:m", porcentaje: "40" }, { objetivo: "servicio:kap", porcentaje: "50" }, { objetivo: "servicio:pier", porcentaje: "12,5" }],
  };
  assert.deepEqual(camposServicios(categorias, habilitados, porcentajes), esperado);
  filtrarCategorias(categorias, { busqueda: "axilas", soloHabilitados: habilitados }, porcentajes);
  assert.deepEqual(camposServicios(categorias, habilitados, porcentajes), esperado, "filtrar no toca las categorías");
});

test("resumen de una categoría cerrada", () => {
  assert.deepEqual(resumenCategoria(manos, habilitados, porcentajes), { habilitados: 2, total: 3, porcentaje: "40", propios: 1 });
  assert.deepEqual(resumenCategoria(depi, new Set(), {}), { habilitados: 0, total: 2, porcentaje: null, propios: 0 });
});

test("buscador y «Solo habilitados»", () => {
  const ver = (busqueda: string, solo = false, pct = {}) => filtrarCategorias(categorias, { busqueda, soloHabilitados: solo ? habilitados : null }, pct).map(c => [c.id, ...c.servicios.map(x => x.id)]);
  assert.deepEqual(ver(""), [["m", "semi", "kap", "ret"], ["d", "pier", "axi"]]);
  assert.deepEqual(ver("GEL kapp"), [["m", "kap"]]);
  assert.deepEqual(ver("depilacion"), [["d", "pier", "axi"]], "por categoría, sin acentos");
  assert.deepEqual(ver("", true), [["m", "semi", "kap"], ["d", "axi"]]);
  assert.deepEqual(ver("depilacion", true), [["d", "axi"]]);
  assert.deepEqual(ver("nada"), []);
  assert.deepEqual(ver("kapping", false, { "servicio:pier": "150" }), [["m", "kap"], ["d", "pier"]], "un % inválido no queda escondido");
});

test("% inválido: vacío vale, fuera de rango no", () => {
  assert.deepEqual(["", undefined, "30", "27,5", "0", "150", "abc", "30,"].map(porcentajeInvalido), [false, false, false, false, true, true, true, true]);
});

test("qué falta completar en la ficha", () => {
  const completa: EstadoFicha = { activo: true, atiendeTurnos: true, puesto: "MANICURA", conFoto: true, servicios: 3, reglasComision: 1, legajo: { dni: "30.123.456", sugeridos: 0, fotosDni: 2 }, sedes: [{ nombre: "Centro", conJornada: true, conModalidad: false }], faltaFirmar: false };
  const textos = (x: Partial<EstadoFicha>) => pendientesFicha({ ...completa, ...x }).map(p => `${p.pestana}: ${p.texto}`);
  assert.deepEqual(textos({}), []);
  assert.deepEqual(textos({ puesto: null, conFoto: false, servicios: 0, reglasComision: 0, legajo: { dni: null, sugeridos: 0, fotosDni: 0 }, sedes: [{ nombre: "Centro", conJornada: false, conModalidad: false }], faltaFirmar: true }), [
    "datos: Definir el puesto", "datos: Subir la foto para el portal", "datos: Cargar el DNI en el legajo", "datos: Faltan las fotos del DNI", "jornada: Cargar la jornada en Centro",
    "servicios: Habilitar los servicios que hace", "servicios: Definir cómo cobra en Centro", "pagos: Todavía no firmó el consentimiento"]);
  assert.deepEqual(textos({ atiendeTurnos: false, conFoto: false, servicios: 0, sedes: [{ nombre: "Centro", conJornada: false, conModalidad: false }] }), ["pagos: Definir cómo cobra en Centro"], "limpieza: ni foto, ni servicios, ni jornada");
  assert.deepEqual(textos({ reglasComision: 0, sedes: [{ nombre: "Centro", conJornada: true, conModalidad: true }] }), [], "a sueldo no necesita comisión");
  assert.deepEqual(textos({ legajo: null, sedes: [{ nombre: "Centro", conJornada: true, conModalidad: null }], reglasComision: 0 }), [], "lo que no se ve no se avisa");
  assert.deepEqual(textos({ activo: false, puesto: null }), []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import type { ServicioPublico } from "@nailnet/contracts/publico";
import { buscarServicios, empezarPack, packDe, precioTotal, conFiltro, conjuncionY, filtrosRapidos, mejorPrecio, itemsDe, leerEntrada, ordenSecuencia, pasoVisible, quitarServicio, senaTotal, sumarServicio, terminosVisibles, type Seleccion } from "../src/navegacion.ts";

// Carrito del portal (doc 45): lógica pura de la selección, sin React.

const servicio = (id: string, nombre: string, categoria = "Manos", extra: Partial<ServicioPublico> = {}) =>
  ({ id, nombre, categoria, descripcion: null, duracionMinutos: 60, precio: "20000", sena: "5000", imagenUrl: null, simultaneos: [], preguntas: [], ...extra }) as unknown as ServicioPublico;
const manos = servicio("s1", "Semipermanente en manos", "Uñas", { descripcion: "Esmaltado que dura" });
const pies = servicio("s2", "Pedicuría", "Pies", { sena: "3000" });
const cejas = servicio("s3", "Perfilado de cejas", "Cejas");
const sede = { id: "sede" } as Seleccion["sede"];

test("buscador: sin tildes ni mayúsculas, por nombre, categoría o descripción, todas las palabras", () => {
  const lista = [manos, pies, cejas];
  assert.deepEqual(buscarServicios(lista, "  ").map(s => s.id), ["s1", "s2", "s3"], "sin consulta, todo");
  assert.deepEqual(buscarServicios(lista, "UNAS").map(s => s.id), ["s1"], "categoría, sin tilde");
  assert.deepEqual(buscarServicios(lista, "pedicuria").map(s => s.id), ["s2"]);
  assert.deepEqual(buscarServicios(lista, "esmaltado dura").map(s => s.id), ["s1"], "descripción, todas las palabras");
  assert.deepEqual(buscarServicios(lista, "cejas manos").map(s => s.id), [], "cada palabra tiene que estar");
});

test("sumar y quitar servicios: en orden, sin repetir, y el horario elegido se descarta", () => {
  const turno = { inicio: "x", fin: "y", items: [] };
  let sel: Seleccion = { sede, items: [{ servicio: manos, profesional: null }], turno };
  sel = sumarServicio(sel, pies);
  assert.deepEqual(sel.items!.map(i => i.servicio.id), ["s1", "s2"]);
  assert.equal(sel.turno, undefined);
  assert.equal(sel.items![1]!.profesional, undefined, "el nuevo todavía no tiene profesional");
  assert.equal(sumarServicio(sel, pies), sel, "si ya está, no cambia nada");
  assert.deepEqual(quitarServicio(sel, "s1").items!.map(i => i.servicio.id), ["s2"]);
  assert.equal(senaTotal(sel.items!), "8000", "una sola seña por el total");
});

test("pasos: con un servicio sin profesional se queda en profesional; sin servicios, vuelve al de servicios", () => {
  const sel: Seleccion = { sede, items: [{ servicio: manos, profesional: null }, { servicio: pies }] };
  assert.equal(pasoVisible("horario", sel, "sede"), "profesional");
  assert.equal(pasoVisible("horario", { ...sel, items: [] }, "sede"), "servicio");
  assert.equal(pasoVisible("horario", { ...sel, items: sel.items!.map(i => ({ ...i, profesional: null })) }, "sede"), "horario");
});

test("pedido al servidor: en orden, sin conAnterior, «cualquiera» sin profesional", () => {
  const ana = { id: "p1", nombre: "Ana", fotoUrl: null };
  assert.deepEqual(itemsDe([{ servicio: manos, profesional: ana }, { servicio: pies, profesional: null }]), [
    { servicioId: "s1", profesionalId: "p1" }, { servicioId: "s2", profesionalId: null },
  ]);
});

test("secuencia: por hora de inicio, marcando lo que va a la vez", () => {
  const items = [
    { servicio: "Manos", inicio: "2099-11-17T13:00:00.000Z" },
    { servicio: "Cejas", inicio: "2099-11-17T14:00:00.000Z" },
    { servicio: "Pies", inicio: "2099-11-17T13:00:00.000Z" },
  ];
  assert.deepEqual(ordenSecuencia({ items }).map(i => [i.servicio, i.aLaVez]), [["Manos", true], ["Pies", true], ["Cejas", false]]);
  assert.equal(conjuncionY(["Manos", "Cejas", "Pies"]), "Manos, Cejas y Pies");
});

test("historial: una entrada guardada antes del carrito se pasa a la forma nueva", () => {
  const ana = { id: "p1", nombre: "Ana", fotoUrl: null };
  const vieja = { "nailnet.paso": { paso: "horario", sel: { sede, servicio: manos, profesional: ana, aLaVez: { servicio: pies, profesional: null } } } };
  const e = leerEntrada(vieja)!;
  assert.equal(e.paso, "horario");
  assert.deepEqual(e.sel.items!.map(i => [i.servicio.id, i.profesional?.id ?? null]), [["s1", "p1"], ["s2", null]]);
  assert.equal("servicio" in e.sel, false);
  assert.equal(leerEntrada({ "nailnet.paso": { paso: "nada", sel: {} } }), null);
});

test("filtros rápidos: palabras repetidas en 3 o más servicios, sin las que están en casi todos", () => {
  const nombres = ["Belleza de Manos", "Belleza de Pies", "Esmaltado Semi Permanente Manos", "Esmaltado Semi Permanente Pies",
    "Retirado de Manos Semi", "Pedicuria + Semi Permanente", "Kapping Acrigel", "Kapping Baby Boomer", "Kapping de Nivelación", "Uñas Esculpidas en Pies"];
  const lista = nombres.map((n, i) => servicio(`n${i}`, n, "Nails"));
  assert.deepEqual(filtrosRapidos(lista), ["Semi", "Kapping", "Manos", "Pies"], "de más a menos servicios; «de» no cuenta; «Permanente» ya está en «Semi»");
  assert.deepEqual(conFiltro(lista, "semi").map(s => s.nombre), ["Esmaltado Semi Permanente Manos", "Esmaltado Semi Permanente Pies", "Retirado de Manos Semi", "Pedicuria + Semi Permanente"], "palabra entera, sin mayúsculas");
  assert.deepEqual(filtrosRapidos(lista.slice(0, 9)), [], "categoría corta: sin filtros");
  const masajes = Array.from({ length: 10 }, (_, i) => servicio(`m${i}`, i < 8 ? `Masaje ${i}` : `Reflexología ${i}`));
  assert.ok(!filtrosRapidos(masajes).includes("Masaje"), "una palabra que está en casi todos no filtra nada");
});

test("mejor precio: el medio con descuento más barato, solo si baja el de lista", () => {
  const conMedios = servicio("p", "Belleza de Manos", "Nails", { precio: "36250", preciosMedio: [{ precio: "30000", medios: ["Débito"] }, { precio: "29000", medios: ["Efectivo", "Transferencia"] }] } as Partial<ServicioPublico>);
  assert.deepEqual(mejorPrecio(conMedios), { precio: "29000", medios: ["Efectivo", "Transferencia"] });
  assert.equal(mejorPrecio(servicio("q", "Sin medios")), null);
  assert.equal(mejorPrecio(servicio("r", "Recargo", "x", { precio: "100", preciosMedio: [{ precio: "110", medios: ["Crédito"] }] } as Partial<ServicioPublico>)), null);
});

test("el aviso de Meta se lee al final de los términos de la reserva, y nunca se pierde", () => {
  const t = (clave: string) => ({ clave, version: 1, titulo: clave, texto: `texto ${clave}` });
  assert.deepEqual(terminosVisibles([t("cancelaciones"), t("publicidad-meta"), t("terminos-reserva")]), [
    { clave: "cancelaciones", titulo: "cancelaciones", parrafos: ["texto cancelaciones"] },
    { clave: "terminos-reserva", titulo: "terminos-reserva", parrafos: ["texto terminos-reserva", "texto publicidad-meta"] },
  ]);
  assert.deepEqual(terminosVisibles([t("publicidad-meta")]).map(x => x.parrafos), [["texto publicidad-meta"]]);
  assert.deepEqual(terminosVisibles([]), []);
});

test("el primer turno de un pack va solo, sin seña y con el precio del pack (doc 69)", () => {
  const masaje = servicio("masaje", "Masaje", "Corporales", { precio: "75000.00", sena: "22500.00", simultaneos: ["otro"] });
  const pack = { id: "p1", nombre: "Masajes 4 + 1", servicioId: "masaje", sesiones: "4 + 1", total: 5, precio: "300000.00", preciosMedio: [], vigenciaDias: 90 };
  const sel = empezarPack({ items: [{ servicio: manos }] }, pack, masaje);
  assert.equal(sel.items!.length, 1);
  assert.deepEqual([senaTotal(sel.items!), precioTotal(sel.items!), packDe(sel.items!)?.id], ["0", "300000", "p1"]);
  assert.deepEqual(itemsDe(sel.items!), [{ servicioId: "masaje", profesionalId: null }]);
  assert.equal(empezarPack(sel, pack, masaje), sel, "volver a tocarlo no pierde lo elegido");
  // Elegir un servicio suelto reemplaza al pack, aunque sea el mismo servicio.
  assert.deepEqual(sumarServicio(sel, masaje).items, [{ servicio: masaje }]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { numeroLibre, problemaDeFecha, resumenPack, textoSesiones, validarPack, vencePack, type SesionDePack } from "../src/packs.ts";

const pack = { sesionesPagas: 4, sesionesBonificadas: 1, vigenciaDias: 60 };
const s = (numero: number, dia: string, estado: SesionDePack["estado"] = "USADA"): SesionDePack => ({ numero, dia, estado });

test("pack 4 + 1: cinco sesiones y ninguna más", () => {
  assert.equal(textoSesiones(pack), "4 + 1");
  assert.equal(textoSesiones({ sesionesPagas: 6, sesionesBonificadas: 0 }), "6 sesiones");
  const usadas = [1, 2, 3, 4, 5].map(n => s(n, `2027-01-0${n}`));
  assert.equal(numeroLibre(pack, usadas.slice(0, 4)), 5);
  assert.equal(numeroLibre(pack, usadas), null);
  assert.equal(numeroLibre(pack, [s(1, "2027-01-01"), s(2, "2027-01-02", "LIBERADA"), s(3, "2027-01-03")]), 2, "una liberada vuelve al pack");
  assert.equal(numeroLibre(pack, [...usadas.slice(0, 4), s(5, "2027-01-09", "PERDIDA")]), null, "la perdida no vuelve");
});

test("la vigencia corre desde el primer turno", () => {
  assert.equal(vencePack(pack, []), null, "sin turnos no corre");
  assert.equal(vencePack(pack, [s(2, "2027-01-20"), s(1, "2027-01-10")]), "2027-03-11");
  assert.equal(vencePack(pack, [s(1, "2027-01-10", "LIBERADA"), s(2, "2027-01-20", "RESERVADA")]), "2027-03-21", "una cancelada a tiempo no la arranca");
  assert.equal(problemaDeFecha(pack, [s(1, "2027-01-10")], "2027-03-11"), null, "el último día vale");
  assert.match(problemaDeFecha(pack, [s(1, "2027-01-10")], "2027-03-12")!, /vence el 11\/03\/2027/);
  assert.match(problemaDeFecha(pack, [s(1, "2027-03-10")], "2027-01-02")!, /antes de otro turno/, "adelantar el primero no puede dejar afuera a los demás");
});

test("estado y cuentas del pack", () => {
  const p = { ...pack, pagado: true, anulado: false };
  assert.deepEqual(resumenPack(p, [s(1, "2027-01-10"), s(2, "2027-01-15", "PERDIDA"), s(3, "2027-01-20", "RESERVADA")], "2027-01-16"),
    { total: 5, usadas: 1, perdidas: 1, reservadas: 1, disponibles: 2, vencidas: 0, vence: "2027-03-11", estado: "VIGENTE" });
  const vencido = resumenPack(p, [s(1, "2027-01-10")], "2027-03-12");
  assert.deepEqual([vencido.estado, vencido.disponibles, vencido.vencidas], ["VENCIDO", 0, 4]);
  assert.equal(resumenPack(p, [1, 2, 3, 4, 5].map(n => s(n, "2027-01-10")), "2027-06-01").estado, "TERMINADO");
  assert.equal(resumenPack({ ...p, pagado: false }, [], "2027-01-01").estado, "SIN_PAGAR");
  assert.equal(resumenPack({ ...p, anulado: true }, [], "2027-01-01").estado, "ANULADO");
});

test("datos del pack: todo configurable, comisiones opcionales", () => {
  const d = { nombre: " Masajes  4 + 1 ", servicioId: "x", sesionesPagas: "4", sesionesBonificadas: "1", precio: "300000", vigenciaDias: "60", comisionSesion: "5", comisionVenta: "", reservableOnline: true, activo: true };
  const r = validarPack(d);
  assert.ok("datos" in r);
  assert.deepEqual([r.datos.nombre, r.datos.precio, r.datos.comisionSesion, r.datos.comisionVenta], ["Masajes 4 + 1", 30_000_000n, 500n, null]);
  for (const [cambio, error] of [[{ nombre: " " }, /nombre/], [{ servicioId: "" }, /servicio/], [{ sesionesPagas: "0" }, /pagas/], [{ sesionesBonificadas: "-1" }, /bonificadas/], [{ precio: "0" }, /precio/], [{ vigenciaDias: "1,5" }, /vigencia/], [{ comisionVenta: "101" }, /comisiones/], [{ comisionSesion: "0" }, /comisiones/]] as const) {
    const e = validarPack({ ...d, ...cambio });
    assert.ok("error" in e && error.test(e.error), JSON.stringify(cambio));
  }
});

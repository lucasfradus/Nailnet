import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { misAdelantos, responderAdelanto } from "../src/adelantos.ts";
import { cargarLiquidacion, miSaldo, propuestaLiquidacion } from "../src/liquidaciones.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { aprobarSolicitudAdelanto, avisosAdelantos, bandejaAdelantos, cancelarSolicitudAdelanto, misSolicitudesAdelanto, pagarSolicitudAdelanto, personasParaAdelanto, rechazarSolicitudAdelanto, solicitarAdelanto } from "../src/solicitudes-adelanto.ts";
import { guardarModalidad } from "../src/sueldos.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const $ = (pesos: number) => BigInt(pesos) * 100n;

test("pedidos de adelanto y saldo a cobrar (doc 55)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, STAFF = a.profesional.id, centro = a.centro.id;
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Pérez" })).id;
    const limpieza = (await crearProfesional(db, M, O, centro, { nombre: "Laura", apellido: "Limpia" })).id;
    await db.profesional.update({ where: { id: ana }, data: { usuarioId: STAFF } });
    const hoy = aLocal(new Date(), TZ).fecha, dia = Number(hoy.slice(8)), mes = hoy.slice(0, 8);
    const diasDelMes = new Date(Date.UTC(Number(hoy.slice(0, 4)), Number(hoy.slice(5, 7)), 0)).getUTCDate();

    let pedido = "";
    await t.test("lo pide el staff desde su usuario, uno por vez", async () => {
      await assert.rejects(solicitarAdelanto(db, R, O, { sedeId: centro, monto: "5000" }), AccesoDenegado, "recepción no tiene ficha");
      await assert.rejects(solicitarAdelanto(db, STAFF, O, { sedeId: centro, monto: "0" }), /Monto inválido/);
      await assert.rejects(solicitarAdelanto(db, STAFF, O, { sedeId: a.norte.id, monto: "5000" }), /No trabajás en esa sede/);
      await assert.rejects(solicitarAdelanto(db, STAFF, O, { sedeId: centro, profesionalId: limpieza, monto: "5000" }), AccesoDenegado, "no pide por otra persona");
      const dobles = await Promise.allSettled([1, 2].map(() => solicitarAdelanto(db, STAFF, O, { sedeId: centro, monto: "5000", motivo: " para el  alquiler " })));
      assert.deepEqual(dobles.map(d => d.status).sort(), ["fulfilled", "rejected"], "un doble clic no pide dos veces");
      const m = (await misSolicitudesAdelanto(db, STAFF, O))!;
      assert.deepEqual(m.abiertas.map(s => [s.monto, s.motivo, s.estado, s.cargadaPorOtro]), [[$(5000), "para el alquiler", "PENDIENTE", false]]);
      assert.deepEqual(m.sedesLibres, []);
      pedido = m.abiertas[0]!.id;
      assert.equal(await db.adelanto.count({ where: { profesionalId: ana } }), 0, "pedir no entrega nada");
    });

    await t.test("la administración lo ve esperando aprobación, pero ni aprueba ni paga; aprueba el dueño", async () => {
      const b = (await bandejaAdelantos(db, ADM, O, { sedeId: centro }))!;
      assert.deepEqual(b.porAprobar.map(s => [s.id, s.puedeResolver, s.puedeCancelar]), [[pedido, false, false]]);
      assert.deepEqual(await avisosAdelantos(db, ADM, O), { porAprobar: 1, porPagar: 0, aprueba: false });
      assert.equal(await bandejaAdelantos(db, R, O), null, "recepción");
      assert.equal(await avisosAdelantos(db, STAFF, O), null, "el staff");
      await assert.rejects(bandejaAdelantos(db, ADM, O, { sedeId: a.norte.id }), AccesoDenegado);
      await assert.rejects(aprobarSolicitudAdelanto(db, ADM, O, pedido), AccesoDenegado);
      await assert.rejects(rechazarSolicitudAdelanto(db, ADM, O, pedido, "No corresponde"), AccesoDenegado);
      await assert.rejects(pagarSolicitudAdelanto(db, ADM, O, pedido, { medioPago: "TRANSFERENCIA" }), /falta que el dueño lo apruebe/);
      assert.equal((await bandejaAdelantos(db, F, O))!.porAprobar[0]!.puedeResolver, true);
      await aprobarSolicitudAdelanto(db, F, O, pedido);
      await assert.rejects(aprobarSolicitudAdelanto(db, F, O, pedido), /ya está aprobado/);
      assert.deepEqual((await bandejaAdelantos(db, ADM, O))!.porPagar.map(s => s.id), [pedido]);
    });

    await t.test("la administración paga: nace el adelanto con su gasto y el staff lo confirma", async () => {
      await assert.rejects(pagarSolicitudAdelanto(db, STAFF, O, pedido, { medioPago: "TRANSFERENCIA" }), AccesoDenegado);
      await assert.rejects(pagarSolicitudAdelanto(db, ADM, O, pedido, { medioPago: "EFECTIVO", desdeCaja: true }), /caja de la sede está cerrada/, "sin caja no se paga nada");
      assert.equal((await db.solicitudAdelanto.findUniqueOrThrow({ where: { id: pedido } })).estado, "APROBADA");
      const pagos = await Promise.allSettled([1, 2].map(() => pagarSolicitudAdelanto(db, ADM, O, pedido, { medioPago: "TRANSFERENCIA" })));
      assert.deepEqual(pagos.map(p => p.status).sort(), ["fulfilled", "rejected"], "no se paga dos veces");
      const ad = await db.adelanto.findFirstOrThrow({ where: { profesionalId: ana }, include: { gasto: true, solicitud: true } });
      assert.deepEqual([ad.estado, ad.monto.toFixed(2), ad.gasto.monto.toFixed(2), ad.gasto.descripcion, ad.solicitud?.estado], ["PENDIENTE", "5000.00", "5000.00", "Adelanto a Ana Pérez · para el alquiler", "PAGADA"]);
      await assert.rejects(rechazarSolicitudAdelanto(db, F, O, pedido, "Tarde"), /ya está pagado/);
      await assert.rejects(cancelarSolicitudAdelanto(db, STAFF, O, pedido), /ya está pagado/);
      assert.equal((await misAdelantos(db, STAFF, O))!.porConfirmar, 1);
      await responderAdelanto(db, STAFF, O, ad.id, true);
    });

    await t.test("por quien no tiene acceso lo carga la administración, igual con aprobación; queda confirmado al pagar", async () => {
      const personas = async () => (await personasParaAdelanto(db, ADM, O, centro)).map(p => [p.nombre, p.conUsuario]);
      assert.deepEqual(await personas(), [["Ana Pérez", true], ["Laura Limpia", false]]);
      assert.deepEqual(await personasParaAdelanto(db, R, O, centro), [], "recepción");
      const { id } = await solicitarAdelanto(db, ADM, O, { sedeId: centro, profesionalId: limpieza, monto: "3000" });
      assert.deepEqual(await personas(), [["Ana Pérez", true]], "con un pedido abierto no se ofrece otro");
      await assert.rejects(pagarSolicitudAdelanto(db, ADM, O, id, { medioPago: "TRANSFERENCIA" }), /falta que el dueño/);
      const b = (await bandejaAdelantos(db, ADM, O))!.porAprobar[0]!;
      assert.deepEqual([b.cargadaPorOtro, b.profesional.conUsuario, b.puedeCancelar], [true, false, true]);
      await aprobarSolicitudAdelanto(db, M, O, id);
      assert.equal((await pagarSolicitudAdelanto(db, ADM, O, id, { medioPago: "TRANSFERENCIA" })).confirmado, true);
      const p = await propuestaLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: limpieza, desde: hoy, hasta: hoy, ajusteMonto: "4000", ajusteMotivo: "Limpieza del día" });
      assert.deepEqual([p.generado, p.adelantos.descontado, p.total], [$(4000), $(3000), $(1000)], "se descuenta aunque nadie lo confirme");
    });

    await t.test("rechazar (también uno aprobado) con motivo a la vista, y cancelar el propio", async () => {
      const uno = (await solicitarAdelanto(db, STAFF, O, { sedeId: centro, monto: "9000" })).id;
      await assert.rejects(rechazarSolicitudAdelanto(db, F, O, uno, "x"), /motivo/);
      await aprobarSolicitudAdelanto(db, F, O, uno);
      await rechazarSolicitudAdelanto(db, F, O, uno, "Lo vemos la semana que viene");
      const dos = (await solicitarAdelanto(db, STAFF, O, { sedeId: centro, monto: "2000" })).id;
      await assert.rejects(cancelarSolicitudAdelanto(db, ADM, O, dos), AccesoDenegado, "la administración no cancela el de otra persona");
      await cancelarSolicitudAdelanto(db, STAFF, O, dos);
      const m = (await misSolicitudesAdelanto(db, STAFF, O))!;
      assert.deepEqual([m.abiertas.length, m.cerradas.map(s => [s.estado, s.motivoRechazo])], [0, [["CANCELADA", null], ["RECHAZADA", "Lo vemos la semana que viene"]]]);
      assert.equal(m.sedesLibres.length, 1, "ya puede pedir otro");
    });

    await t.test("saldo: lo generado hasta hoy menos los adelantos; lo liquidado sin pagar, aparte", async () => {
      assert.equal(await miSaldo(db, ADM, O), null, "sin ficha");
      await guardarModalidad(db, F, O, { sedeId: centro, profesionalId: ana, tipo: "SUELDO", sueldoMensual: String(diasDelMes * 10_000), desde: `${mes}01` });
      let s = (await miSaldo(db, STAFF, O))!;
      const generado = $(dia * 10_000);
      assert.deepEqual([s.porSede[0]!.desde, s.porSede[0]!.sueldo, s.porSede[0]!.porDescontar, s.aCobrar], [`${mes}01`, generado, $(5000), generado - $(5000)]);
      const b = await solicitarAdelanto(db, STAFF, O, { sedeId: centro, monto: "1000" });
      assert.equal((await bandejaAdelantos(db, F, O))!.porAprobar.find(x => x.id === b.id)!.saldo.aCobrar, generado - $(5000), "el dueño decide con el saldo a la vista");
      const liq = await cargarLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: ana, desde: `${mes}01`, hasta: hoy });
      s = (await miSaldo(db, STAFF, O))!;
      assert.deepEqual([s.aCobrar, s.enLiquidacion, s.porSede[0]!.sueldo, s.porSede[0]!.porDescontar], [0n, generado - $(5000), 0n, 0n], "lo liquidado no se cuenta dos veces");
      assert.equal(liq.total, (Number(generado - $(5000)) / 100).toFixed(2));
    });

    await t.test("la base protege los pedidos", async () => {
      await assert.rejects(db.solicitudAdelanto.update({ where: { id: pedido }, data: { monto: "1.00" } }), /no cambia/);
      await assert.rejects(db.solicitudAdelanto.delete({ where: { id: pedido } }), /no se borra/);
      await assert.rejects(db.solicitudAdelanto.update({ where: { id: pedido }, data: { estado: "APROBADA", cerradaEn: null, cerradaPorId: null, adelantoId: null } }), /no está permitido/);
      await assert.rejects(db.solicitudAdelanto.create({ data: { organizacionId: O, sedeId: centro, profesionalId: limpieza, monto: "10", pedidaPorId: ADM, estado: "PAGADA" } }), /SolicitudAdelanto_forma/, "pagada sin adelanto");
      await assert.rejects(aprobarSolicitudAdelanto(db, F, O, randomUUID()), AccesoDenegado);
    });
  } finally {
    await db.$disconnect();
  }
});

import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { abrirCaja } from "../src/caja.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { guardarReglaComision } from "../src/comisiones.ts";
import { anularGasto } from "../src/gastos.ts";
import { adelantosDeSede, adelantosNoRecibidos, anularAdelanto, misAdelantos, registrarAdelantoEn, responderAdelanto, type AltaAdelanto } from "../src/adelantos.ts";
import { aprobarLiquidacion, cargarLiquidacion, obtenerLiquidacion, pagarLiquidacion, propuestaLiquidacion, rechazarLiquidacion } from "../src/liquidaciones.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
// Después de las fechas de los demás tests, que corren en paralelo sobre la misma base.
const FECHA = "2100-05-11"; // martes: el día de los turnos (la venta se fecha hoy y la test la mueve)
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2100-05-01T12:00:00Z");
const $ = (pesos: number) => BigInt(pesos) * 100n;

// La entrega sola; el pedido y su aprobación se prueban en solicitudes-adelanto.test.ts.
const registrarAdelanto = (db: ReturnType<typeof createDatabase>, actor: string, org: string, alta: AltaAdelanto) => db.$transaction(tx => registrarAdelantoEn(tx, actor, org, alta));

test("adelantos a cuenta de las comisiones (doc 42, etapa 4)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, STAFF = a.profesional.id, centro = a.centro.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: nails, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true, precio: "10000" });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Pérez" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [semi] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${semi}`, porcentaje: "30" });
    await db.profesional.update({ where: { id: ana }, data: { usuarioId: STAFF } });

    const hoy = aLocal(new Date(), TZ).fecha;
    const dia = (n: number) => { const d = new Date(`${hoy}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    let hora = 8;
    /** Un Semi de Ana cobrado, fechado `hace` días: 3.000 de comisión. */
    const vender = async (hace: number) => {
      const h = `${String(hora++).padStart(2, "0")}:00`;
      const { reservaId } = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteProvisional: "Lucía", items: [{ servicioId: semi, profesionalId: ana }], inicio: en(h) }, ahora);
      await marcarAtendida(db, R, O, reservaId, en(h));
      const v = await registrarVenta(db, R, O, { sedeId: centro, reservaId, productos: [], cobros: [{ medio: "TARJETA_DEBITO", monto: "10000" }], claveIdempotencia: randomUUID() });
      await db.$transaction([db.$executeRaw`SET LOCAL session_replication_role = replica`, db.$executeRaw`UPDATE "Venta" SET fecha = ${new Date(`${dia(hace)}T00:00:00Z`)} WHERE id = ${v.id}::uuid`]);
    };
    await vender(5); await vender(4);
    const sel = { sedeId: centro, profesionalId: ana, desde: dia(6), hasta: hoy };

    let a1 = "", a2 = "";
    await t.test("registrar: la administración, con su gasto «Comisiones»; en efectivo sale de la caja", async () => {
      const alta = { sedeId: centro, profesionalId: ana, monto: "4000", medioPago: "TRANSFERENCIA", motivo: "  para el alquiler " };
      await assert.rejects(registrarAdelanto(db, R, O, alta), AccesoDenegado, "recepción");
      await assert.rejects(registrarAdelanto(db, STAFF, O, alta), AccesoDenegado, "el staff");
      await assert.rejects(registrarAdelanto(db, ADM, O, { ...alta, monto: "0" }), /Monto inválido/);
      await assert.rejects(registrarAdelanto(db, ADM, O, { ...alta, medioPago: "CHEQUE" }), /medio/);
      await assert.rejects(registrarAdelanto(db, ADM, O, { ...alta, sedeId: a.norte.id }), AccesoDenegado, "la administración de Centro no carga en Norte");
      await assert.rejects(registrarAdelanto(db, F, O, { ...alta, sedeId: a.norte.id }), /no trabaja en la sede/, "Ana no trabaja en Norte");
      const r = await registrarAdelanto(db, ADM, O, alta);
      a1 = r.id;
      const ad = await db.adelanto.findUniqueOrThrow({ where: { id: a1 }, include: { gasto: { include: { categoria: true } } } });
      assert.deepEqual([ad.estado, ad.monto.toFixed(2), ad.motivo, ad.gasto.categoria.nombre, ad.gasto.monto.toFixed(2)], ["PENDIENTE", "4000.00", "para el alquiler", "Comisiones", "4000.00"]);
      assert.match(ad.gasto.descripcion, /^Adelanto a Ana Pérez · para el alquiler$/);

      await assert.rejects(registrarAdelanto(db, ADM, O, { ...alta, monto: "5000", medioPago: "EFECTIVO", desdeCaja: true }), /caja de la sede está cerrada/);
      await abrirCaja(db, ADM, O, { sedeId: centro, montoInicial: "50000" });
      a2 = (await registrarAdelanto(db, ADM, O, { ...alta, monto: "5000", medioPago: "EFECTIVO", desdeCaja: true, motivo: "" })).id;
      const g2 = (await db.adelanto.findUniqueOrThrow({ where: { id: a2 } })).gastoId;
      const mov = await db.movimientoCaja.findFirstOrThrow({ where: { gastoId: g2 } });
      assert.deepEqual([mov.tipo, mov.monto.toFixed(2)], ["EGRESO_GASTO", "-5000.00"]);
      await assert.rejects(anularGasto(db, ADM, O, g2, "Me equivoqué de monto"), /anulalo desde el adelanto/, "el gasto se anula desde el adelanto");
    });

    await t.test("el staff confirma o avisa que no lo recibió; solo sobre los suyos", async () => {
      await assert.rejects(responderAdelanto(db, ADM, O, a1, true), AccesoDenegado, "la administración no confirma por el staff");
      await responderAdelanto(db, STAFF, O, a1, true);
      await assert.rejects(responderAdelanto(db, STAFF, O, a1, false), /Ya confirmaste/);
      await responderAdelanto(db, STAFF, O, a2, false);
      const avisos = await adelantosNoRecibidos(db, F, O);
      assert.deepEqual(avisos?.map(x => [x.id, x.monto, x.profesional.nombre]), [[a2, $(5000), "Ana Pérez"]], "el dueño ve el aviso");
      assert.equal((await adelantosNoRecibidos(db, ADM, O))?.length, 1, "la administración también");
      assert.equal(await adelantosNoRecibidos(db, R, O), null);
      const mios = await misAdelantos(db, STAFF, O);
      assert.deepEqual([mios?.porConfirmar, mios?.porDescontar, mios?.lista.length], [0, $(4000), 2]);
    });

    let liq = "";
    await t.test("liquidar: descuenta los confirmados; los que esperan respuesta quedan a la vista", async () => {
      let p = await propuestaLiquidacion(db, ADM, O, sel);
      assert.deepEqual([p.generado, p.adelantos.descontado, p.total, p.adelantos.enEspera.map(x => x.id)], [$(6000), $(4000), $(2000), [a2]]);
      // Lo confirma después: se descuenta hasta dejar el total en 0 y lo demás queda para la próxima.
      await responderAdelanto(db, STAFF, O, a2, true);
      p = await propuestaLiquidacion(db, ADM, O, sel);
      assert.deepEqual(p.adelantos.lineas.map(l => [l.adelantoId, l.monto]), [[a1, -$(4000)], [a2, -$(2000)]]);
      assert.deepEqual([p.total, p.adelantos.quedan, p.adelantos.enEspera.length], [0n, $(3000), 0]);
      liq = (await cargarLiquidacion(db, ADM, O, sel)).id;
      const l = await obtenerLiquidacion(db, F, O, liq);
      assert.deepEqual([l.total, l.comisiones, l.adelantos, l.lineas.filter(x => x.tipo === "ADELANTO").map(x => [x.monto, x.clienta])], [0n, $(6000), -$(6000), [[-$(4000), "para el alquiler"], [-$(2000), ""]]]);
      assert.equal((await misAdelantos(db, STAFF, O))?.porDescontar, $(3000), "quedan 3.000 del segundo");
      await assert.rejects(anularAdelanto(db, ADM, O, a2, "Se cargó dos veces"), /ya se descontó/);
    });

    await t.test("rechazar la liquidación devuelve el saldo; un adelanto sin descontar se anula con su gasto", async () => {
      await rechazarLiquidacion(db, F, O, liq, "Revisemos los adelantos");
      const deSede = await adelantosDeSede(db, ADM, O, { sedeId: centro, profesionalId: ana });
      assert.deepEqual(deSede.map(x => [x.id, x.saldo, x.puedeAnular]), [[a2, $(5000), true], [a1, $(4000), true]]);
      await assert.rejects(adelantosDeSede(db, R, O, { sedeId: centro, profesionalId: ana }), AccesoDenegado);
      await assert.rejects(anularAdelanto(db, ADM, O, a2, "x"), /motivo/);
      await anularAdelanto(db, ADM, O, a2, "Se cargó dos veces");
      const ad = await db.adelanto.findUniqueOrThrow({ where: { id: a2 }, include: { gasto: { include: { reverso: true } } } });
      assert.deepEqual([ad.estado, ad.motivoAnulacion, ad.gasto.reverso?.monto.toFixed(2)], ["ANULADO", "Se cargó dos veces", "-5000.00"]);
      const vuelta = await db.movimientoCaja.findFirstOrThrow({ where: { gastoId: ad.gasto.reverso!.id } });
      assert.equal(vuelta.monto.toFixed(2), "5000.00", "el efectivo vuelve a la caja");
      await assert.rejects(anularAdelanto(db, ADM, O, a2, "Otra vez lo mismo"), /ya está anulado/);
      await assert.rejects(responderAdelanto(db, STAFF, O, a2, true), /anulado/);

      const otra = (await cargarLiquidacion(db, ADM, O, sel)).id;
      await aprobarLiquidacion(db, F, O, otra);
      const { gastoId } = await pagarLiquidacion(db, F, O, otra, { medioPago: "TRANSFERENCIA" });
      assert.equal((await db.gasto.findUniqueOrThrow({ where: { id: gastoId! } })).monto.toFixed(2), "2000.00", "6.000 generados menos el adelanto de 4.000");
      assert.equal((await misAdelantos(db, STAFF, O))?.lista.length, 0, "no le queda nada por descontar");
    });

    await t.test("la base protege los adelantos y sus líneas", async () => {
      await assert.rejects(db.adelanto.update({ where: { id: a1 }, data: { monto: "1.00" } }), /no cambia/);
      await assert.rejects(db.adelanto.delete({ where: { id: a1 } }), /no se borra/);
      await assert.rejects(db.adelanto.update({ where: { id: a2 }, data: { estado: "CONFIRMADO" } }), /no está permitido/, "uno anulado no vuelve");
      await assert.rejects(db.adelanto.update({ where: { id: a1 }, data: { estado: "PENDIENTE", respondidoEn: null } }), /no está permitido/);
      await assert.rejects(db.lineaLiquidacion.create({ data: { organizacionId: O, liquidacionId: liq, adelantoId: a1, tipo: "ADELANTO", base: "4000", porcentaje: null, monto: "-5000" } }), /LineaLiquidacion_forma/, "no se descuenta más de lo entregado");
      await assert.rejects(db.lineaLiquidacion.create({ data: { organizacionId: O, liquidacionId: liq, adelantoId: a1, tipo: "COMISION", base: "4000", porcentaje: "30", monto: "100" } }), /LineaLiquidacion_forma/, "una comisión es de un servicio");
    });
  } finally {
    await db.$disconnect();
  }
});

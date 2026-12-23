import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { comisionesProfesional, guardarReglaComision, resumenComisionesSede } from "../src/comisiones.ts";
import { cambiosProfesionalSede, corregirProfesionalVenta, quienHizoVenta } from "../src/correcciones-profesional.ts";
import { aprobarLiquidacion, cargarLiquidacion, miSaldo, obtenerLiquidacion, pagarLiquidacion, propuestaLiquidacion, rechazarLiquidacion } from "../src/liquidaciones.ts";
import { mcpMisComisiones } from "../src/mcp.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { reporteSede } from "../src/reportes.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { anularVenta, cambiarPrecioVenta, listarVentas, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");
const $ = (pesos: number) => BigInt(pesos) * 100n;

test("corregir quién hizo un servicio ya cobrado (doc 57, etapa 2)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db), otra = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: nails, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true, precio: "10000" });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "06:00-23:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const persona = async (nombre: string, porcentaje: string | null) => {
      const id = (await crearProfesional(db, M, O, centro, { nombre })).id;
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds: [semi] });
      await guardarHorarioProfesional(db, M, O, id, centro, semanaDesdeTextos({ 2: "06:00-23:00" }));
      if (porcentaje) await guardarReglaComision(db, ADM, O, id, { objetivo: `servicio:${semi}`, porcentaje });
      return id;
    };
    const ana = await persona("Ana", "30"), bea = await persona("Bea", "50"), caro = await persona("Caro", null);

    const hoy = aLocal(new Date(), TZ).fecha;
    const dia = (n: number) => { const d = new Date(`${hoy}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    const libres: Record<string, number> = { [ana]: 6, [bea]: 6, [caro]: 6 };
    const turno = async (profesionalId: string) => {
      const hora = `${String(libres[profesionalId]!++).padStart(2, "0")}:00`;
      const { reservaId } = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteProvisional: "Lucía", items: [{ servicioId: semi, profesionalId }], inicio: en(hora) }, ahora);
      await marcarAtendida(db, R, O, reservaId, en(hora));
      return reservaId;
    };
    /** Una venta de un Semi fechada `hace` días; devuelve la venta y su ítem. */
    const vender = async (profesionalId: string, hace: number, cobrada = true) => {
      const v = await registrarVenta(db, R, O, { sedeId: centro, reservaId: await turno(profesionalId), productos: [], cobros: cobrada ? [{ medio: "TARJETA_DEBITO", monto: "10000" }] : [], claveIdempotencia: randomUUID() });
      await db.$transaction([db.$executeRaw`SET LOCAL session_replication_role = replica`, db.$executeRaw`UPDATE "Venta" SET fecha = ${new Date(`${dia(hace)}T00:00:00Z`)} WHERE id = ${v.id}::uuid`]);
      return { ventaId: v.id, item: (await db.ventaItem.findFirstOrThrow({ where: { ventaId: v.id } })).id };
    };
    const sel = (profesionalId: string, desde: number, hasta: number) => ({ sedeId: centro, profesionalId, desde: dia(desde), hasta: dia(hasta) });
    const corregir = (item: string, figuraId: string, profesionalId: string, motivo = "La hizo otra persona", actor = ADM, org = O) => corregirProfesionalVenta(db, actor, org, { ventaItemId: item, profesionalId, figuraId, motivo });
    const lineas = async (profesionalId: string, desde: number, hasta: number) => (await propuestaLiquidacion(db, ADM, O, sel(profesionalId, desde, hasta))).lineas.map(l => [l.ventaId, l.tipo, l.monto]);
    const pagar = async (id: string) => { await aprobarLiquidacion(db, F, O, id); await pagarLiquidacion(db, F, O, id, { medioPago: "TRANSFERENCIA" }); };

    await t.test("solo la administración de la sede; motivo, persona y servicio válidos", async () => {
      const v = await vender(ana, 40);
      for (const actor of [R, a.profesional.id, randomUUID()]) await assert.rejects(corregir(v.item, ana, bea, "La hizo Bea", actor), AccesoDenegado);
      await assert.rejects(corregir(v.item, ana, bea, "La hizo Bea", otra.master.id, otra.org.id), AccesoDenegado, "otra organización");
      await assert.rejects(corregir(v.item, ana, bea, "La hizo Bea", otra.master.id), AccesoDenegado);
      await assert.rejects(corregir(v.item, ana, bea, "  x "), /Indicá por qué cambia/);
      await assert.rejects(corregir(v.item, ana, ana), /ya está a nombre/);
      await assert.rejects(corregir(v.item, bea, ana), /Alguien ya corrigió/);
      await assert.rejects(corregir(v.item, ana, randomUUID()), /no es del staff de la sede/);
      assert.equal(await db.correccionProfesional.count({ where: { organizacionId: O } }), 0);
      assert.deepEqual([(await quienHizoVenta(db, R, O, v.ventaId)).puedeCorregir, (await quienHizoVenta(db, ADM, O, v.ventaId)).puedeCorregir], [false, true]);
      await assert.rejects(quienHizoVenta(db, otra.master.id, otra.org.id, v.ventaId), AccesoDenegado);
      await anularVenta(db, R, O, v.ventaId, { motivo: "Se cargó dos veces", reponerStock: false });
      await assert.rejects(corregir(v.item, ana, bea), /está anulada/);
    });

    await t.test("sin liquidar: pasa a la otra persona con su porcentaje; la venta y sus cobros no cambian", async () => {
      const v = await vender(ana, 40);
      const antes = await db.venta.findUniqueOrThrow({ where: { id: v.ventaId }, include: { items: true, cobros: true } });
      const r = await corregir(v.item, ana, bea, "La hizo Bea");
      assert.deepEqual([r.de, r.a, r.conComision, r.liquidacion], ["Ana", "Bea", true, null]);
      assert.deepEqual(await db.venta.findUniqueOrThrow({ where: { id: v.ventaId }, include: { items: true, cobros: true } }), antes);

      const de = await comisionesProfesional(db, ADM, O, { profesionalId: ana, desde: dia(40), hasta: dia(40) });
      const para = await comisionesProfesional(db, ADM, O, { profesionalId: bea, desde: dia(40), hasta: dia(40) });
      assert.deepEqual([de.servicios.length, de.correcciones.map(c => [c.suma, c.a, c.motivo])], [0, [[false, "Bea", "La hizo Bea"]]]);
      assert.deepEqual([para.servicios.map(s => [s.id, s.porcentaje, s.comision]), para.correcciones.map(c => [c.suma, c.de])], [[[v.item, 5000n, $(5000)]], [[true, "Ana"]]]);
      // La corrección es de hoy: también se ve mirando hoy, aunque la venta sea de antes.
      assert.equal((await comisionesProfesional(db, ADM, O, { profesionalId: ana, desde: hoy, hasta: hoy })).correcciones.length, 1);

      const sede = await resumenComisionesSede(db, ADM, O, { sedeId: centro, desde: dia(40), hasta: dia(40) });
      assert.deepEqual(sede.profesionales.filter(p => p.resumen.realizados).map(p => [p.nombre, p.resumen.aCobrar.comision]), [["Bea", $(5000)]]);
      const reporte = await reporteSede(db, ADM, O, { sedeId: centro, desde: dia(40), hasta: dia(40) });
      assert.deepEqual(reporte.ventas.porProfesional.map(p => [p.nombre, p.servicios]), [["Bea", 1]]);

      const detalle = (await quienHizoVenta(db, ADM, O, v.ventaId)).servicios[0]!;
      assert.deepEqual([detalle.profesional, detalle.correcciones.map(c => [c.de, c.a, c.motivo, c.por])], ["Bea", [["Ana", "Bea", "La hizo Bea", "admin"]]]);
      assert.deepEqual(detalle.opciones.map(o => o.nombre), ["Ana", "Caro"]);
      assert.equal((await listarVentas(db, R, O, { sedeId: centro, fecha: dia(40) })).ventas.find(x => x.id === v.ventaId)!.items[0]!.loHizo, "Bea");
      const log = await db.auditLog.findFirstOrThrow({ where: { accion: "venta.corregirProfesional", entidadId: v.ventaId } });
      assert.equal(log.actorId, ADM);
      assert.partialDeepStrictEqual(log.datos, { de: "Ana", a: "Bea", motivo: "La hizo Bea", comisionPctAnterior: "30.00", comisionPct: "50.00" });
      // Bea nunca se liquidó: igual entra en su primera liquidación, aunque la venta sea de antes del período.
      assert.deepEqual(await lineas(bea, 35, 33), [[v.ventaId, "COMISION", $(5000)]]);
      assert.deepEqual(await lineas(ana, 40, 40), []);
      await pagar((await cargarLiquidacion(db, ADM, O, sel(bea, 35, 33))).id);
    });

    await t.test("quien no va a comisión no cobra, y el servicio deja de pagarse a quien figuraba", async () => {
      const v = await vender(ana, 30);
      assert.equal((await corregir(v.item, ana, caro)).conComision, false);
      assert.deepEqual([await lineas(ana, 30, 30), await lineas(caro, 30, 30)], [[], []]);
    });

    let pagada: Awaited<ReturnType<typeof vender>>;
    await t.test("ya pagada: se le descuenta a una y se le suma a la otra en la próxima, una sola vez", async () => {
      pagada = await vender(ana, 28);
      const primera = (await cargarLiquidacion(db, ADM, O, sel(ana, 28, 28))).id;
      await pagar(primera);
      assert.equal((await corregir(pagada.item, ana, bea, "Cobró a nombre de Ana")).liquidacion, "PAGADA");
      const otraVenta = await vender(ana, 27);
      await vender(ana, 27);
      const p = await propuestaLiquidacion(db, ADM, O, sel(ana, 27, 27));
      const ajuste = p.lineas.find(l => l.tipo === "AJUSTE")!;
      assert.deepEqual([ajuste.ventaId, ajuste.monto, ajuste.ventaAnulada, ajuste.reemplazo], [pagada.ventaId, -$(3000), false, { de: "Ana", a: "Bea", motivo: "Cobró a nombre de Ana" }]);
      assert.equal(p.total, $(3000));
      assert.ok(p.lineas.some(l => l.ventaId === otraVenta.ventaId && !l.reemplazo && !l.recibido));
      const deAna = (await cargarLiquidacion(db, ADM, O, sel(ana, 27, 27))).id;
      const deBea = (await cargarLiquidacion(db, ADM, O, sel(bea, 27, 27))).id;
      // Quien aprueba ve el porqué en las dos liquidaciones, y en la que ya se había pagado.
      const linea = async (id: string) => (await obtenerLiquidacion(db, F, O, id)).lineas.find(l => l.ventaId === pagada.ventaId)!;
      assert.deepEqual([(await linea(deAna)).tipo, (await linea(deAna)).reemplazo?.motivo], ["AJUSTE", "Cobró a nombre de Ana"]);
      assert.deepEqual([(await linea(deBea)).tipo, (await linea(deBea)).monto, (await linea(deBea)).recibido?.de], ["COMISION", $(5000), "Ana"]);
      assert.deepEqual([(await linea(primera)).monto, (await linea(primera)).reemplazo?.a], [$(3000), "Bea"], "la pagada no cambia");
      assert.deepEqual([await lineas(ana, 26, 26), await lineas(bea, 26, 26)], [[], []], "no se repite");

      // Rechazar la liquidación de Ana libera el descuento: vuelve a entrar en la siguiente.
      await rechazarLiquidacion(db, F, O, deAna, "Faltan datos");
      assert.ok((await lineas(ana, 27, 27)).some(l => l[1] === "AJUSTE"));
      await pagar((await cargarLiquidacion(db, ADM, O, sel(ana, 27, 27))).id);
      await pagar(deBea);
      const c = await comisionesProfesional(db, ADM, O, { profesionalId: bea, desde: dia(28), hasta: dia(28) });
      assert.deepEqual([c.servicios.map(s => s.liquidacion), c.resumen.porCobrar.comision], [["PAGADA"], 0n]);
    });

    await t.test("volver a quien figuraba al cobrar: recupera el porcentaje de la venta y se vuelve a ajustar", async () => {
      await guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${semi}`, porcentaje: "35" }).catch(() => db.reglaComision.updateMany({ where: { profesionalId: ana }, data: { porcentaje: "35" } }));
      await corregir(pagada.item, bea, ana, "Al final sí era de Ana");
      const [deAna, deBea] = [await lineas(ana, 25, 25), await lineas(bea, 25, 25)];
      assert.deepEqual([deAna, deBea], [[[pagada.ventaId, "COMISION", $(3000)]], [[pagada.ventaId, "AJUSTE", -$(5000)]]]);
      await pagar((await cargarLiquidacion(db, ADM, O, sel(ana, 25, 25))).id);
      await db.reglaComision.updateMany({ where: { profesionalId: ana }, data: { porcentaje: "30" } });
      await vender(bea, 25);
      await vender(bea, 25);
      await pagar((await cargarLiquidacion(db, ADM, O, sel(bea, 25, 25))).id);
      // Todo sumado: Ana cobró una vez y Bea nada por ese servicio.
      const total = async (profesionalId: string) => (await db.lineaLiquidacion.findMany({ where: { ventaItemId: pagada.item, vigente: true, liquidacion: { profesionalId } } })).reduce((s, l) => s + Number(l.monto), 0);
      assert.deepEqual([await total(ana), await total(bea)], [3000, 0]);
      assert.equal((await quienHizoVenta(db, ADM, O, pagada.ventaId)).servicios[0]!.correcciones.length, 2);
    });

    await t.test("en una liquidación sin pagar: si el dueño la rechaza, no hay nada que descontar", async () => {
      const v = await vender(ana, 20);
      const id = (await cargarLiquidacion(db, ADM, O, sel(ana, 20, 20))).id;
      assert.equal((await corregir(v.item, ana, bea)).liquidacion, "PENDIENTE");
      assert.ok((await lineas(ana, 19, 19)).some(l => l[0] === v.ventaId && l[1] === "AJUSTE"));
      await rechazarLiquidacion(db, F, O, id, "Hay un servicio mal asignado");
      assert.deepEqual(await lineas(ana, 20, 19), []);
      assert.deepEqual(await lineas(bea, 19, 19), [[v.ventaId, "COMISION", $(5000)]]);
    });

    await t.test("anular después de corregir: no paga a nadie y se descuenta lo ya liquidado", async () => {
      const v = await vender(ana, 18);
      await pagar((await cargarLiquidacion(db, ADM, O, sel(ana, 18, 18))).id);
      await corregir(v.item, ana, bea);
      await anularVenta(db, R, O, v.ventaId, { motivo: "La clienta reclamó", reponerStock: false });
      assert.deepEqual(await lineas(ana, 17, 17), [[v.ventaId, "AJUSTE", -$(3000)]]);
      assert.ok(!(await lineas(bea, 17, 17)).some(l => l[0] === v.ventaId));
    });

    await t.test("cambiar el precio después de corregir conserva a quien lo hizo", async () => {
      const v = await vender(ana, 0, false);
      await corregir(v.item, ana, bea);
      const medio = await db.medioPagoSede.findFirstOrThrow({ where: { sedeId: centro, habilitado: true, tipo: "TARJETA_CREDITO" } });
      const nueva = await cambiarPrecioVenta(db, ADM, O, v.ventaId, { medioPrecio: medio.id, claveIdempotencia: randomUUID() });
      assert.equal((await quienHizoVenta(db, ADM, O, nueva.id)).servicios[0]!.profesional, "Bea");
    });

    await t.test("dos correcciones a la vez: pasa una sola; y contra una carga, la comisión no se pierde ni se duplica", async () => {
      const v = await vender(ana, 16);
      const r = await Promise.allSettled([corregir(v.item, ana, bea), corregir(v.item, ana, caro)]);
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.match(String((r.find(x => x.status === "rejected") as PromiseRejectedResult).reason), /Alguien ya corrigió/);
      assert.equal(await db.correccionProfesional.count({ where: { ventaItemId: v.item, vigente: true } }), 1);

      const w = await vender(ana, 14);
      const [carga] = await Promise.allSettled([cargarLiquidacion(db, ADM, O, sel(ana, 14, 14)), corregir(w.item, ana, bea)]);
      const enLaCarga = carga.status === "fulfilled" && !!await db.lineaLiquidacion.count({ where: { ventaItemId: w.item, tipo: "COMISION", vigente: true } });
      assert.equal((await lineas(ana, 13, 13)).some(l => l[0] === w.ventaId && l[1] === "AJUSTE"), enLaCarga, "si llegó a liquidarse, se descuenta");
      assert.ok((await lineas(bea, 13, 13)).some(l => l[0] === w.ventaId && l[1] === "COMISION"));
    });

    await t.test("la base protege las correcciones", async () => {
      const c = await db.correccionProfesional.findFirstOrThrow({ where: { ventaItemId: pagada.item, vigente: true } });
      await assert.rejects(db.correccionProfesional.update({ where: { id: c.id }, data: { motivo: "Otro motivo" } }), /solo cambia vigente/);
      await assert.rejects(db.correccionProfesional.delete({ where: { id: c.id } }), /no se borra/);
      const datos = { organizacionId: O, sedeId: centro, ventaItemId: pagada.item, numero: 9, deProfesionalId: ana, aProfesionalId: bea, motivo: "Directo", corregidaPorId: ADM };
      await assert.rejects(db.correccionProfesional.create({ data: datos }), /Unique constraint/, "una sola vigente");
      await assert.rejects(db.correccionProfesional.create({ data: { ...datos, vigente: false, aProfesionalId: ana } }), /CorreccionProfesional_forma/);
      const linea = await db.lineaLiquidacion.findFirstOrThrow({ where: { ventaItemId: pagada.item, tipo: "COMISION", correccionId: c.id } });
      await assert.rejects(db.lineaLiquidacion.create({ data: { organizacionId: O, liquidacionId: linea.liquidacionId, ventaItemId: linea.ventaItemId, correccionId: c.id, tipo: "COMISION", base: "10000", porcentaje: "30", monto: "3000" } }), /Unique constraint/);
    });

    await t.test("la administración ve todos los cambios: al cobrar, quitando y agregando, y corregidos", async () => {
      await registrarVenta(db, R, O, { sedeId: centro, reservaId: await turno(ana), productos: [], cobros: [], claveIdempotencia: randomUUID(), servicios: [{ servicioId: semi, profesionalId: bea, reservaItemId: (await db.reservaItem.findFirstOrThrow({ where: { reserva: { organizacionId: O } }, orderBy: { reserva: { createdAt: "desc" } } })).id, precio: null, motivoCambioProfesional: "La atendió Bea" }] });
      await registrarVenta(db, R, O, { sedeId: centro, reservaId: await turno(ana), productos: [], cobros: [], claveIdempotencia: randomUUID(), servicios: [{ servicioId: semi, profesionalId: caro, reservaItemId: null, precio: null }] });
      const r = await cambiosProfesionalSede(db, ADM, O, { sedeId: centro, desde: hoy, hasta: hoy });
      assert.deepEqual(r.cambios.slice(0, 2).map(c => [c.origen, c.servicio, c.de, c.a, c.motivo, c.por]), [
        ["QUITADO_Y_AGREGADO", "Semi", "Ana", "Caro", null, "recepcion"],
        ["AL_COBRAR", "Semi", "Ana", "Bea", "La atendió Bea", "recepcion"],
      ]);
      assert.deepEqual([r.cambios[0]!.ventaAnulada, r.cambios.some(c => c.ventaAnulada)], [false, true]);
      const correcciones = await db.correccionProfesional.count({ where: { organizacionId: O } });
      assert.equal(r.cambios.filter(c => c.origen === "CORRECCION").length, correcciones);
      assert.equal(r.cambios.filter(c => c.origen === "AL_COBRAR").length, 1, "la venta rehecha por precio no se repite");
      assert.deepEqual(r.porPersona, [{ nombre: "admin", alCobrar: 0, correcciones }, { nombre: "recepcion", alCobrar: 2, correcciones: 0 }]);
      assert.deepEqual((await cambiosProfesionalSede(db, ADM, O, { sedeId: centro, desde: dia(3), hasta: dia(2) })).cambios, []);
      for (const actor of [R, a.profesional.id]) await assert.rejects(cambiosProfesionalSede(db, actor, O, { sedeId: centro, desde: hoy, hasta: hoy }), AccesoDenegado);
    });

    await t.test("cada persona ve la suya con el motivo, sin abrir la venta", async () => {
      await db.profesional.update({ where: { id: ana }, data: { usuarioId: a.profesional.id } });
      const c = await comisionesProfesional(db, a.profesional.id, O, { desde: hoy, hasta: hoy });
      assert.ok(c.propia && c.correcciones.length && c.correcciones.every(x => x.ventaId === null && x.motivo));
      const mcp = await mcpMisComisiones(db, a.profesional.id, O, { desde: hoy, hasta: hoy });
      assert.equal((mcp as { correcciones?: unknown[] }).correcciones?.length, c.correcciones.length);
      assert.ok(await miSaldo(db, a.profesional.id, O));
    });
  } finally {
    await db.$disconnect();
  }
});

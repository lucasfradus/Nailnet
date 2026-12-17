import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { guardarReglaComision } from "../src/comisiones.ts";
import { cargarLiquidacion, obtenerLiquidacion, propuestaLiquidacion, rechazarLiquidacion } from "../src/liquidaciones.ts";
import { corregirSalida, guardarModalidad, modalidadesDeSede } from "../src/sueldos.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
// Turnos en una fecha que no usan los demás tests; las ventas y presencias se fechan en noviembre de 2025 (pasado).
const FECHA = "2100-06-08"; // martes
const en = (fecha: string, hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(fecha, h! * 60 + m!, TZ); };
const ahora = new Date("2100-06-01T12:00:00Z");
const $ = (pesos: number) => BigInt(pesos) * 100n;
const NOV = { desde: "2025-11-01", hasta: "2025-11-30" };

test("sueldo mensual y por hora (doc 42, etapa 5)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: nails, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true, precio: "10000" });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00", 3: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const dani = (await crearProfesional(db, M, O, centro, { nombre: "Dani" })).id;
    const eli = (await crearProfesional(db, M, O, centro, { nombre: "Eli" })).id;
    await guardarHabilidades(db, M, O, dani, { skillIds: [], servicioIds: [semi] });
    await guardarHorarioProfesional(db, M, O, dani, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    // La jornada de Eli: martes y miércoles de 9 a 17 (8 h), para comparar con las presencias.
    await guardarHorarioProfesional(db, M, O, eli, centro, semanaDesdeTextos({ 2: "09:00-17:00", 3: "09:00-17:00" }));
    await guardarReglaComision(db, ADM, O, dani, { objetivo: `servicio:${semi}`, porcentaje: "30" });

    let hora = 8;
    /** Un Semi de Dani cobrado (3.000 de comisión), fechado ese día. */
    const vender = async (fecha: string) => {
      const h = `${String(hora++).padStart(2, "0")}:00`;
      const { reservaId } = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteProvisional: "Lucía", items: [{ servicioId: semi, profesionalId: dani }], inicio: en(FECHA, h) }, ahora);
      await marcarAtendida(db, R, O, reservaId, en(FECHA, h));
      const v = await registrarVenta(db, R, O, { sedeId: centro, reservaId, productos: [], cobros: [{ medio: "TARJETA_DEBITO", monto: "10000" }], claveIdempotencia: randomUUID() });
      await db.$transaction([db.$executeRaw`SET LOCAL session_replication_role = replica`, db.$executeRaw`UPDATE "Venta" SET fecha = ${new Date(`${fecha}T00:00:00Z`)} WHERE id = ${v.id}::uuid`]);
    };
    await vender("2025-11-10"); await vender("2025-11-20");

    await t.test("modalidad: la define el dueño; la administración la ve", async () => {
      const alta = { sedeId: centro, profesionalId: dani, tipo: "SUELDO", sueldoMensual: "600000", desde: "2025-11-16" };
      await assert.rejects(guardarModalidad(db, ADM, O, alta), AccesoDenegado, "la administración no define sueldos");
      await assert.rejects(guardarModalidad(db, F, O, { ...alta, sedeId: a.norte.id }), /no trabaja en la sede/);
      await assert.rejects(guardarModalidad(db, F, O, { ...alta, sueldoMensual: "" }), /sueldo mensual/);
      await guardarModalidad(db, F, O, alta);
      await guardarModalidad(db, M, O, { sedeId: centro, profesionalId: eli, tipo: "HORA", tarifaHora: "5000", desde: "2025-11-01" });
      const vista = await modalidadesDeSede(db, ADM, O, { sedeId: centro, profesionalId: dani });
      assert.deepEqual([vista.vigente?.tipo, vista.vigente?.sueldoMensual, vista.puedeCambiar, vista.desdeMinimo], ["SUELDO", $(600_000), false, null]);
      assert.equal((await modalidadesDeSede(db, F, O, { sedeId: centro, profesionalId: dani })).puedeCambiar, true);
      await assert.rejects(modalidadesDeSede(db, R, O, { sedeId: centro, profesionalId: dani }), AccesoDenegado);
    });

    let liqDani = "";
    await t.test("sueldo: proporcional a los días; los días a sueldo no suman comisión; ajuste manual con motivo", async () => {
      const p = await propuestaLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: dani, ...NOV });
      assert.deepEqual(p.sueldo.map(l => [l.desde, l.hasta, l.dias, l.monto]), [["2025-11-16", "2025-11-30", 15, $(300_000)]]);
      assert.deepEqual([p.comisiones.servicios, p.comisiones.monto, p.generado], [1, $(3_000), $(303_000)], "la venta del 20/11 ya es a sueldo");
      await assert.rejects(propuestaLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: dani, ...NOV, ajusteMonto: "1000", ajusteMotivo: "" }), /motivo del ajuste/);
      await assert.rejects(cargarLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: dani, ...NOV, ajusteMonto: "-400000", ajusteMotivo: "Error de prueba" }), /superan lo generado/);
      liqDani = (await cargarLiquidacion(db, ADM, O, { sedeId: centro, profesionalId: dani, ...NOV, ajusteMonto: "10000", ajusteMotivo: "Premio por ventas" })).id;
      const l = await obtenerLiquidacion(db, F, O, liqDani);
      assert.deepEqual([l.total, l.sueldo, l.comisiones, l.ajusteManual], [$(313_000), $(300_000), $(3_000), $(10_000)]);
      assert.deepEqual(l.lineas.map(x => [x.tipo, x.cantidad]), [["SUELDO", 15], ["COMISION", null], ["AJUSTE_MANUAL", null]]);
      assert.equal(l.lineas.find(x => x.tipo === "AJUSTE_MANUAL")?.clienta, "Premio por ventas");
      await assert.rejects(guardarModalidad(db, F, O, { sedeId: centro, profesionalId: dani, tipo: "COMISION", desde: "2025-11-30" }), /desde el 01\/12\/2025/, "no se cambia lo ya liquidado");
    });

    await t.test("por hora: presencias × tarifa; una sin salida frena la carga hasta corregirla", async () => {
      const p1 = await db.presenciaProfesional.create({ data: { organizacionId: O, sedeId: centro, profesionalId: eli, entrada: en("2025-11-04", "09:00"), salida: en("2025-11-04", "17:30"), entradaPorId: R, salidaPorId: R }, select: { id: true } });
      const abierta = await db.presenciaProfesional.create({ data: { organizacionId: O, sedeId: centro, profesionalId: eli, entrada: en("2025-11-05", "09:00"), entradaPorId: R }, select: { id: true } });
      const sel = { sedeId: centro, profesionalId: eli, ...NOV };
      let p = await propuestaLiquidacion(db, ADM, O, sel);
      assert.deepEqual(p.horas.map(h => [h.fecha, h.minutos, h.jornada, h.monto]), [["2025-11-04", 510, 480, $(42_500)]], "8 h 30 contra 8 h de jornada");
      assert.deepEqual(p.abiertas.map(x => [x.id, x.fecha, x.entrada]), [[abierta.id, "2025-11-05", "09:00"]]);
      await assert.rejects(cargarLiquidacion(db, ADM, O, sel), /sin salida/);
      await assert.rejects(corregirSalida(db, R, O, abierta.id, "13:00"), AccesoDenegado, "recepción no corrige");
      await assert.rejects(corregirSalida(db, ADM, O, abierta.id, "08:00"), /después de la entrada/);
      await assert.rejects(corregirSalida(db, ADM, O, abierta.id, "25:00"), /hora de salida/);
      await corregirSalida(db, ADM, O, abierta.id, "13:00");
      await assert.rejects(corregirSalida(db, ADM, O, p1.id, "23:00", en("2025-11-04", "20:00")), /todavía no pasó/);
      p = await propuestaLiquidacion(db, ADM, O, sel);
      assert.deepEqual(p.horas.map(h => [h.fecha, h.minutos, h.monto]), [["2025-11-04", 510, $(42_500)], ["2025-11-05", 240, $(20_000)]]);
      const id = (await cargarLiquidacion(db, ADM, O, sel)).id;
      const l = await obtenerLiquidacion(db, F, O, id);
      assert.deepEqual([l.total, l.horas, l.lineas.map(x => [x.tipo, x.fecha, x.cantidad])], [$(62_500), $(62_500), [["HORAS", "2025-11-04", 510], ["HORAS", "2025-11-05", 240]]]);
      const aud = await db.auditLog.findFirst({ where: { organizacionId: O, accion: "staff.presencia.corregir_salida" } });
      assert.equal((aud?.datos as { antes: string | null } | null)?.antes, null);
      // Rechazada, se puede volver a cargar con las mismas presencias.
      await rechazarLiquidacion(db, F, O, id, "Revisar horas");
      assert.equal((await propuestaLiquidacion(db, ADM, O, sel)).generado, $(62_500));
    });

    await t.test("la base protege modalidades y líneas", async () => {
      const m = await db.modalidadPagoStaff.findFirstOrThrow({ where: { organizacionId: O, profesionalId: dani } });
      await assert.rejects(db.modalidadPagoStaff.update({ where: { id: m.id }, data: { sueldoMensual: "1" } }), /no se edita/);
      await assert.rejects(db.modalidadPagoStaff.delete({ where: { id: m.id } }), /no se edita ni se borra/);
      await assert.rejects(db.modalidadPagoStaff.create({ data: { organizacionId: O, sedeId: centro, profesionalId: dani, tipo: "HORA", sueldoMensual: "100", desde: new Date("2026-01-01"), creadaPorId: F } }), /ModalidadPagoStaff_forma/);
      const base = { organizacionId: O, liquidacionId: liqDani, porcentaje: null };
      await assert.rejects(db.lineaLiquidacion.create({ data: { ...base, tipo: "SUELDO", base: "1000", monto: "500", desde: new Date("2025-11-20"), hasta: new Date("2025-12-05"), cantidad: 16 } }), /LineaLiquidacion_forma/, "un tramo de sueldo es de un solo mes");
      await assert.rejects(db.lineaLiquidacion.create({ data: { ...base, tipo: "SUELDO", base: "1000", monto: "1500", desde: new Date("2025-11-01"), hasta: new Date("2025-11-30"), cantidad: 30 } }), /LineaLiquidacion_forma/, "no más que el sueldo");
      await assert.rejects(db.lineaLiquidacion.create({ data: { ...base, tipo: "AJUSTE_MANUAL", base: "100", monto: "-100" } }), /LineaLiquidacion_forma/, "un ajuste manual lleva motivo");
      await assert.rejects(db.lineaLiquidacion.create({ data: { ...base, tipo: "HORAS", base: "100", monto: "100", desde: new Date("2025-11-01"), hasta: new Date("2025-11-02"), cantidad: 60 } }), /LineaLiquidacion_forma/, "horas de un solo día");
    });
  } finally {
    await db.$disconnect();
  }
});

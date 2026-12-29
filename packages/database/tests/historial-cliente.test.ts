import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente, vincularCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { corregirProfesionalVenta } from "../src/correcciones-profesional.ts";
import { guardarNotaAtencion, historialCliente } from "../src/historial-cliente.ts";
import { mcpVerClienta } from "../src/mcp.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { asignarClienteReserva, cancelarReserva, marcarAtendida, marcarAusente, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { anularVenta, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const ahora = new Date("2099-10-01T12:00:00Z");
// Martes.
const [D1, D2, D3, D4, D5] = ["2099-10-06", "2099-10-13", "2099-10-20", "2099-10-27", "2099-11-03"] as const;
const en = (fecha: string, hora: number) => aUtc(fecha, hora * 60, TZ);

test("historial de servicios de la clienta (doc 65)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db), otra = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id, sur = a.sur.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const servicio = async (nombre: string, precio: string) => {
      const id = (await guardarServicio(db, M, O, { categoriaId: nails, nombre, duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
      for (const s of [centro, sur]) await guardarServicioSede(db, M, O, s, id, { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true, precio });
      return id;
    };
    const semi = await servicio("Semi", "10000"), pies = await servicio("Pies", "8000");
    for (const s of [centro, sur]) await guardarHorarioSede(db, M, O, s, semanaDesdeTextos({ 2: "06:00-23:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const persona = async (nombre: string, sedeId: string) => {
      const id = (await crearProfesional(db, M, O, sedeId, { nombre })).id;
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds: [semi, pies] });
      await guardarHorarioProfesional(db, M, O, id, sedeId, semanaDesdeTextos({ 2: "06:00-23:00" }));
      return id;
    };
    const ana = await persona("Ana", centro), bea = await persona("Bea", centro), sol = await persona("Sol", sur);
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", telefono: "1144445555" })).id;
    const ajena = (await crearCliente(db, R, O, centro, { nombre: "Ajena", telefono: "1144446666" })).id;

    type Quien = { clienteId: string } | { clienteProvisional: string };
    const tomar = async (quien: Quien, fecha: string, hora: number, servicioId: string, profesionalId: string, sedeId: string = centro) =>
      (await tomarTurno(db, sedeId === centro ? R : M, O, { sedeId, fecha, canal: "RECEPCION", ...quien, items: [{ servicioId, profesionalId }], inicio: en(fecha, hora) }, ahora)).reservaId;
    const atender = async (...x: Parameters<typeof tomar>) => {
      const id = await tomar(...x);
      await marcarAtendida(db, x[5] === sur ? M : R, O, id, en(x[1], x[2]));
      return id;
    };
    const cobrar = (reservaId: string, total: string, servicios?: Parameters<typeof registrarVenta>[3]["servicios"]) =>
      registrarVenta(db, R, O, { sedeId: centro, reservaId, productos: [], ...(servicios ? { servicios } : {}), cobros: [{ medio: "TARJETA_DEBITO", monto: total }], claveIdempotencia: randomUUID() });
    const ver = (actor = R) => historialCliente(db, actor, O, lucia);
    const plano = (h: Awaited<ReturnType<typeof ver>>) => h.visitas.map(v => [v.fecha, v.turnos.flatMap(x => x.servicios.map(s => `${s.servicio} · ${s.profesional} · ${s.precio}`))]);

    await t.test("sin visitas: vacío", async () => {
      assert.deepEqual(await ver(), { resumen: { visitas: 0, ultima: null, servicio: null, profesional: null, ausencias: 0, cancelaciones: 0 }, visitas: [], perdidos: [] });
    });

    await t.test("dos turnos del mismo día son una visita; lo ajeno y lo que falta atender no aparece", async () => {
      await atender({ clienteId: lucia }, D1, 12, pies, bea);
      await atender({ clienteId: lucia }, D1, 10, semi, ana);
      await atender({ clienteId: ajena }, D1, 15, semi, ana);
      await tomar({ clienteId: lucia }, D5, 10, semi, ana);
      assert.deepEqual(plano(await ver()), [[D1, ["Semi · Ana · 10000.00", "Pies · Bea · 8000.00"]]]);
    });

    await t.test("cobrado: manda la venta, con la profesional corregida; si se anula, vuelve al turno", async () => {
      const reservaId = await atender({ clienteId: lucia }, D2, 10, semi, ana);
      const { id } = await cobrar(reservaId, "10000");
      const item = await db.ventaItem.findFirstOrThrow({ where: { ventaId: id } });
      await corregirProfesionalVenta(db, ADM, O, { ventaItemId: item.id, profesionalId: bea, figuraId: ana, motivo: "La hizo Bea" });
      let h = await ver();
      assert.deepEqual(plano(h)[0], [D2, ["Semi · Bea · 10000.00"]]);
      assert.equal(h.visitas[0]!.turnos[0]!.ventaId, id);
      await anularVenta(db, R, O, id, { motivo: "Se cargó dos veces", reponerStock: false });
      h = await ver();
      assert.deepEqual([plano(h)[0], h.visitas[0]!.turnos[0]!.ventaId], [[D2, ["Semi · Ana · 10000.00"]], null]);
    });

    await t.test("ausente y cancelado van aparte; el reprogramado no cuenta dos veces", async () => {
      const falta = await tomar({ clienteId: lucia }, D3, 10, semi, ana);
      await marcarAusente(db, R, O, falta, en(D3, 12));
      const cancelado = await tomar({ clienteId: lucia }, D3, 14, pies, ana);
      await cancelarReserva(db, R, O, cancelado, "No puede venir", ahora);
      const movido = await tomar({ clienteId: lucia }, D3, 16, pies, ana);
      await reprogramarReserva(db, R, O, movido, { inicio: en(D3, 18), fecha: D3 }, ahora);
      const h = await ver();
      assert.deepEqual(h.perdidos.map(p => [p.estado, p.fecha, p.servicios]), [["CANCELADA", D3, ["Pies"]], ["AUSENTE", D3, ["Semi"]]]);
      assert.deepEqual([h.resumen.visitas, h.resumen.ausencias, h.resumen.cancelaciones], [2, 1, 1]);
    });

    await t.test("sin ficha no aparece; al asignarla, sí", async () => {
      const id = await atender({ clienteProvisional: "Lu" }, D4, 10, semi, ana);
      assert.equal((await ver()).resumen.visitas, 2);
      await asignarClienteReserva(db, R, O, id, lucia);
      const { resumen } = await ver();
      assert.deepEqual([resumen.visitas, resumen.ultima, resumen.servicio, resumen.profesional], [3, D4, { nombre: "Semi", veces: 3 }, { nombre: "Ana", veces: 3 }]);
    });

    await t.test("cada uno ve solo sus sedes (D13); el staff y otra organización, nada", async () => {
      await vincularCliente(db, M, O, lucia, sur);
      await atender({ clienteId: lucia }, D4, 12, pies, sol, sur);
      assert.equal((await ver()).visitas.some(v => v.sedeId === sur), false);
      const master = await ver(M);
      // El mismo día en dos sedes son dos visitas.
      assert.deepEqual(master.visitas.filter(v => v.fecha === D4).map(v => v.sedeId).sort(), [centro, sur].sort());
      await assert.rejects(ver(a.profesional.id), AccesoDenegado);
      await assert.rejects(historialCliente(db, otra.master.id, otra.org.id, lucia), AccesoDenegado);
      const mcp = (await mcpVerClienta(db, R, O, lucia)).historial;
      assert.deepEqual([mcp.visitas, mcp.ultimasVisitas[0]], [3, { fecha: D4, sede: a.centro.nombre, servicios: [{ servicio: "Semi", profesional: "Ana", precio: "10000.00", sinCargo: null }], notas: [] }]);
    });

    await t.test("nota por turno: quién y cuándo, sin pisar lo de otra persona, y sin el texto en la auditoría", async () => {
      const turno = async (actor = R) => (await ver(actor)).visitas.find(v => v.fecha === D1)!.turnos[0]!;
      const { reservaId } = await turno();
      const anotar = (texto: string, anterior = "", actor = R, id = reservaId, org = O) => guardarNotaAtencion(db, actor, org, { reservaId: id, texto, anterior });
      assert.deepEqual([(await turno()).nota, (await turno()).puedeAnotar], [null, true]);
      await anotar("  Tono 042\r\nCuadradas ");
      const nota = (await turno()).nota!;
      assert.deepEqual([nota.texto, nota.autor], ["Tono 042\nCuadradas", "recepcion"]);
      await assert.rejects(anotar("Otra"), /cambió la nota/, "no pisa la que ya estaba");
      await anotar("Tono 050", "Tono 042\r\nCuadradas", ADM);
      assert.deepEqual([(await turno()).nota!.texto, (await turno()).nota!.autor], ["Tono 050", "admin"]);
      await assert.rejects(anotar("Vieja", "Tono 042\nCuadradas"), /cambió la nota/);
      await assert.rejects(anotar("x".repeat(1001), "Tono 050"), /hasta 1000/);
      await assert.rejects(anotar("x", "", a.profesional.id), AccesoDenegado);
      await assert.rejects(anotar("x", "", otra.master.id, reservaId, otra.org.id), AccesoDenegado);
      const enSur = (await ver(M)).visitas.find(v => v.sedeId === sur)!.turnos[0]!.reservaId;
      await assert.rejects(anotar("x", "", R, enSur), AccesoDenegado, "otra sede");
      const pendiente = await db.reserva.findFirstOrThrow({ where: { clienteId: lucia, estado: "CONFIRMADA" } });
      await assert.rejects(anotar("x", "", R, pendiente.id), /turno atendido/);
      assert.deepEqual((await mcpVerClienta(db, R, O, lucia)).historial.ultimasVisitas.at(-1)!.notas, ["«Tono 050»"]);
      await anotar(" ", "Tono 050");
      assert.equal((await turno()).nota, null);
      const log = await db.auditLog.findMany({ where: { accion: "reserva.nota", entidadId: reservaId }, orderBy: { createdAt: "asc" } });
      assert.deepEqual(log.map(l => l.datos), [{ accion: "crear" }, { accion: "editar" }, { accion: "borrar" }]);
    });
  } finally {
    await db.$disconnect();
  }
});

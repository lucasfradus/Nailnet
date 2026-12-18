import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { createDatabase } from "../src/client.ts";
import { crearFixture } from "../prisma/fixture.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, crearSkill, crearTipoRecurso, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { publicarConsentimiento } from "../src/clientes.ts";
import { crearExcepcion, crearProfesional } from "../src/profesionales.ts";
import {
  TOOLS_ESCRITURA, mcpActualizarContactoClienta, mcpActualizarObservacionesClienta, mcpActualizarServicioEnSede, mcpBloquearAgenda,
  mcpCambiarJornada, mcpCargarFeriado, mcpConfirmarCambioPrecios, mcpCrearServicio, mcpEditarServicio, mcpPrepararCambioPrecios,
  mcpQuitarFeriado, toolsEscrituraVisibles,
} from "../src/mcp.ts";
import { conOrigen } from "../src/origen.ts";

// Conector MCP, etapa 4 (doc 38). Fixture: franquiciado A = Centro y Norte; admin = Centro; recepción = Centro y Norte.

test("conector MCP: tools de escritura", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const f = await crearFixture(db);
    const o = f.org.id;
    const cat = (await crearCategoria(db, f.master.id, o, "Manos MCP"))!;
    const skill = (await crearSkill(db, f.master.id, o, "Semi MCP"))!;
    const cabina = (await crearTipoRecurso(db, f.master.id, o, "Cabina MCP"))!;
    await publicarConsentimiento(db, f.master.id, o, { tipo: "PRACTICA", clave: "semi-mcp", titulo: "Semi", texto: "Declaro conocer los cuidados del esmaltado semipermanente." });
    const servicio = async (nombre: string, precio: string, sena: { tipo: "FIJA"; valor: string } | null = null) => {
      const s = (await guardarServicio(db, f.master.id, o, {
        categoriaId: cat.id, nombre, duracionMinutos: 45, bufferAntesMinutos: 5, bufferDespuesMinutos: 10, sena: null, activo: true,
        skillIds: [skill.id], recursos: [{ tipoRecursoId: cabina.id, cantidad: 1 }], consentimientos: ["semi-mcp"],
      }))!;
      await guardarServicioSede(db, f.master.id, o, f.centro.id, s.id, { habilitado: true, precio, duracionMinutos: null, sena, reservableOnline: true });
      return s.id;
    };
    const semi = await servicio("Semi MCP", "10000");
    const kapping = await servicio("Kapping MCP", "6000", { tipo: "FIJA", valor: "5000" });
    const precioEn = async (servicioId: string) => (await db.servicioSede.findUniqueOrThrow({ where: { servicioId_sedeId: { servicioId, sedeId: f.centro.id } } })).precio?.toFixed(2);

    await t.test("cada tool de escritura aparece solo para quien tiene el permiso", async () => {
      const todas = Object.keys(TOOLS_ESCRITURA).sort();
      assert.deepEqual((await toolsEscrituraVisibles(db, f.master.id, o)).sort(), todas);
      assert.deepEqual((await toolsEscrituraVisibles(db, f.admin.id, o)).sort(), todas);
      assert.deepEqual((await toolsEscrituraVisibles(db, f.recepcion.id, o)).sort(), ["actualizar_contacto_clienta", "actualizar_observaciones_clienta"]);
      assert.deepEqual(await toolsEscrituraVisibles(db, f.profesional.id, o), []);
    });

    await t.test("editar la duración conserva habilidades, recursos y consentimientos", async () => {
      await mcpEditarServicio(db, f.master.id, o, semi, { duracionMinutos: 60 });
      const s = await db.servicio.findUniqueOrThrow({ where: { id: semi }, include: { skills: true, recursos: true, consentimientos: true } });
      assert.equal(s.duracionMinutos, 60);
      assert.equal(s.bufferAntesMinutos, 5);
      assert.deepEqual(s.skills.map(x => x.skillId), [skill.id]);
      assert.deepEqual(s.recursos.map(x => [x.tipoRecursoId, x.cantidad]), [[cabina.id, 1]]);
      assert.deepEqual(s.consentimientos.map(x => x.clave), ["semi-mcp"]);
      const editado = await db.auditLog.findFirstOrThrow({ where: { organizacionId: o, accion: "catalogo.servicio.editar", entidadId: semi }, orderBy: { createdAt: "desc" } });
      assert.deepEqual((editado.datos as { cambios: unknown }).cambios, { duracionMinutos: { antes: 45, despues: 60 } }, "la auditoría guarda solo lo que cambió, con el valor anterior");
      // El admin de sede no edita un servicio global.
      await assert.rejects(mcpEditarServicio(db, f.admin.id, o, semi, { duracionMinutos: 30 }), AccesoDenegado);
    });

    await t.test("crear un servicio propio y ponerle precio en la sede, tocando solo lo pedido", async () => {
      const nuevo = await mcpCrearServicio(db, f.admin.id, o, { alcance: "SEDE", nombre: "Esculpidas MCP", categoria: "manos mcp", duracionMinutos: 90 });
      await assert.rejects(mcpCrearServicio(db, f.admin.id, o, { alcance: "GLOBAL", nombre: "Global MCP", categoria: "Manos MCP", duracionMinutos: 30 }), AccesoDenegado);
      await mcpActualizarServicioEnSede(db, f.admin.id, o, { servicioId: nuevo.servicioId, precio: "20000", habilitado: true });
      const r = await mcpActualizarServicioEnSede(db, f.admin.id, o, { servicioId: nuevo.servicioId, precio: "21000" });
      assert.equal(r.ahora.precio, "21000");
      assert.equal(r.ahora.habilitado, true, "cambiar el precio no deshabilita");
      const enSede = await db.auditLog.findFirstOrThrow({ where: { organizacionId: o, accion: "catalogo.sede", entidadId: nuevo.servicioId }, orderBy: { createdAt: "desc" } });
      assert.deepEqual((enSede.datos as { cambios: unknown }).cambios, { precio: { antes: "20000.00", despues: "21000.00" } });
      const kap = await mcpActualizarServicioEnSede(db, f.admin.id, o, { servicioId: kapping, duracionMinutos: 50 });
      assert.equal(kap.ahora.precio, "6000.00");
      assert.equal(kap.ahora.sena, "$ 5000.00", "la seña de la sede se conserva");
      assert.equal(kap.ahora.reservableOnline, true);
      await assert.rejects(mcpActualizarServicioEnSede(db, f.admin.id, o, { sedeId: f.sur.id, servicioId: semi, precio: "1" }), AccesoDenegado);
    });

    await t.test("corregir el teléfono conserva el documento", async () => {
      const c = await db.cliente.create({ data: { organizacionId: o, nombre: "Ana", apellido: "MCP", telefono: "1155550100", email: "ana.mcp@example.com", tipoDocumento: "DNI", documento: "30123456" }, select: { id: true } });
      await db.clienteSede.create({ data: { organizacionId: o, clienteId: c.id, sedeId: f.centro.id, observaciones: "Prefiere tonos nude" } });
      await mcpActualizarContactoClienta(db, f.recepcion.id, o, c.id, { telefono: "1155550199" });
      const despues = await db.cliente.findUniqueOrThrow({ where: { id: c.id } });
      assert.equal(despues.telefono, "1155550199");
      assert.equal(despues.documento, "30123456");
      assert.equal(despues.tipoDocumento, "DNI");
      assert.equal(despues.email, "ana.mcp@example.com");
      const contacto = await db.auditLog.findFirstOrThrow({ where: { organizacionId: o, accion: "cliente.actualizar", entidadId: c.id } });
      assert.deepEqual(contacto.datos, { campos: ["telefono"] }, "qué cambió, sin los valores: la auditoría de clientas no guarda datos personales");
      const obs = await mcpActualizarObservacionesClienta(db, f.recepcion.id, o, { clienteId: c.id, sedeId: f.centro.id, texto: "Alérgica al látex", modo: "AGREGAR" });
      assert.equal(obs.observaciones, "«Prefiere tonos nude Alérgica al látex»");
      assert.equal((await db.clienteSede.findFirstOrThrow({ where: { clienteId: c.id } })).observaciones, "Prefiere tonos nude\nAlérgica al látex");
      const nota = await db.auditLog.findFirstOrThrow({ where: { organizacionId: o, accion: "cliente.observaciones", entidadId: c.id } });
      assert.deepEqual(nota.datos, { sedeId: f.centro.id, campos: ["observaciones"] });
    });

    await t.test("cambio masivo: vista previa, todo o nada, una sola vez y 10 minutos", async () => {
      // +10 % sobre la categoría, con el redondeo de la sede ($100 hacia abajo por defecto).
      const previa = await mcpPrepararCambioPrecios(db, f.admin.id, o, { filtro: { categoria: "Manos MCP" }, ajuste: { porcentaje: "10" } });
      assert.deepEqual(previa.servicios.find(s => s.servicio === "Semi MCP"), { servicio: "Semi MCP", actual: "10000.00", nuevo: "11000.00" });
      assert.equal(await precioEn(semi), "10000.00", "la vista previa no cambia nada");
      await assert.rejects(mcpConfirmarCambioPrecios(db, f.recepcion.id, o, previa.token), AccesoDenegado, "solo quien la pidió");
      await conOrigen("MCP", () => mcpConfirmarCambioPrecios(db, f.admin.id, o, previa.token));
      assert.equal(await precioEn(semi), "11000.00");
      assert.equal(await precioEn(kapping), "6600.00");
      await assert.rejects(mcpConfirmarCambioPrecios(db, f.admin.id, o, previa.token), DatosInvalidos, "una sola vez");
      const log = await db.auditLog.findFirstOrThrow({ where: { organizacionId: o, accion: "catalogo.precios.masivo" }, orderBy: { createdAt: "desc" } });
      assert.equal(log.origen, "MCP");

      // Un precio que cambió entre la vista previa y la confirmación: no se aplica nada.
      const otra = await mcpPrepararCambioPrecios(db, f.admin.id, o, { filtro: { servicioIds: [semi, kapping] }, ajuste: { monto: "500" } });
      await guardarServicioSede(db, f.admin.id, o, f.centro.id, semi, { habilitado: true, precio: "12000", duracionMinutos: null, sena: null, reservableOnline: true });
      await assert.rejects(mcpConfirmarCambioPrecios(db, f.admin.id, o, otra.token), (e: unknown) => e instanceof DatosInvalidos && e.message.includes("Semi MCP"));
      assert.equal(await precioEn(semi), "12000.00");
      assert.equal(await precioEn(kapping), "6600.00", "todo o nada: el otro tampoco cambió");

      // Todo o nada también si un precio nuevo deja la seña afuera.
      const baja = await mcpPrepararCambioPrecios(db, f.admin.id, o, { filtro: { servicioIds: [semi, kapping] }, ajuste: { monto: "-2000" } });
      await assert.rejects(mcpConfirmarCambioPrecios(db, f.admin.id, o, baja.token), (e: unknown) => e instanceof DatosInvalidos && e.message.includes("Kapping MCP"));
      assert.equal(await precioEn(semi), "12000.00");

      // Vence a los 10 minutos.
      const vieja = await mcpPrepararCambioPrecios(db, f.admin.id, o, { filtro: { servicioIds: [semi] }, ajuste: { porcentaje: "5" } }, new Date(Date.now() - 11 * 60_000));
      await assert.rejects(mcpConfirmarCambioPrecios(db, f.admin.id, o, vieja.token), (e: unknown) => e instanceof DatosInvalidos && e.message.includes("venció"));
      assert.equal(await precioEn(semi), "12000.00");
    });

    await t.test("bloqueos y feriados: idempotentes, en la zona de la sede y con origen MCP", async () => {
      const prof = (await crearProfesional(db, f.admin.id, o, f.centro.id, { nombre: "Lu MCP" }))!;
      const a = await conOrigen("MCP", () => mcpBloquearAgenda(db, f.admin.id, o, { profesionalId: prof.id, desde: "2027-01-10", hasta: "2027-01-12", motivo: "Vacaciones" }));
      assert.equal(a.desde, "2027-01-10 00:00");
      assert.equal(a.hasta, "2027-01-13 00:00");
      const b = await mcpBloquearAgenda(db, f.admin.id, o, { profesionalId: prof.id, desde: "2027-01-10", hasta: "2027-01-12" });
      assert.equal(b.bloqueoId, a.bloqueoId, "el reintento devuelve el mismo bloqueo");
      assert.equal(await db.bloqueoAgenda.count({ where: { profesionalId: prof.id } }), 1);
      const log = await db.auditLog.findFirstOrThrow({ where: { organizacionId: o, accion: "profesional.bloqueo.crear" }, orderBy: { createdAt: "desc" } });
      assert.equal(log.origen, "MCP");
      assert.deepEqual(log.datos, { bloqueoId: a.bloqueoId, inicio: "2027-01-10T03:00:00.000Z", fin: "2027-01-13T03:00:00.000Z" }, "sin el motivo: puede ser de salud");

      const fer = await mcpCargarFeriado(db, f.admin.id, o, { fecha: "2027-02-15", motivo: "Carnaval" });
      assert.equal((await mcpCargarFeriado(db, f.admin.id, o, { fecha: "2027-02-15" })).excepcionId, fer.excepcionId);
      const corto = await mcpCargarFeriado(db, f.admin.id, o, { fecha: "2027-02-16", horario: "10:00-14:00" });
      assert.equal(corto.horario, "10:00-14:00");
      await mcpQuitarFeriado(db, f.admin.id, o, corto.excepcionId);
      // Feriado parcial (doc 15): tramo cerrado sobre el horario normal.
      const desde = await mcpCargarFeriado(db, f.admin.id, o, { fecha: "2027-02-18", cerradoDesde: "13:00", motivo: "Medio día" });
      assert.equal(desde.horario, "Cerrado desde las 13:00");
      assert.equal((await mcpCargarFeriado(db, f.admin.id, o, { fecha: "2027-02-19", cerradoHasta: "11:30" })).horario, "Cerrado hasta las 11:30");
      const fila = await db.excepcionHorario.findUniqueOrThrow({ where: { id: desde.excepcionId } });
      assert.deepEqual([fila.cerrado, fila.cierreParcial, fila.inicioMinutos, fila.finMinutos], [false, true, 780, 1440]);
      await assert.rejects(mcpCargarFeriado(db, f.admin.id, o, { fecha: "2027-02-20", horario: "10:00-14:00", cerradoDesde: "13:00" }), DatosInvalidos);
      const deLaOrg = await crearExcepcion(db, f.master.id, o, { sedeId: null, fecha: "2027-03-24", rango: null });
      await assert.rejects(mcpQuitarFeriado(db, f.master.id, o, deLaOrg.id), DatosInvalidos);
      await assert.rejects(mcpCargarFeriado(db, f.recepcion.id, o, { sedeId: f.centro.id, fecha: "2027-02-17" }), AccesoDenegado);
    });

    await t.test("cambiar la jornada toca solo los días pedidos", async () => {
      const prof = (await crearProfesional(db, f.admin.id, o, f.centro.id, { nombre: "Mar MCP" }))!;
      await mcpCambiarJornada(db, f.admin.id, o, { profesionalId: prof.id, dias: { lunes: "10:00-19:00", martes: "10:00-14:00, 15:00-19:00" } });
      const r = await mcpCambiarJornada(db, f.admin.id, o, { profesionalId: prof.id, dias: { martes: "no trabaja", sabado: "09:00-13:00" } });
      assert.deepEqual(r.jornada, { lunes: "10:00-19:00", sábado: "09:00-13:00" });
      const jornada = await db.auditLog.findFirstOrThrow({ where: { organizacionId: o, accion: "profesional.horario", entidadId: prof.id }, orderBy: { createdAt: "desc" } });
      const cambios = (jornada.datos as { cambios: Record<string, { antes: string; despues: string }> }).cambios;
      assert.deepEqual(Object.keys(cambios).sort(), ["martes", "sábado"], "solo los días que cambiaron");
      assert.equal(cambios.martes!.despues, "no trabaja");
      assert.deepEqual(cambios.sábado, { antes: "no trabaja", despues: "09:00-13:00" });
    });
  } finally {
    await db.$disconnect();
  }
});

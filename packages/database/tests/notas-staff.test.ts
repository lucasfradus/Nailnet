import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { contarIncidenciasAbiertas, detalleIncidencia, listarIncidencias, registrarAccionIncidencia } from "../src/incidencias.ts";
import { enviarNotaStaff, misNotasStaff } from "../src/notas-staff.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { crearFixture } from "../prisma/fixture.ts";

test("notas del staff a la administración (doc 63)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const b = await crearFixture(db);
    const O = a.org.id, STAFF = a.profesional.id, ADM = a.admin.id, centro = a.centro.id;

    await t.test("sin ficha vinculada no hay notas", async () => {
      assert.equal(await misNotasStaff(db, STAFF, O), null);
      await assert.rejects(enviarNotaStaff(db, STAFF, O, { sedeId: centro, texto: "Falta crema" }), AccesoDenegado);
    });

    const ana = (await crearProfesional(db, a.master.id, O, centro, { nombre: "Ana", apellido: "Pérez" })).id;
    await db.profesional.update({ where: { id: ana }, data: { usuarioId: STAFF } });
    const { id } = await enviarNotaStaff(db, STAFF, O, { sedeId: centro, texto: "  Falta crema\n descontracturante " });

    await t.test("a la administración le aparece quién, qué y cuándo", async () => {
      const { incidencias, fuentes } = await listarIncidencias(db, ADM, O);
      assert.ok(fuentes.includes("NOTA"));
      const i = incidencias.find(x => x.id === id)!;
      assert.deepEqual([i.fuente, i.tipo, i.estado, i.sede, i.nota], ["NOTA", "NOTA_STAFF", "ABIERTA", "Centro", { texto: "Falta crema descontracturante", profesional: { id: ana, nombre: "Ana Pérez" } }]);
      assert.ok(Math.abs(Date.now() - i.desde.getTime()) < 60_000);
      assert.deepEqual(i.acciones, ["REVISADA", "RESUELTA"]);
      assert.equal(await contarIncidenciasAbiertas(db, ADM, O), 1);
      for (const u of [a.master.id, a.franquiciado.id]) assert.ok((await listarIncidencias(db, u, O, { fuente: "NOTA" })).incidencias.some(x => x.id === id));
    });

    await t.test("recepción, el staff y otra organización no la ven ni la operan", async () => {
      const r = await listarIncidencias(db, a.recepcion.id, O);
      assert.ok(!r.fuentes.includes("NOTA") && !r.incidencias.some(x => x.id === id));
      assert.equal(await contarIncidenciasAbiertas(db, a.recepcion.id, O), 0);
      assert.deepEqual((await listarIncidencias(db, a.recepcion.id, O, { fuente: "NOTA" })).incidencias, []);
      for (const [u, org] of [[a.recepcion.id, O], [STAFF, O], [b.master.id, b.org.id]] as const) {
        await assert.rejects(detalleIncidencia(db, u, org, "NOTA", id), AccesoDenegado);
        await assert.rejects(registrarAccionIncidencia(db, u, org, { fuente: "NOTA", id, accion: "RESUELTA", nota: "" }), AccesoDenegado);
      }
    });

    await t.test("quien es administración en una sede y recepción en otra ve solo las notas de la que administra", async () => {
      await db.profesionalSede.create({ data: { organizacionId: O, profesionalId: ana, sedeId: a.norte.id } });
      const norte = await enviarNotaStaff(db, STAFF, O, { sedeId: a.norte.id, texto: "Faltan toallas" });
      await db.asignacionRol.create({ data: { organizacionId: O, usuarioId: ADM, rol: "RECEPCIONISTA", alcance: "SEDE", sedeId: a.norte.id } });
      const vistas = (await listarIncidencias(db, ADM, O, { fuente: "NOTA" })).incidencias.map(x => x.id);
      assert.deepEqual(vistas, [id]);
      await assert.rejects(detalleIncidencia(db, ADM, O, "NOTA", norte.id), AccesoDenegado);
    });

    await t.test("quien la escribió ve en qué quedó", async () => {
      const estado = async () => (await misNotasStaff(db, STAFF, O))!.notas.find(n => n.id === id)!.estado;
      const accion = (x: string) => registrarAccionIncidencia(db, ADM, O, { fuente: "NOTA", id, accion: x, nota: "" });
      assert.equal(await estado(), "ABIERTA");
      await accion("REVISADA");
      assert.equal(await estado(), "EN_SEGUIMIENTO");
      await accion("RESUELTA");
      assert.equal(await estado(), "RESUELTA");
      assert.ok(!(await listarIncidencias(db, ADM, O)).incidencias.some(x => x.id === id), "sale de pendientes");
      assert.ok((await listarIncidencias(db, ADM, O, { estado: "resueltas" })).incidencias.some(x => x.id === id));
      await accion("REABIERTA");
      assert.equal(await estado(), "ABIERTA");
      assert.equal((await detalleIncidencia(db, ADM, O, "NOTA", id)).historial.length, 3);
      await assert.rejects(accion("REINTENTADA"), DatosInvalidos);
    });

    await t.test("una nota sin resolver no se pierde detrás de las nuevas", async () => {
      const vieja = await db.notaStaff.create({ data: { organizacionId: O, sedeId: centro, profesionalId: ana, autorId: STAFF, texto: "Vieja y pendiente", createdAt: new Date(Date.now() - 90 * 86_400_000) } });
      const desde = Date.now() - 86_400_000;
      await db.notaStaff.createMany({ data: Array.from({ length: 205 }, (_, i) => ({ organizacionId: O, sedeId: centro, profesionalId: ana, autorId: STAFF, texto: `Nota ${i}`, createdAt: new Date(desde + i) })) });
      const lista = (await listarIncidencias(db, ADM, O, { fuente: "NOTA" })).incidencias;
      assert.equal(lista.length, 207);
      assert.ok(lista.some(x => x.id === vieja.id));
    });

    await t.test("validaciones: texto, sede donde trabaja y nota inmutable", async () => {
      await assert.rejects(enviarNotaStaff(db, STAFF, O, { sedeId: centro, texto: "  a " }), DatosInvalidos);
      await assert.rejects(enviarNotaStaff(db, STAFF, O, { sedeId: centro, texto: "x".repeat(501) }), DatosInvalidos);
      await assert.rejects(enviarNotaStaff(db, STAFF, O, { sedeId: a.sur.id, texto: "Falta crema" }), DatosInvalidos);
      await assert.rejects(enviarNotaStaff(db, ADM, O, { sedeId: centro, texto: "Falta crema" }), AccesoDenegado);
      await assert.rejects(db.notaStaff.update({ where: { id }, data: { texto: "Otra cosa" } }));
      await assert.rejects(db.notaStaff.delete({ where: { id } }));
      await db.profesional.update({ where: { id: ana }, data: { activo: false } });
      await assert.rejects(enviarNotaStaff(db, STAFF, O, { sedeId: centro, texto: "Falta crema" }), DatosInvalidos);
    });
  } finally { await db.$disconnect(); }
});

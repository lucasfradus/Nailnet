import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { catalogoSede, crearCategoria, guardarImagenServicio, guardarServicio, guardarServicioSede, guardarSimultaneos, listarCatalogo, renombrarServicio, type DatosServicio } from "../src/catalogo.ts";
import { crearProfesional, guardarHabilidades, vincularSede } from "../src/profesionales.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Catálogo por sede (D23, doc 37). Fixture: franquiciado A = Centro y Norte; admin = Centro; Sur es de B.
test("servicios propios de cada sede", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const cat = (await crearCategoria(db, a.master.id, a.org.id, "Nails"))!;
    const datos = (nombre: string, extra: Partial<DatosServicio> = {}): DatosServicio => ({
      categoriaId: cat.id, nombre, duracionMinutos: 30, bufferAntesMinutos: 0, bufferDespuesMinutos: 0,
      sena: null, activo: true, skillIds: [], recursos: [], consentimientos: [], ...extra,
    });
    const precio = { habilitado: true, precio: "10000", duracionMinutos: null, sena: null, reservableOnline: true };
    const global = (await guardarServicio(db, a.master.id, a.org.id, datos("Esmaltado")))!.id;
    let deCentro = "", deNorte = "";

    await t.test("cada uno crea en las sedes que cubre", async () => {
      deCentro = (await guardarServicio(db, a.admin.id, a.org.id, datos("Kapping Centro", { sedeId: a.centro.id })))!.id;
      await assert.rejects(guardarServicio(db, a.admin.id, a.org.id, datos("X", { sedeId: a.norte.id })), AccesoDenegado);
      await assert.rejects(guardarServicio(db, a.admin.id, a.org.id, datos("X")), AccesoDenegado, "el admin no crea globales");
      await assert.rejects(guardarServicio(db, a.franquiciado.id, a.org.id, datos("X")), AccesoDenegado, "el franquiciado tampoco");
      deNorte = (await guardarServicio(db, a.franquiciado.id, a.org.id, datos("Kapping Norte", { sedeId: a.norte.id })))!.id;
      await assert.rejects(guardarServicio(db, a.franquiciado.id, a.org.id, datos("X", { sedeId: a.sur.id })), AccesoDenegado);
      await assert.rejects(guardarServicio(db, a.recepcion.id, a.org.id, datos("X", { sedeId: a.centro.id })), AccesoDenegado);
      assert.ok(await guardarServicio(db, a.master.id, a.org.id, datos("Propio de Sur", { sedeId: a.sur.id })));
    });

    await t.test("edición completa según el alcance del servicio", async () => {
      await guardarServicio(db, a.admin.id, a.org.id, datos("Kapping gel Centro", { descripcion: "Con gel", sedeId: a.norte.id }), deCentro);
      const s = await db.servicio.findUniqueOrThrow({ where: { id: deCentro } });
      assert.deepEqual([s.nombre, s.descripcion, s.sedeId], ["Kapping gel Centro", "Con gel", a.centro.id], "el alcance no cambia al editar");
      await guardarServicio(db, a.franquiciado.id, a.org.id, datos("Kapping gel Centro", { duracionMinutos: 40 }), deCentro);
      await assert.rejects(guardarServicio(db, a.admin.id, a.org.id, datos("Otro"), deNorte), AccesoDenegado);
      await assert.rejects(guardarServicio(db, a.admin.id, a.org.id, datos("Esmaltado"), global), AccesoDenegado);
      await assert.rejects(guardarServicio(db, a.franquiciado.id, a.org.id, datos("Esmaltado"), global), AccesoDenegado);
      await guardarImagenServicio(db, a.admin.id, a.org.id, deCentro, null);
      await assert.rejects(guardarImagenServicio(db, a.admin.id, a.org.id, global, null), AccesoDenegado);
      await assert.rejects(db.servicio.update({ where: { id: deCentro }, data: { sedeId: null } }), "el trigger impide cambiar el alcance");
    });

    await t.test("nombres únicos dentro de lo que ve cada sede", async () => {
      await assert.rejects(guardarServicio(db, a.admin.id, a.org.id, datos("Esmaltado", { sedeId: a.centro.id })), DatosInvalidos);
      await assert.rejects(guardarServicio(db, a.master.id, a.org.id, datos("Kapping Norte")), /en la sede/);
      assert.ok(await guardarServicio(db, a.franquiciado.id, a.org.id, datos("Kapping gel Centro", { sedeId: a.norte.id })), "otra sede puede repetirlo");
      await assert.rejects(guardarServicio(db, a.admin.id, a.org.id, datos("Kapping gel Centro", { sedeId: a.centro.id })), DatosInvalidos);
    });

    await t.test("la administración renombra un global sin poder editarlo entero", async () => {
      await renombrarServicio(db, a.admin.id, a.org.id, global, "  Esmaltado   semipermanente ");
      assert.equal((await db.servicio.findUniqueOrThrow({ where: { id: global } })).nombre, "Esmaltado semipermanente");
      await renombrarServicio(db, a.franquiciado.id, a.org.id, global, "Esmaltado");
      await assert.rejects(renombrarServicio(db, a.recepcion.id, a.org.id, global, "X"), AccesoDenegado);
      await assert.rejects(renombrarServicio(db, a.admin.id, a.org.id, deNorte, "X"), AccesoDenegado, "un propio de otra sede, no");
      await assert.rejects(renombrarServicio(db, a.admin.id, a.org.id, global, "Kapping Norte"), /en la sede/, "un global no choca con propios de ninguna sede");
      await assert.rejects(renombrarServicio(db, a.admin.id, a.org.id, global, "   "), DatosInvalidos);
      const ultima = await db.auditLog.findFirstOrThrow({ where: { accion: "catalogo.servicio.renombrar", entidadId: global }, orderBy: { createdAt: "desc" } });
      assert.deepEqual(ultima.datos, { antes: "Esmaltado semipermanente", nombre: "Esmaltado" });
    });

    await t.test("cada uno ve los globales y los propios de sus sedes", async () => {
      const delAdmin = await listarCatalogo(db, a.admin.id, a.org.id);
      const servicios = delAdmin.categorias.flatMap(c => c.servicios);
      assert.deepEqual(servicios.map(s => [s.nombre, s.editable]).sort(), [["Esmaltado", false], ["Kapping gel Centro", true]]);
      assert.deepEqual([delAdmin.alcances.global, delAdmin.alcances.sedes.map(s => s.id)], [false, [a.centro.id]]);
      const delFranquiciado = await listarCatalogo(db, a.franquiciado.id, a.org.id);
      assert.equal(delFranquiciado.categorias.flatMap(c => c.servicios).length, 4, "Esmaltado, el homónimo de Centro y de Norte, y Kapping Norte");
      assert.equal(delFranquiciado.alcances.sedes.length, 2);
      const delMaster = await listarCatalogo(db, a.master.id, a.org.id);
      assert.equal(delMaster.categorias.flatMap(c => c.servicios).length, 5);
      assert.equal(delMaster.alcances.global, true);
    });

    await t.test("un propio solo existe en su sede", async () => {
      const norte = await catalogoSede(db, a.franquiciado.id, a.org.id, a.norte.id);
      assert.ok(!norte.servicios.some(s => s.id === deCentro));
      assert.ok(norte.servicios.find(s => s.id === deNorte)!.propio);
      await assert.rejects(guardarServicioSede(db, a.franquiciado.id, a.org.id, a.norte.id, deCentro, precio), AccesoDenegado);
      await guardarServicioSede(db, a.admin.id, a.org.id, a.centro.id, deCentro, precio);
      const centro = await catalogoSede(db, a.admin.id, a.org.id, a.centro.id);
      assert.equal(centro.servicios.find(s => s.id === deCentro)!.efectivo.habilitado, true);
      await assert.rejects(db.servicioSede.create({ data: { organizacionId: a.org.id, servicioId: deCentro, sedeId: a.norte.id } }), /otra sede/);
    });

    await t.test("simultáneos: un propio se combina con globales o propios de su sede", async () => {
      await guardarSimultaneos(db, a.admin.id, a.org.id, deCentro, [global]);
      await assert.rejects(guardarSimultaneos(db, a.admin.id, a.org.id, deCentro, [deNorte]), AccesoDenegado);
      await assert.rejects(guardarSimultaneos(db, a.admin.id, a.org.id, global, [deCentro]), AccesoDenegado);
    });

    await t.test("profesionales: propios de sus sedes, y se conservan los de sedes ajenas", async () => {
      const p = (await crearProfesional(db, a.admin.id, a.org.id, a.centro.id, { nombre: "Ana" }))!;
      await guardarHabilidades(db, a.admin.id, a.org.id, p.id, { skillIds: [], servicioIds: [global, deCentro] });
      await assert.rejects(guardarHabilidades(db, a.admin.id, a.org.id, p.id, { skillIds: [], servicioIds: [deNorte] }), AccesoDenegado);
      await assert.rejects(guardarHabilidades(db, a.franquiciado.id, a.org.id, p.id, { skillIds: [], servicioIds: [deNorte] }), AccesoDenegado, "no trabaja en Norte");
      await vincularSede(db, a.franquiciado.id, a.org.id, p.id, a.norte.id, true);
      await guardarHabilidades(db, a.franquiciado.id, a.org.id, p.id, { skillIds: [], servicioIds: [global, deCentro, deNorte] });
      await guardarHabilidades(db, a.admin.id, a.org.id, p.id, { skillIds: [], servicioIds: [deCentro] });
      const habilitados = (await db.profesionalServicio.findMany({ where: { profesionalId: p.id }, select: { servicioId: true } })).map(x => x.servicioId).sort();
      assert.deepEqual(habilitados, [deCentro, deNorte].sort(), "el admin de Centro no ve ni borra el propio de Norte");
    });
  } finally {
    await db.$disconnect();
  }
});

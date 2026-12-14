import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { ajustarStock, egresarPorVenta, fichaProducto, guardarPrecioProducto, guardarProducto, registrarCompra, registrarConsumo, revertirMovimiento, stockSede, transferirStock } from "../src/stock.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Productos propios de sede (doc 39) y auditoría de todas las operaciones de stock.
test("productos propios de sede y auditoría del stock", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const O = a.org.id;
    const producto = (nombre: string, extra: { sku?: string; sedeId?: string | null; vendible?: boolean } = {}) => ({ nombre, unidad: "UNIDAD" as const, vendible: extra.vendible ?? true, activo: true, sku: extra.sku, sedeId: extra.sedeId });
    const auditoria = (accion: string) => db.auditLog.findMany({ where: { organizacionId: O, accion }, orderBy: { createdAt: "asc" } });
    let global = "", propio = "", deNorte = "";

    await t.test("alcances: el admin crea propios de su sede; los globales siguen siendo del master", async () => {
      global = (await guardarProducto(db, a.master.id, O, producto("Esmalte rojo", { sku: "ESM-R" }))).id;
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Lima")), AccesoDenegado, "sin sede es global: solo master");
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Lima", { sedeId: a.norte.id })), AccesoDenegado, "sede fuera de su alcance");
      await assert.rejects(guardarProducto(db, a.recepcion.id, O, producto("Lima", { sedeId: a.centro.id })), AccesoDenegado, "recepción no crea productos");
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Lima", { sedeId: "no-es-uuid" })), AccesoDenegado);
      propio = (await guardarProducto(db, a.admin.id, O, producto("Lima 180", { sku: "LIM-180", sedeId: a.centro.id }))).id;
      deNorte = (await guardarProducto(db, a.franquiciado.id, O, producto("Lima 180", { sedeId: a.norte.id }))).id;
      await assert.rejects(guardarProducto(db, a.franquiciado.id, O, producto("Otra", { sedeId: a.sur.id })), AccesoDenegado, "sede de otro franquiciado");
      const fila = await db.producto.findUniqueOrThrow({ where: { id: propio } });
      assert.equal(fila.sedeId, a.centro.id);
    });

    await t.test("nombres y códigos únicos entre lo que ve cada sede", async () => {
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Esmalte rojo", { sedeId: a.centro.id })), DatosInvalidos, "un propio no repite un global");
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Otro", { sku: "ESM-R", sedeId: a.centro.id })), DatosInvalidos, "ni su código");
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Lima 180", { sedeId: a.centro.id })), DatosInvalidos, "ni otro propio de su sede");
      await assert.rejects(guardarProducto(db, a.master.id, O, producto("Lima 180")), /en la sede/, "un global no repite un propio, y dice dónde está");
      // Respaldo en la base: el trigger rechaza aunque se saltee la validación.
      await assert.rejects(db.producto.create({ data: { organizacionId: O, nombre: "Esmalte rojo", unidad: "UNIDAD", sedeId: a.centro.id } }));
      await assert.rejects(db.producto.update({ where: { id: propio }, data: { sedeId: null } }), "un producto no cambia de alcance");
    });

    await t.test("edición según el alcance del producto", async () => {
      await guardarProducto(db, a.admin.id, O, { ...producto("Lima 180 grano fino", { sku: "LIM-180" }), sedeId: a.norte.id }, propio);
      assert.equal((await db.producto.findUniqueOrThrow({ where: { id: propio } })).sedeId, a.centro.id, "en la edición sedeId se ignora");
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Esmalte rojo 2"), global), AccesoDenegado, "el global no lo edita el admin");
      await assert.rejects(guardarProducto(db, a.admin.id, O, producto("Lima norte"), deNorte), AccesoDenegado, "ni el propio de otra sede");
      await guardarProducto(db, a.master.id, O, producto("Lima 180 grano fino"), propio);
    });

    await t.test("un propio solo existe en su sede", async () => {
      const centro = await stockSede(db, a.admin.id, O, a.centro.id);
      assert.ok(centro.productos.some(p => p.id === propio && p.propio && p.editable));
      assert.ok(centro.productos.some(p => p.id === global && !p.propio && !p.editable));
      assert.ok(!centro.productos.some(p => p.id === deNorte), "no ve el propio de Norte");
      assert.deepEqual([centro.puede.productoGlobal, centro.puede.productoSede, centro.puede.administrarProductos], [false, true, true]);
      assert.ok(!(await stockSede(db, a.franquiciado.id, O, a.norte.id)).productos.some(p => p.id === propio));
      await assert.rejects(fichaProducto(db, a.franquiciado.id, O, propio, a.norte.id), AccesoDenegado);
      assert.equal((await fichaProducto(db, a.admin.id, O, propio, a.centro.id)).puede.administrar, true);
      const compra = { sedeId: a.norte.id, proveedor: "Distribuidora", fecha: "2026-12-14", items: [{ productoId: propio, cantidad: "1", costoUnitario: "100" }] };
      await assert.rejects(registrarCompra(db, a.franquiciado.id, O, compra), AccesoDenegado, "no se compra en otra sede");
      await assert.rejects(guardarPrecioProducto(db, a.franquiciado.id, O, a.norte.id, propio, "500"), AccesoDenegado, "ni lleva precio en otra");
      // Respaldo en la base.
      await assert.rejects(db.stockSede.create({ data: { organizacionId: O, sedeId: a.norte.id, productoId: propio } }), /propio de otra sede/);
      await assert.rejects(db.productoSede.create({ data: { organizacionId: O, sedeId: a.norte.id, productoId: propio, precio: "1" } }), /propio de otra sede/);
    });

    await t.test("el admin opera el stock de su sede y todo queda en la auditoría", async () => {
      const compra = await registrarCompra(db, a.admin.id, O, { sedeId: a.centro.id, proveedor: "Distribuidora", fecha: "2026-12-14", items: [
        { productoId: propio, cantidad: "10", costoUnitario: "150" }, { productoId: global, cantidad: "5", costoUnitario: "2000" },
      ] });
      await registrarConsumo(db, a.admin.id, O, { sedeId: a.centro.id, items: [{ productoId: propio, cantidad: "2" }], motivo: "Gabinete 1" });
      await ajustarStock(db, a.admin.id, O, { sedeId: a.centro.id, productoId: propio, contado: "7", motivo: "Conteo mensual" });
      assert.equal((await fichaProducto(db, a.admin.id, O, propio, a.centro.id)).cantidad, "7");
      await assert.rejects(transferirStock(db, a.franquiciado.id, O, { origenId: a.centro.id, destinoId: a.norte.id, items: [{ productoId: propio, cantidad: "1" }] }), DatosInvalidos, "un propio no se transfiere");
      await transferirStock(db, a.franquiciado.id, O, { origenId: a.centro.id, destinoId: a.norte.id, items: [{ productoId: global, cantidad: "1" }], motivo: "Préstamo" });
      const consumo = (await fichaProducto(db, a.admin.id, O, propio, a.centro.id)).movimientos.find(m => m.tipo === "CONSUMO_INTERNO")!;
      await revertirMovimiento(db, a.admin.id, O, consumo.id, "Cargado de más");
      await guardarPrecioProducto(db, a.admin.id, O, a.centro.id, propio, "900");
      await db.$transaction(tx => egresarPorVenta(tx, a.admin.id, O, { sedeId: a.centro.id, items: [{ productoId: propio, cantidad: "1" }] }));
      await assert.rejects(db.$transaction(tx => egresarPorVenta(tx, a.franquiciado.id, O, { sedeId: a.norte.id, items: [{ productoId: propio, cantidad: "1" }] })), AccesoDenegado, "no se vende en otra sede");

      const [crear] = (await auditoria("stock.producto.crear")).filter(r => r.entidadId === propio);
      assert.equal(crear!.actorId, a.admin.id);
      assert.equal((crear!.datos as { sedeId: string }).sedeId, a.centro.id);
      assert.equal((await auditoria("stock.producto.editar")).filter(r => r.entidadId === propio).length, 2);
      const [c] = (await auditoria("stock.compra")).filter(r => r.entidadId === compra.id);
      assert.equal(c!.actorId, a.admin.id);
      const [con] = await auditoria("stock.consumo");
      assert.deepEqual([con!.actorId, con!.entidadId, con!.datos], [a.admin.id, a.centro.id, { motivo: "Gabinete 1", items: [{ productoId: propio, cantidad: "2" }] }]);
      const [aj] = await auditoria("stock.ajuste");
      assert.deepEqual([aj!.actorId, aj!.entidadId, aj!.datos], [a.admin.id, propio, { sedeId: a.centro.id, anterior: "8", contado: "7", diferencia: "-1", motivo: "Conteo mensual" }]);
      const [tr] = await auditoria("stock.transferencia");
      assert.equal(tr!.actorId, a.franquiciado.id);
      assert.deepEqual((tr!.datos as { destinoId: string; items: unknown }).items, [{ productoId: global, cantidad: "1" }]);
      const [rev] = await auditoria("stock.reverso");
      assert.deepEqual([rev!.actorId, rev!.entidadId, (rev!.datos as { tipo: string }).tipo], [a.admin.id, consumo.id, "CONSUMO_INTERNO"]);
      assert.ok((await auditoria("stock.precio")).some(r => r.entidadId === propio && r.actorId === a.admin.id));
    });
  } finally {
    await db.$disconnect();
  }
});

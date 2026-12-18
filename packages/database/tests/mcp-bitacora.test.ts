import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDatabase } from "../src/client.ts";
import { crearFixture } from "../prisma/fixture.ts";
import { diferencias } from "../src/access.ts";
import { registrarLlamadaMcp } from "../src/mcp.ts";
import { Prisma } from "../generated/client/client.ts";

// Bitácora del conector MCP (doc 38): una fila por llamada a una tool, con los secretos redactados y de solo inserción.

test("diferencias: solo lo que cambió, con el valor anterior", () => {
  assert.deepEqual(diferencias({ a: 1, b: "x", c: null }, { a: 1, b: "y", c: null }), { b: { antes: "x", despues: "y" } });
  assert.deepEqual(diferencias(null, { a: 1 }), { a: { antes: null, despues: 1 } }, "sin estado previo, todo es nuevo");
  // Importes a dos decimales: 10000 y 10000.00 son el mismo precio.
  assert.deepEqual(diferencias({ precio: new Prisma.Decimal("10000.00") }, { precio: new Prisma.Decimal("10000") }), {});
  assert.deepEqual(diferencias({ precio: new Prisma.Decimal("10000") }, { precio: new Prisma.Decimal("10500.5") }), { precio: { antes: "10000.00", despues: "10500.50" } });
  assert.deepEqual(diferencias({ f: new Date("2027-01-01T00:00:00Z") }, { f: new Date("2027-01-01T00:00:00Z") }), {});
  assert.deepEqual(diferencias({ ids: ["a", "b"] }, { ids: ["a", "b"] }), {});
  assert.deepEqual(diferencias({ ids: ["a"] }, { ids: ["a", "b"] }), { ids: { antes: ["a"], despues: ["a", "b"] } });
  // Lo que no viene en «después» no se compara (campos que la operación no toca).
  assert.deepEqual(diferencias({ a: 1, otro: 2 }, { a: 1 }), {});
});

test("bitácora de llamadas MCP", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const f = await crearFixture(db);
    const acceso = { usuarioId: f.admin.id, organizacionId: f.org.id, clienteId: randomUUID(), familia: randomUUID() };

    await t.test("guarda quién, desde qué conexión, qué pidió y cómo terminó", async () => {
      await registrarLlamadaMcp(db, acceso, { herramienta: "ver_clienta", argumentos: { clienteId: "c-1" }, resultado: "OK", caracteres: 812, duracionMs: 35.6 });
      await registrarLlamadaMcp(db, acceso, { herramienta: "quitar_bloqueo", argumentos: { bloqueoId: "b-1" }, resultado: "RECHAZADA", detalle: "No encontré eso o no tenés acceso.", caracteres: 30, duracionMs: 4 });
      const filas = await db.llamadaMcp.findMany({ where: { familia: acceso.familia }, orderBy: { createdAt: "asc" } });
      assert.equal(filas.length, 2);
      assert.deepEqual(
        filas.map(x => [x.herramienta, x.resultado, x.usuarioId, x.clienteId, x.caracteres, x.duracionMs, x.detalle]),
        [
          ["ver_clienta", "OK", f.admin.id, acceso.clienteId, 812, 36, null],
          ["quitar_bloqueo", "RECHAZADA", f.admin.id, acceso.clienteId, 30, 4, "No encontré eso o no tenés acceso."],
        ],
      );
      assert.deepEqual(filas[0]!.argumentos, { clienteId: "c-1" });
    });

    await t.test("los secretos de los argumentos no quedan guardados", async () => {
      await registrarLlamadaMcp(db, acceso, { herramienta: "confirmar_cambio_precios", argumentos: { token: "abc", sedeId: "s-1" }, resultado: "OK", caracteres: 10, duracionMs: 1 });
      const fila = await db.llamadaMcp.findFirstOrThrow({ where: { familia: acceso.familia, herramienta: "confirmar_cambio_precios" } });
      assert.deepEqual(fila.argumentos, { token: "[redactado]", sedeId: "s-1" });
    });

    await t.test("los datos personales de los argumentos quedan enmascarados; los ids no", async () => {
      await registrarLlamadaMcp(db, acceso, { herramienta: "actualizar_contacto_clienta", argumentos: { clienteId: "c-9", telefono: "1155550199", email: null, apellido: "" }, resultado: "OK", caracteres: 5, duracionMs: 1 });
      await registrarLlamadaMcp(db, acceso, { herramienta: "buscar_clientas", argumentos: { texto: "Ana Pérez", sedeId: "s-1" }, resultado: "OK", caracteres: 900, duracionMs: 1 });
      await registrarLlamadaMcp(db, acceso, { herramienta: "crear_servicio", argumentos: { nombre: "Kapping", alcance: "SEDE" }, resultado: "OK", caracteres: 5, duracionMs: 1 });
      const args = async (herramienta: string) => (await db.llamadaMcp.findFirstOrThrow({ where: { familia: acceso.familia, herramienta } })).argumentos;
      assert.deepEqual(await args("actualizar_contacto_clienta"), { clienteId: "c-9", telefono: "[dato personal]", email: null, apellido: "" }, "se ve qué se mandó y qué se borró, no el valor");
      assert.deepEqual(await args("buscar_clientas"), { texto: "[dato personal]", sedeId: "s-1" });
      assert.deepEqual(await args("crear_servicio"), { nombre: "Kapping", alcance: "SEDE" }, "el nombre de un servicio no es un dato personal");
    });

    await t.test("es de solo inserción", async () => {
      const fila = await db.llamadaMcp.findFirstOrThrow({ where: { familia: acceso.familia } });
      await assert.rejects(db.llamadaMcp.update({ where: { id: fila.id }, data: { resultado: "OK", herramienta: "otra" } }), /inmutable/);
      await assert.rejects(db.llamadaMcp.delete({ where: { id: fila.id } }), /inmutable/);
    });
  } finally {
    await db.$disconnect();
  }
});

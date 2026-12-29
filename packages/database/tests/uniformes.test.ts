import "dotenv/config";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { PREFIJO_FIRMA } from "@nailnet/domain/consentimiento-staff";
import { resumenPrendas } from "@nailnet/domain/uniformes";
import { createDatabase } from "../src/client.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { acreditarReciboPapel, firmarRecibo, misRecibosSinFirmar, observarRecibo, obtenerRecibo, recibosDeSede, recibosObservados } from "../src/recibos-staff.ts";
import { ajustarStock, fichaProducto, guardarProducto, registrarCompra, registrarConsumo, revertirMovimiento, stockSede, transferirStock } from "../src/stock.ts";
import { anularEntregaUniforme, darDeBajaUniforme, entregarUniforme, guardarPrenda, prendasYTalles, uniformesDePersona, uniformesDeSede } from "../src/uniformes.ts";
import { crearFixture } from "../prisma/fixture.ts";

const firma = () => { const b = Buffer.alloc(4000, 7); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); return PREFIJO_FIRMA + b.toString("base64"); };

test("uniformes del staff (doc 61)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, ADM = a.admin.id, R = a.recepcion.id, P = a.profesional.id, O = a.org.id, centro = a.centro.id, norte = a.norte.id;
    const hoy = aLocal(new Date(), "America/Argentina/Buenos_Aires").fecha;
    const dia = (n: number) => { const d = new Date(`${hoy}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    const usuario = async (nombre: string, rol: { rol: "PROFESIONAL"; alcance: "PROPIO" } | { rol: "ADMIN_SEDE"; alcance: "SEDE"; sedeId: string }) => {
      const u = await db.usuario.create({ data: { email: `${nombre}-${O}@example.invalid`, nombre, membresias: { create: { organizacionId: O } } } });
      await db.asignacionRol.create({ data: { organizacionId: O, usuarioId: u.id, ...rol } });
      return u.id;
    };
    const persona = async (nombre: string, sede = centro) => (await crearProfesional(db, M, O, sede, { nombre })).id;
    const ana = await persona("Ana"), bea = await persona("Bea"), clara = await persona("Clara"), nadia = await persona("Nadia", norte);
    await db.profesional.update({ where: { id: ana }, data: { usuarioId: P } });
    const OTRA = await usuario("otra", { rol: "PROFESIONAL", alcance: "PROPIO" }), ADM_NORTE = await usuario("admin-norte", { rol: "ADMIN_SEDE", alcance: "SEDE", sedeId: norte });
    await db.profesional.update({ where: { id: bea }, data: { usuarioId: OTRA } });

    // Un producto con el nombre de una prenda, de antes: la prenda se distingue.
    await guardarProducto(db, M, O, { nombre: "Chaqueta 48", unidad: "UNIDAD", vendible: true, activo: true });
    const productos = new Map((await uniformesDeSede(db, ADM, O, centro)).stock.flatMap(p => p.talles.map(t => [`${p.nombre} ${t.talle}`, t.productoId] as const)));
    const prendaId = new Map((await prendasYTalles(db, M, O)).map(p => [p.nombre, p.id])), CH = prendaId.get("Chaqueta")!, PA = prendaId.get("Pantalón")!, CO = prendaId.get("Chomba")!;
    const prod = (p: string, x: string) => productos.get(`${p} ${x}`)!;
    const saldo = async (p: string, x: string, sede = centro) => (await uniformesDeSede(db, M, O, sede)).stock.find(s => s.nombre === p)!.talles.find(t => t.talle === x)!.cantidad;
    const juego = [{ prenda: CH, talle: "42", cantidad: "2" }, { prenda: PA, talle: "44", cantidad: "2" }];
    const entregar = (actor: string, profesionalId: string, mas: Partial<Parameters<typeof entregarUniforme>[3]> = {}) => entregarUniforme(db, actor, O, { id: randomUUID(), sedeId: centro, profesionalId, fecha: hoy, prendas: juego, ...mas });
    const item = async (entregaId: string, nombre: string) => (await db.entregaUniformeItem.findFirstOrThrow({ where: { entregaId, producto: { prenda: { nombre } } } })).id;
    const tiene = async (id: string) => resumenPrendas((await uniformesDePersona(db, M, O, id))!.tiene);

    await t.test("arranca con chaqueta y pantalón del 40 al 52, y chomba sin talles", async () => {
      assert.deepEqual((await prendasYTalles(db, M, O)).map(p => [p.nombre, p.porJuego, p.talles.map(t => t.talle).join(" ")]), [["Chaqueta", 2, "40 42 44 46 48 50 52"], ["Pantalón", 2, "40 42 44 46 48 50 52"], ["Chomba", 0, ""]]);
      assert.equal(productos.size, 14);
      const nombres = (await db.producto.findMany({ where: { organizacionId: O, prendaId: CH }, select: { nombre: true } })).map(p => p.nombre);
      assert.ok(nombres.includes("Chaqueta 48 (uniforme)") && nombres.includes("Chaqueta 42"));
      await db.$executeRaw`SELECT "asegurar_prendas_uniforme"(${O}::uuid)`;
      assert.equal(await db.producto.count({ where: { organizacionId: O, prendaId: { not: null } } }), 14);
      const id = prod("Chaqueta", "42");
      await assert.rejects(guardarProducto(db, M, O, { nombre: "Otro", unidad: "UNIDAD", vendible: true, activo: true }, id), /Prendas y talles/);
      for (const data of [{ talle: "48" }, { prendaId: PA }, { vendible: true }, { talle: null, prendaId: null }]) await assert.rejects(db.producto.update({ where: { id }, data }));
      const fila = (await stockSede(db, ADM, O, centro)).productos.find(p => p.id === id)!;
      assert.deepEqual([fila.uniforme, fila.editable], [{ prenda: "Chaqueta", talle: "42" }, false]);
    });

    await t.test("se compra, ajusta y transfiere como cualquier producto; ni consumo interno ni medio ambo", async () => {
      await registrarCompra(db, ADM, O, { sedeId: centro, proveedor: "Textil", fecha: hoy, items: [["Chaqueta", "42"], ["Pantalón", "44"]].map(([p, x]) => ({ productoId: prod(p!, x!), cantidad: "10", costoUnitario: "100" })) });
      assert.deepEqual([await saldo("Chaqueta", "42"), await saldo("Pantalón", "44"), await saldo("Chaqueta", "42", norte)], [10, 10, 0]);
      const productoId = prod("Chaqueta", "42");
      await assert.rejects(registrarConsumo(db, ADM, O, { sedeId: centro, items: [{ productoId, cantidad: "1" }] }), /se entrega desde Uniformes/);
      await assert.rejects(registrarCompra(db, ADM, O, { sedeId: centro, proveedor: "Textil", fecha: hoy, items: [{ productoId, cantidad: "1.5", costoUnitario: "1" }] }), /enteras/);
      await assert.rejects(ajustarStock(db, ADM, O, { sedeId: centro, productoId, contado: "9.5", motivo: "Conteo" }), /enteras/);
      await assert.rejects(transferirStock(db, M, O, { origenId: centro, destinoId: norte, items: [{ productoId, cantidad: "0.5" }] }), /enteras/);
      await assert.rejects(ajustarStock(db, R, O, { sedeId: centro, productoId, contado: "9", motivo: "Conteo" }), AccesoDenegado);
    });

    let primera = { id: "", reciboId: "" };
    await t.test("entregar descuenta el stock y deja el recibo; el doble envío no entrega dos veces", async () => {
      assert.deepEqual((await uniformesDePersona(db, ADM, O, ana))!.propuesta, [{ prenda: CH, talle: null, cantidad: 2 }, { prenda: PA, talle: null, cantidad: 2 }]);
      const id = randomUUID();
      const [x, y] = await Promise.all([entregar(ADM, ana, { id, nota: " Juego  nuevo " }), entregar(ADM, ana, { id, nota: "Juego nuevo" })]);
      assert.deepEqual(x, y);
      primera = x;
      assert.deepEqual([await saldo("Chaqueta", "42"), await saldo("Pantalón", "44")], [8, 8]);
      await assert.rejects(entregar(ADM, ana, { id, prendas: [juego[0]!] }), /ya se registró/);
      const r = await obtenerRecibo(db, P, O, x.reciboId);
      assert.ok(r.tipo === "UNIFORME");
      assert.deepEqual([r.contenido.nombre, r.contenido.sede, r.contenido.fecha, r.contenido.anterior, r.contenido.nota, resumenPrendas(r.contenido.prendas)], ["Ana", "Centro", hoy, false, "Juego nuevo", "Chaqueta 42 × 2 · Pantalón 44 × 2"]);
      const u = (await uniformesDePersona(db, ADM, O, ana))!;
      assert.deepEqual([resumenPrendas(u.tiene), u.ultimaEntrega, u.propuesta.map(p => p.talle)], ["Chaqueta 42 × 2 · Pantalón 44 × 2", hoy, ["42", "44"]]);
      const mov = (await fichaProducto(db, ADM, O, prod("Chaqueta", "42"), centro)).movimientos.find(m => m.tipo === "UNIFORME_ENTREGA")!;
      assert.equal(mov.persona, "Ana");
      // El egreso se corrige anulando la entrega, no desde Stock.
      await assert.rejects(revertirMovimiento(db, M, O, mov.id, "Me equivoqué"), /ficha de la persona/);
    });

    await t.test("si no alcanza, avisa y no entrega nada", async () => {
      const antes = await db.entregaUniforme.count({ where: { organizacionId: O } });
      await assert.rejects(entregar(ADM, bea, { prendas: [{ prenda: CH, talle: "42", cantidad: "2" }, { prenda: PA, talle: "52", cantidad: "1" }] }), /Pantalón 52/);
      assert.deepEqual([await db.entregaUniforme.count({ where: { organizacionId: O } }), await saldo("Chaqueta", "42")], [antes, 8]);
      // Dos entregas a la vez por las últimas: entra una sola.
      await ajustarStock(db, ADM, O, { sedeId: centro, productoId: prod("Chaqueta", "40"), contado: "1", motivo: "Conteo" });
      const una = [{ prenda: CH, talle: "40", cantidad: "1" }];
      const r = await Promise.allSettled([entregar(ADM, bea, { prendas: una }), entregar(ADM, clara, { prendas: una })]);
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(await saldo("Chaqueta", "40"), 0);
      const ok = r.find(x => x.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>;
      await anularEntregaUniforme(db, ADM, O, ok.value.id, "Prueba de carga");
    });

    await t.test("solo a personas activas de la sede, con fecha válida y por quien administra la ficha", async () => {
      for (const u of [R, P, OTRA, ADM_NORTE, a.sinRol.id]) await assert.rejects(entregar(u, clara), AccesoDenegado);
      await assert.rejects(entregar(M, nadia), AccesoDenegado); // no trabaja en Centro
      await assert.rejects(entregar(ADM, clara, { fecha: dia(-1) }), /futura/);
      await assert.rejects(entregar(ADM, clara, { prendas: [] }), /al menos una/);
      await db.profesional.update({ where: { id: clara }, data: { activo: false } });
      await assert.rejects(entregar(ADM, clara), /inactivo/);
      await db.profesional.update({ where: { id: clara }, data: { activo: true } });
      await db.profesionalSede.updateMany({ where: { profesionalId: clara, sedeId: centro }, data: { activo: false } });
      await assert.rejects(entregar(ADM, clara), /no trabaja/);
      await db.profesionalSede.updateMany({ where: { profesionalId: clara, sedeId: centro }, data: { activo: true } });
      const otraOrg = await crearFixture(db);
      await assert.rejects(entregarUniforme(db, otraOrg.master.id, otraOrg.org.id, { id: randomUUID(), sedeId: centro, profesionalId: clara, fecha: hoy, prendas: juego }), AccesoDenegado);
      await assert.rejects(uniformesDePersona(db, otraOrg.master.id, otraOrg.org.id, clara), AccesoDenegado);
      await assert.rejects(uniformesDeSede(db, otraOrg.master.id, otraOrg.org.id, centro), AccesoDenegado);
    });

    await t.test("cada uno ve lo suyo, sin operar; nadie del staff ve lo de otra persona", async () => {
      const mio = (await uniformesDePersona(db, P, O, null))!;
      assert.deepEqual([mio.persona.id, mio.sedes, mio.entregas.map(e => e.puede), mio.entregas[0]!.recibo], [ana, [], [{ darDeBaja: false, anular: false }], { id: primera.reciboId, estado: "PENDIENTE" }]);
      assert.equal((await uniformesDePersona(db, P, O, ana))!.sedes.length, 0);
      for (const u of [OTRA, R, ADM_NORTE]) await assert.rejects(uniformesDePersona(db, u, O, ana), AccesoDenegado);
      for (const u of [P, OTRA, R, ADM_NORTE]) await assert.rejects(uniformesDeSede(db, u, O, centro), AccesoDenegado);
      assert.equal(await uniformesDePersona(db, R, O, null), null);
      const i = await item(primera.id, "Chaqueta");
      for (const u of [P, R, ADM_NORTE]) {
        await assert.rejects(darDeBajaUniforme(db, u, O, i, { id: randomUUID(), tipo: "DEVOLUCION", cantidad: "1", fecha: hoy }), AccesoDenegado);
        await assert.rejects(anularEntregaUniforme(db, u, O, primera.id, "Porque sí"), AccesoDenegado);
      }
      for (const u of [OTRA, R, ADM_NORTE]) await assert.rejects(obtenerRecibo(db, u, O, primera.reciboId), AccesoDenegado);
      for (const u of [ADM, F, M]) assert.equal((await obtenerRecibo(db, u, O, primera.reciboId)).id, primera.reciboId);
    });

    await t.test("el recibo sigue el circuito del de pago", async () => {
      assert.deepEqual((await misRecibosSinFirmar(db, P, O)).map(r => [r.id, r.tipo]), [[primera.reciboId, "UNIFORME"]]);
      assert.equal((await misRecibosSinFirmar(db, P, O, "PAGO")).length, 0);
      // La lista de recibos de pago de la sede no los mezcla.
      assert.equal((await recibosDeSede(db, ADM, O, { sedeId: centro })).lista.length, 0);
      await assert.rejects(observarRecibo(db, P, O, primera.reciboId, { tipo: "MONTO_NO_COINCIDE", comentario: "Me falta" }), /prendas/);
      await observarRecibo(db, P, O, primera.reciboId, { tipo: "PRENDAS_NO_COINCIDEN", comentario: "Me dieron un solo pantalón" });
      const avisos = JSON.stringify(await recibosObservados(db, ADM, O), (_, v) => typeof v === "bigint" ? String(v) : v);
      assert.ok(avisos.includes(primera.reciboId));
      assert.ok(!JSON.stringify(await recibosObservados(db, ADM_NORTE, O) ?? "", (_, v) => typeof v === "bigint" ? String(v) : v).includes(primera.reciboId));
      const fila = (await uniformesDeSede(db, ADM, O, centro)).staff.find(p => p.id === ana)!;
      assert.deepEqual(fila.sinFirmar, [primera.reciboId]);
      await firmarRecibo(db, P, O, primera.reciboId, { firma: firma(), dni: null });
      assert.equal((await obtenerRecibo(db, P, O, primera.reciboId)).estado, "FIRMADO");
      assert.equal((await misRecibosSinFirmar(db, P, O)).length, 0);
      // Sin usuario: en papel.
      const c = await entregar(ADM, clara, { prendas: [{ prenda: CH, talle: "42", cantidad: "1" }] });
      await acreditarReciboPapel(db, ADM, O, c.reciboId);
      assert.equal((await obtenerRecibo(db, ADM, O, c.reciboId)).estado, "FIRMADO_PAPEL");
      await anularEntregaUniforme(db, ADM, O, c.id, "Era para Bea");
      assert.equal((await obtenerRecibo(db, ADM, O, c.reciboId)).estado, "ANULADO");
    });

    await t.test("devolución al stock, descarte, rotura y pérdida", async () => {
      const ambo = await item(primera.id, "Chaqueta"), pantalon = await item(primera.id, "Pantalón");
      const baja = (i: string, tipo: string, cantidad = "1", mas = {}) => darDeBajaUniforme(db, ADM, O, i, { id: randomUUID(), tipo, cantidad, fecha: hoy, ...mas });
      const antes = [await saldo("Chaqueta", "42"), await saldo("Pantalón", "44")] as const;
      const id = randomUUID();
      await Promise.all([baja(ambo, "DEVOLUCION", "1", { id }), baja(ambo, "DEVOLUCION", "1", { id })]);
      assert.equal(await saldo("Chaqueta", "42"), antes[0] + 1);
      await assert.rejects(baja(ambo, "ROTURA"), /motivo/);
      await assert.rejects(baja(ambo, "PERDIDA", "2", { motivo: "La perdió" }), /Solo tiene 1/);
      await assert.rejects(baja(ambo, "DEVOLUCION", "1", { fecha: dia(1) }), /anterior a la entrega/);
      await baja(ambo, "ROTURA", "1", { motivo: "Se rasgó" });
      await baja(pantalon, "DESCARTE");
      assert.deepEqual([await saldo("Chaqueta", "42"), await saldo("Pantalón", "44")], [antes[0] + 1, antes[1]]);
      assert.equal(await tiene(ana), "Pantalón 44 × 1");
      await assert.rejects(baja(ambo, "DEVOLUCION"), /Ya no tiene/);
      await assert.rejects(anularEntregaUniforme(db, ADM, O, primera.id, "Mal cargada"), /ya se devolvió/);
      // Dos bajas a la vez de la última: entra una.
      const r = await Promise.allSettled([baja(pantalon, "DEVOLUCION"), baja(pantalon, "PERDIDA", "1", { motivo: "No aparece" })]);
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(await tiene(ana), "");
    });

    await t.test("entrega anterior: con su fecha, sin tocar el stock; anularla tampoco", async () => {
      const antes = await saldo("Chaqueta", "42"), e = await entregar(ADM, bea, { fecha: dia(400), anterior: true });
      assert.equal(await saldo("Chaqueta", "42"), antes);
      const u = (await uniformesDePersona(db, ADM, O, bea))!;
      assert.deepEqual([u.ultimaEntrega, resumenPrendas(u.tiene), u.entregas.find(x => x.id === e.id)!.anterior], [dia(400), "Chaqueta 42 × 2 · Pantalón 44 × 2", true]);
      assert.equal((await misRecibosSinFirmar(db, OTRA, O)).length, 1);
      await anularEntregaUniforme(db, ADM, O, e.id, "Fecha equivocada");
      assert.deepEqual([await saldo("Chaqueta", "42"), await tiene(bea), (await misRecibosSinFirmar(db, OTRA, O)).length], [antes, "", 0]);
      await assert.rejects(firmarRecibo(db, OTRA, O, e.reciboId, { firma: firma(), dni: null }), /se anuló/);
      await assert.rejects(observarRecibo(db, OTRA, O, e.reciboId, { tipo: "NO_RECIBIDO", comentario: "No me lo dieron" }), /se anuló/);
    });

    await t.test("anular devuelve el stock una sola vez y exige motivo", async () => {
      const antes = await saldo("Chaqueta", "42"), e = await entregar(F, bea);
      await assert.rejects(anularEntregaUniforme(db, ADM, O, e.id, " "), /motivo/);
      const r = await Promise.allSettled([1, 2].map(() => anularEntregaUniforme(db, ADM, O, e.id, "Era para Clara")));
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(await saldo("Chaqueta", "42"), antes);
      await assert.rejects(darDeBajaUniforme(db, ADM, O, await item(e.id, "Chaqueta"), { id: randomUUID(), tipo: "DEVOLUCION", cantidad: "1", fecha: hoy }), /anulada/);
      const h = (await uniformesDePersona(db, ADM, O, bea))!.entregas.find(x => x.id === e.id)!;
      assert.deepEqual([h.anulada?.motivo, h.recibo?.estado, h.puede], ["Era para Clara", "ANULADO", { darDeBaja: false, anular: false }]);
    });

    await t.test("pantalla de la sede: quién no tiene uniforme y quién se fue con prendas", async () => {
      await entregar(ADM, bea);
      const fila = async (id: string) => (await uniformesDeSede(db, ADM, O, centro)).staff.find(p => p.id === id);
      const s = await uniformesDeSede(db, ADM, O, centro);
      assert.equal(s.sinUniforme, s.staff.filter(p => p.trabaja && !p.tiene.length).length);
      assert.deepEqual([(await fila(bea))!.tiene.length, (await fila(clara))!.tiene.length, await fila(nadia)], [2, 0, undefined]);
      await db.profesional.update({ where: { id: bea }, data: { activo: false } });
      await db.profesional.update({ where: { id: clara }, data: { activo: false } });
      assert.deepEqual([(await fila(bea))!.trabaja, await fila(clara)], [false, undefined]);
      // Quien se fue todavía puede devolver.
      const e = (await uniformesDePersona(db, ADM, O, bea))!;
      assert.equal(e.sedes.length, 0);
      for (const p of e.entregas[0]!.prendas) await darDeBajaUniforme(db, ADM, O, p.itemId, { id: randomUUID(), tipo: "DEVOLUCION", cantidad: "2", fecha: hoy });
      assert.equal(await fila(bea), undefined);
      await db.profesional.updateMany({ where: { id: { in: [bea, clara] } }, data: { activo: true } });
    });

    await t.test("con dos sedes: se ve lo entregado en la otra, pero solo se opera en la propia", async () => {
      await db.profesionalSede.create({ data: { organizacionId: O, profesionalId: clara, sedeId: norte } });
      const e = await entregar(ADM, clara);
      const u = (await uniformesDePersona(db, ADM_NORTE, O, clara))!;
      assert.deepEqual([resumenPrendas(u.tiene), u.sedes.map(s => s.id), u.entregas[0]!.puede, u.entregas[0]!.recibo], ["Chaqueta 42 × 2 · Pantalón 44 × 2", [norte], { darDeBaja: false, anular: false }, null]);
      const fila = (await uniformesDeSede(db, ADM_NORTE, O, norte)).staff.find(p => p.id === clara)!;
      assert.deepEqual([fila.tiene.length, fila.sinFirmar], [2, []]);
      await assert.rejects(anularEntregaUniforme(db, ADM_NORTE, O, e.id, "No es mía"), AccesoDenegado);
      await assert.rejects(entregar(ADM_NORTE, clara, { sedeId: norte }), /Chaqueta 42/); // Norte no tiene stock
    });

    await t.test("la base respalda las reglas", async () => {
      const e = await entregar(ADM, bea), i = await item(e.id, "Chaqueta");
      await assert.rejects(db.entregaUniforme.update({ where: { id: e.id }, data: { nota: "Otra" } }));
      await assert.rejects(db.entregaUniforme.delete({ where: { id: e.id } }));
      await assert.rejects(db.entregaUniformeItem.update({ where: { id: i }, data: { cantidad: 1 } }));
      const baja = { organizacionId: O, entregaItemId: i, fecha: new Date(), actorId: ADM };
      await assert.rejects(db.bajaUniforme.create({ data: { ...baja, tipo: "DEVOLUCION", cantidad: 3 } }), /más de lo entregado/);
      await assert.rejects(db.bajaUniforme.create({ data: { ...baja, tipo: "PERDIDA", cantidad: 1 } }));
      const b = await db.bajaUniforme.create({ data: { ...baja, tipo: "DESCARTE", cantidad: 1 } });
      await assert.rejects(db.bajaUniforme.delete({ where: { id: b.id } }));
      await assert.rejects(db.anulacionEntregaUniforme.create({ data: { entregaId: e.id, organizacionId: O, motivo: "Mal cargada", actorId: ADM } }), /dadas de baja/);
      const comun = await db.producto.findFirstOrThrow({ where: { organizacionId: O, prendaId: null } });
      await assert.rejects(db.entregaUniformeItem.create({ data: { organizacionId: O, entregaId: e.id, productoId: comun.id, cantidad: 1 } }), /prendas de uniforme/);
      await assert.rejects(db.reciboStaff.create({ data: { organizacionId: O, sedeId: centro, profesionalId: bea, tipo: "UNIFORME", contenido: {} } }));
    });

    await t.test("prendas y talles: solo el master los edita", async () => {
      for (const u of [F, ADM, R, P, a.sinRol.id]) {
        await assert.rejects(prendasYTalles(db, u, O), AccesoDenegado);
        await assert.rejects(guardarPrenda(db, u, O, { nombre: "Delantal", porJuego: "1", nuevos: "U" }), AccesoDenegado);
        await assert.rejects(guardarPrenda(db, u, O, { nombre: "Chomba", porJuego: "1" }, CO), AccesoDenegado);
      }
      const otra = await crearFixture(db);
      await assert.rejects(guardarPrenda(db, otra.master.id, otra.org.id, { nombre: "Chomba", porJuego: "1" }, CO), AccesoDenegado);
    });

    const ver = async (nombre: string) => (await prendasYTalles(db, M, O)).find(p => p.nombre === nombre)!;
    const id = async (nombre: string, talle: string) => (await ver(nombre)).talles.find(t => t.talle === talle)!.productoId;
    const enUso = async (nombre: string) => (await ver(nombre)).talles.filter(t => t.activo).map(t => t.talle).join(" ");

    await t.test("completar los talles de la chomba: se compra, se entrega y entra en el juego", async () => {
      const ofrece = async () => (await uniformesDePersona(db, ADM, O, ana))!.catalogo.map(p => p.nombre);
      assert.deepEqual(await ofrece(), ["Chaqueta", "Pantalón"]);
      await guardarPrenda(db, M, O, { nombre: "Chomba", porJuego: "1", nuevos: "m, s l" }, CO);
      assert.equal(await enUso("Chomba"), "S M L");
      assert.deepEqual(await ofrece(), ["Chaqueta", "Pantalón", "Chomba"]);
      assert.deepEqual((await uniformesDePersona(db, ADM, O, ana))!.propuesta.map(p => [p.prenda, p.cantidad]), [[CH, 2], [PA, 2], [CO, 1]]);
      await registrarCompra(db, ADM, O, { sedeId: centro, proveedor: "Textil", fecha: hoy, items: [{ productoId: await id("Chomba", "M"), cantidad: "3", costoUnitario: "20000" }] });
      const e = await entregar(ADM, clara, { prendas: [{ prenda: CO, talle: "M", cantidad: "1" }] });
      assert.equal(await saldo("Chomba", "M"), 2);
      const r = await obtenerRecibo(db, ADM, O, e.reciboId);
      assert.ok(r.tipo === "UNIFORME");
      assert.deepEqual(r.contenido.prendas, [{ prenda: "Chomba", talle: "M", cantidad: 1 }]);
    });

    await t.test("renombrar cambia los productos y lo que se ve, no los recibos hechos", async () => {
      const recibo = (await db.reciboStaff.findFirstOrThrow({ where: { organizacionId: O, profesionalId: clara, tipo: "UNIFORME" }, orderBy: { createdAt: "desc" } })).id;
      await guardarProducto(db, M, O, { nombre: "Remera S", unidad: "UNIDAD", vendible: true, activo: true });
      await assert.rejects(guardarPrenda(db, M, O, { nombre: " pantalon ", porJuego: "1" }, CO), /Ya hay una prenda/);
      await guardarPrenda(db, M, O, { nombre: "Remera", porJuego: "1" }, CO);
      assert.deepEqual((await db.producto.findMany({ where: { prendaId: CO }, select: { nombre: true }, orderBy: { nombre: "asc" } })).map(p => p.nombre), ["Remera L", "Remera M", "Remera S (uniforme)"]);
      assert.match(await tiene(clara), /Remera M × 1/);
      const r = await obtenerRecibo(db, ADM, O, recibo);
      assert.ok(r.tipo === "UNIFORME" && r.contenido.prendas[0]!.prenda === "Chomba");
      await guardarPrenda(db, M, O, { nombre: "Chomba", porJuego: "1" }, CO);
    });

    await t.test("dejar de usar un talle: no con stock; después no se ofrece, conserva el historial y se puede volver a usar", async () => {
      const c = await ver("Chomba"), mostrados = c.talles.map(t => t.productoId), sin = (...ts: string[]) => c.talles.filter(t => !ts.includes(t.talle)).map(t => t.productoId);
      const guardar = (marcados: string[], mas = {}) => guardarPrenda(db, M, O, { nombre: "Chomba", porJuego: "1", mostrados, marcados, ...mas }, CO);
      await assert.rejects(guardar(sin("M")), /Chomba M: hay 2 en Centro/);
      const M_ = await id("Chomba", "M");
      await ajustarStock(db, ADM, O, { sedeId: centro, productoId: M_, contado: "0", motivo: "Conteo" });
      await guardar(sin("M"));
      assert.equal(await enUso("Chomba"), "S L");
      await assert.rejects(entregar(ADM, clara, { anterior: true, prendas: [{ prenda: CO, talle: "M", cantidad: "1" }] }), /talle de Chomba/);
      await assert.rejects(registrarCompra(db, ADM, O, { sedeId: centro, proveedor: "Textil", fecha: hoy, items: [{ productoId: M_, cantidad: "1", costoUnitario: "1" }] }), /inactivo/);
      // Quien lo tiene lo conserva y lo puede devolver: se ve mientras quede stock.
      assert.match(await tiene(clara), /Chomba M × 1/);
      assert.equal((await uniformesDePersona(db, ADM, O, clara))!.propuesta.find(p => p.prenda === CO)!.talle, null);
      const e = (await uniformesDePersona(db, ADM, O, clara))!.entregas.flatMap(x => x.prendas).find(p => p.prenda === "Chomba" && p.quedan)!;
      await darDeBajaUniforme(db, ADM, O, e.itemId, { id: randomUUID(), tipo: "DEVOLUCION", cantidad: "1", fecha: hoy });
      assert.equal(await saldo("Chomba", "M"), 1);
      // Escribirlo de nuevo lo reactiva: es el mismo producto.
      await guardarPrenda(db, M, O, { nombre: "Chomba", porJuego: "1", nuevos: "M" }, CO);
      assert.deepEqual([await enUso("Chomba"), await id("Chomba", "M")], ["S M L", M_]);
      // Una pantalla vieja no apaga lo que otra persona agregó mientras tanto.
      await guardarPrenda(db, M, O, { nombre: "Chomba", porJuego: "1", nuevos: "XL" }, CO);
      await guardar(mostrados);
      assert.equal(await enUso("Chomba"), "S M L XL");
    });

    await t.test("prenda nueva, dos a la vez, y datos inválidos", async () => {
      const r = await Promise.allSettled(["Delantal", "delantal"].map(nombre => guardarPrenda(db, M, O, { nombre, porJuego: "", nuevos: "Único" })));
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      const d = (await prendasYTalles(db, M, O)).at(-1)!;
      assert.deepEqual([d.nombre.toLowerCase(), d.porJuego, d.talles.map(t => t.talle)], ["delantal", 0, ["ÚNICO"]]);
      await assert.rejects(guardarPrenda(db, M, O, { nombre: "X", porJuego: "1" }), /2 a 40/);
      await assert.rejects(guardarPrenda(db, M, O, { nombre: "Gorro", porJuego: "21" }), /0 a 20/);
      await assert.rejects(guardarPrenda(db, M, O, { nombre: "Gorro", porJuego: "1", nuevos: "S, <b>" }), /Talle inválido/);
    });
  } finally { await db.$disconnect(); }
});

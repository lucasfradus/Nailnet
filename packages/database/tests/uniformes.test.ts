import "dotenv/config";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { PREFIJO_FIRMA } from "@nailnet/domain/consentimiento-staff";
import { resumenPrendas, type Prenda, type Talle } from "@nailnet/domain/uniformes";
import { createDatabase } from "../src/client.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { acreditarReciboPapel, firmarRecibo, misRecibosSinFirmar, observarRecibo, obtenerRecibo, recibosDeSede, recibosObservados } from "../src/recibos-staff.ts";
import { ajustarStock, fichaProducto, guardarProducto, registrarCompra, registrarConsumo, revertirMovimiento, stockSede, transferirStock } from "../src/stock.ts";
import { anularEntregaUniforme, darDeBajaUniforme, entregarUniforme, uniformesDePersona, uniformesDeSede } from "../src/uniformes.ts";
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
    await guardarProducto(db, M, O, { nombre: "Ambo S", unidad: "UNIDAD", vendible: true, activo: true });
    const productos = new Map((await uniformesDeSede(db, ADM, O, centro)).stock.map(s => [`${s.prenda} ${s.talle}`, s.productoId]));
    const prod = (p: Prenda, x: Talle) => productos.get(`${p} ${x}`)!;
    const saldo = async (p: Prenda, x: Talle, sede = centro) => (await uniformesDeSede(db, M, O, sede)).stock.find(s => s.prenda === p && s.talle === x)!.cantidad;
    const juego = [{ prenda: "AMBO", talle: "M", cantidad: "2" }, { prenda: "PANTALON", talle: "L", cantidad: "2" }];
    const entregar = (actor: string, profesionalId: string, mas: Partial<Parameters<typeof entregarUniforme>[3]> = {}) => entregarUniforme(db, actor, O, { id: randomUUID(), sedeId: centro, profesionalId, fecha: hoy, prendas: juego, ...mas });
    const item = async (entregaId: string, prenda: Prenda) => (await db.entregaUniformeItem.findFirstOrThrow({ where: { entregaId, producto: { prenda } } })).id;
    const tiene = async (id: string) => resumenPrendas((await uniformesDePersona(db, M, O, id))!.tiene);

    await t.test("cada prenda y talle es un producto fijo del Stock", async () => {
      assert.equal(productos.size, 12);
      const nombres = (await db.producto.findMany({ where: { organizacionId: O, prenda: "AMBO" }, select: { nombre: true } })).map(p => p.nombre);
      assert.ok(nombres.includes("Ambo S (uniforme)") && nombres.includes("Ambo M"));
      await db.$executeRaw`SELECT "asegurar_prendas_uniforme"(${O}::uuid)`;
      assert.equal(await db.producto.count({ where: { organizacionId: O, prenda: { not: null } } }), 12);
      const id = prod("AMBO", "M");
      await assert.rejects(guardarProducto(db, M, O, { nombre: "Otro", unidad: "UNIDAD", vendible: true, activo: true }, id), /uniformes son fijos/);
      await assert.rejects(db.producto.update({ where: { id }, data: { talle: "S" } }));
      for (const data of [{ vendible: true }, { activo: false }, { talle: null, prenda: null }]) await assert.rejects(db.producto.update({ where: { id }, data }));
      const fila = (await stockSede(db, ADM, O, centro)).productos.find(p => p.id === id)!;
      assert.deepEqual([fila.uniforme, fila.editable], [{ prenda: "AMBO", talle: "M" }, false]);
    });

    await t.test("se compra, ajusta y transfiere como cualquier producto; ni consumo interno ni medio ambo", async () => {
      await registrarCompra(db, ADM, O, { sedeId: centro, proveedor: "Textil", fecha: hoy, items: [["AMBO", "M"], ["PANTALON", "L"]].map(([p, x]) => ({ productoId: prod(p as Prenda, x as Talle), cantidad: "10", costoUnitario: "100" })) });
      assert.deepEqual([await saldo("AMBO", "M"), await saldo("PANTALON", "L"), await saldo("AMBO", "M", norte)], [10, 10, 0]);
      const productoId = prod("AMBO", "M");
      await assert.rejects(registrarConsumo(db, ADM, O, { sedeId: centro, items: [{ productoId, cantidad: "1" }] }), /se entrega desde Uniformes/);
      await assert.rejects(registrarCompra(db, ADM, O, { sedeId: centro, proveedor: "Textil", fecha: hoy, items: [{ productoId, cantidad: "1.5", costoUnitario: "1" }] }), /enteras/);
      await assert.rejects(ajustarStock(db, ADM, O, { sedeId: centro, productoId, contado: "9.5", motivo: "Conteo" }), /enteras/);
      await assert.rejects(transferirStock(db, M, O, { origenId: centro, destinoId: norte, items: [{ productoId, cantidad: "0.5" }] }), /enteras/);
      await assert.rejects(ajustarStock(db, R, O, { sedeId: centro, productoId, contado: "9", motivo: "Conteo" }), AccesoDenegado);
    });

    let primera = { id: "", reciboId: "" };
    await t.test("entregar descuenta el stock y deja el recibo; el doble envío no entrega dos veces", async () => {
      assert.deepEqual((await uniformesDePersona(db, ADM, O, ana))!.propuesta, [{ prenda: "AMBO", talle: null, cantidad: 2 }, { prenda: "PANTALON", talle: null, cantidad: 2 }]);
      const id = randomUUID();
      const [x, y] = await Promise.all([entregar(ADM, ana, { id, nota: " Juego  nuevo " }), entregar(ADM, ana, { id, nota: "Juego nuevo" })]);
      assert.deepEqual(x, y);
      primera = x;
      assert.deepEqual([await saldo("AMBO", "M"), await saldo("PANTALON", "L")], [8, 8]);
      await assert.rejects(entregar(ADM, ana, { id, prendas: [juego[0]!] }), /ya se registró/);
      const r = await obtenerRecibo(db, P, O, x.reciboId);
      assert.ok(r.tipo === "UNIFORME");
      assert.deepEqual([r.contenido.nombre, r.contenido.sede, r.contenido.fecha, r.contenido.anterior, r.contenido.nota, resumenPrendas(r.contenido.prendas)], ["Ana", "Centro", hoy, false, "Juego nuevo", "Ambo M × 2 · Pantalón L × 2"]);
      const u = (await uniformesDePersona(db, ADM, O, ana))!;
      assert.deepEqual([resumenPrendas(u.tiene), u.ultimaEntrega, u.propuesta.map(p => p.talle)], ["Ambo M × 2 · Pantalón L × 2", hoy, ["M", "L"]]);
      const mov = (await fichaProducto(db, ADM, O, prod("AMBO", "M"), centro)).movimientos.find(m => m.tipo === "UNIFORME_ENTREGA")!;
      assert.equal(mov.persona, "Ana");
      // El egreso se corrige anulando la entrega, no desde Stock.
      await assert.rejects(revertirMovimiento(db, M, O, mov.id, "Me equivoqué"), /ficha de la persona/);
    });

    await t.test("si no alcanza, avisa y no entrega nada", async () => {
      const antes = await db.entregaUniforme.count({ where: { organizacionId: O } });
      await assert.rejects(entregar(ADM, bea, { prendas: [{ prenda: "AMBO", talle: "M", cantidad: "2" }, { prenda: "PANTALON", talle: "XXL", cantidad: "1" }] }), /Pantalón XXL/);
      assert.deepEqual([await db.entregaUniforme.count({ where: { organizacionId: O } }), await saldo("AMBO", "M")], [antes, 8]);
      // Dos entregas a la vez por las últimas: entra una sola.
      await ajustarStock(db, ADM, O, { sedeId: centro, productoId: prod("AMBO", "XS"), contado: "1", motivo: "Conteo" });
      const una = [{ prenda: "AMBO", talle: "XS", cantidad: "1" }];
      const r = await Promise.allSettled([entregar(ADM, bea, { prendas: una }), entregar(ADM, clara, { prendas: una })]);
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(await saldo("AMBO", "XS"), 0);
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
      const i = await item(primera.id, "AMBO");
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
      const c = await entregar(ADM, clara, { prendas: [{ prenda: "AMBO", talle: "M", cantidad: "1" }] });
      await acreditarReciboPapel(db, ADM, O, c.reciboId);
      assert.equal((await obtenerRecibo(db, ADM, O, c.reciboId)).estado, "FIRMADO_PAPEL");
      await anularEntregaUniforme(db, ADM, O, c.id, "Era para Bea");
      assert.equal((await obtenerRecibo(db, ADM, O, c.reciboId)).estado, "ANULADO");
    });

    await t.test("devolución al stock, descarte, rotura y pérdida", async () => {
      const ambo = await item(primera.id, "AMBO"), pantalon = await item(primera.id, "PANTALON");
      const baja = (i: string, tipo: string, cantidad = "1", mas = {}) => darDeBajaUniforme(db, ADM, O, i, { id: randomUUID(), tipo, cantidad, fecha: hoy, ...mas });
      const antes = [await saldo("AMBO", "M"), await saldo("PANTALON", "L")] as const;
      const id = randomUUID();
      await Promise.all([baja(ambo, "DEVOLUCION", "1", { id }), baja(ambo, "DEVOLUCION", "1", { id })]);
      assert.equal(await saldo("AMBO", "M"), antes[0] + 1);
      await assert.rejects(baja(ambo, "ROTURA"), /motivo/);
      await assert.rejects(baja(ambo, "PERDIDA", "2", { motivo: "La perdió" }), /Solo tiene 1/);
      await assert.rejects(baja(ambo, "DEVOLUCION", "1", { fecha: dia(1) }), /anterior a la entrega/);
      await baja(ambo, "ROTURA", "1", { motivo: "Se rasgó" });
      await baja(pantalon, "DESCARTE");
      assert.deepEqual([await saldo("AMBO", "M"), await saldo("PANTALON", "L")], [antes[0] + 1, antes[1]]);
      assert.equal(await tiene(ana), "Pantalón L × 1");
      await assert.rejects(baja(ambo, "DEVOLUCION"), /Ya no tiene/);
      await assert.rejects(anularEntregaUniforme(db, ADM, O, primera.id, "Mal cargada"), /ya se devolvió/);
      // Dos bajas a la vez de la última: entra una.
      const r = await Promise.allSettled([baja(pantalon, "DEVOLUCION"), baja(pantalon, "PERDIDA", "1", { motivo: "No aparece" })]);
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(await tiene(ana), "");
    });

    await t.test("entrega anterior: con su fecha, sin tocar el stock; anularla tampoco", async () => {
      const antes = await saldo("AMBO", "M"), e = await entregar(ADM, bea, { fecha: dia(400), anterior: true });
      assert.equal(await saldo("AMBO", "M"), antes);
      const u = (await uniformesDePersona(db, ADM, O, bea))!;
      assert.deepEqual([u.ultimaEntrega, resumenPrendas(u.tiene), u.entregas.find(x => x.id === e.id)!.anterior], [dia(400), "Ambo M × 2 · Pantalón L × 2", true]);
      assert.equal((await misRecibosSinFirmar(db, OTRA, O)).length, 1);
      await anularEntregaUniforme(db, ADM, O, e.id, "Fecha equivocada");
      assert.deepEqual([await saldo("AMBO", "M"), await tiene(bea), (await misRecibosSinFirmar(db, OTRA, O)).length], [antes, "", 0]);
      await assert.rejects(firmarRecibo(db, OTRA, O, e.reciboId, { firma: firma(), dni: null }), /se anuló/);
      await assert.rejects(observarRecibo(db, OTRA, O, e.reciboId, { tipo: "NO_RECIBIDO", comentario: "No me lo dieron" }), /se anuló/);
    });

    await t.test("anular devuelve el stock una sola vez y exige motivo", async () => {
      const antes = await saldo("AMBO", "M"), e = await entregar(F, bea);
      await assert.rejects(anularEntregaUniforme(db, ADM, O, e.id, " "), /motivo/);
      const r = await Promise.allSettled([1, 2].map(() => anularEntregaUniforme(db, ADM, O, e.id, "Era para Clara")));
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(await saldo("AMBO", "M"), antes);
      await assert.rejects(darDeBajaUniforme(db, ADM, O, await item(e.id, "AMBO"), { id: randomUUID(), tipo: "DEVOLUCION", cantidad: "1", fecha: hoy }), /anulada/);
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
      assert.deepEqual([resumenPrendas(u.tiene), u.sedes.map(s => s.id), u.entregas[0]!.puede, u.entregas[0]!.recibo], ["Ambo M × 2 · Pantalón L × 2", [norte], { darDeBaja: false, anular: false }, null]);
      const fila = (await uniformesDeSede(db, ADM_NORTE, O, norte)).staff.find(p => p.id === clara)!;
      assert.deepEqual([fila.tiene.length, fila.sinFirmar], [2, []]);
      await assert.rejects(anularEntregaUniforme(db, ADM_NORTE, O, e.id, "No es mía"), AccesoDenegado);
      await assert.rejects(entregar(ADM_NORTE, clara, { sedeId: norte }), /Ambo M/); // Norte no tiene stock
    });

    await t.test("la base respalda las reglas", async () => {
      const e = await entregar(ADM, bea), i = await item(e.id, "AMBO");
      await assert.rejects(db.entregaUniforme.update({ where: { id: e.id }, data: { nota: "Otra" } }));
      await assert.rejects(db.entregaUniforme.delete({ where: { id: e.id } }));
      await assert.rejects(db.entregaUniformeItem.update({ where: { id: i }, data: { cantidad: 1 } }));
      const baja = { organizacionId: O, entregaItemId: i, fecha: new Date(), actorId: ADM };
      await assert.rejects(db.bajaUniforme.create({ data: { ...baja, tipo: "DEVOLUCION", cantidad: 3 } }), /más de lo entregado/);
      await assert.rejects(db.bajaUniforme.create({ data: { ...baja, tipo: "PERDIDA", cantidad: 1 } }));
      const b = await db.bajaUniforme.create({ data: { ...baja, tipo: "DESCARTE", cantidad: 1 } });
      await assert.rejects(db.bajaUniforme.delete({ where: { id: b.id } }));
      await assert.rejects(db.anulacionEntregaUniforme.create({ data: { entregaId: e.id, organizacionId: O, motivo: "Mal cargada", actorId: ADM } }), /dadas de baja/);
      const comun = await db.producto.findFirstOrThrow({ where: { organizacionId: O, prenda: null } });
      await assert.rejects(db.entregaUniformeItem.create({ data: { organizacionId: O, entregaId: e.id, productoId: comun.id, cantidad: 1 } }), /prendas de uniforme/);
      await assert.rejects(db.reciboStaff.create({ data: { organizacionId: O, sedeId: centro, profesionalId: bea, tipo: "UNIFORME", contenido: {} } }));
    });
  } finally { await db.$disconnect(); }
});

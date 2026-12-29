import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { PREFIJO_FIRMA } from "@nailnet/domain/consentimiento-staff";
import { createDatabase } from "../src/client.ts";
import { registrarAdelantoEn } from "../src/adelantos.ts";
import { aprobarLiquidacion, cargarLiquidacion, listarLiquidaciones, obtenerLiquidacion, pagarLiquidacion } from "../src/liquidaciones.ts";
import { guardarLegajo } from "../src/legajo-staff.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { acreditarReciboPapel, firmarRecibo, fotoRecibo, misRecibosSinFirmar, observarRecibo, obtenerRecibo, recibosDeSede, recibosObservados } from "../src/recibos-staff.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const firma = (relleno = 7) => { const b = Buffer.alloc(4000, relleno); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); return PREFIJO_FIRMA + b.toString("base64"); };

test("recibo de pago firmado (doc 60)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, F = a.franquiciado.id, ADM = a.admin.id, R = a.recepcion.id, P = a.profesional.id, O = a.org.id, centro = a.centro.id;
    const hoy = aLocal(new Date(), TZ).fecha;
    const dia = (n: number) => { const d = new Date(`${hoy}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    /** Otra persona con usuario y rol, para probar lo ajeno. */
    const usuario = async (nombre: string, rol: { rol: "PROFESIONAL"; alcance: "PROPIO" } | { rol: "ADMIN_SEDE"; alcance: "SEDE"; sedeId: string }) => {
      const u = await db.usuario.create({ data: { email: `${nombre}-${O}@example.invalid`, nombre, membresias: { create: { organizacionId: O } } } });
      await db.asignacionRol.create({ data: { organizacionId: O, usuarioId: u.id, ...rol } });
      return u.id;
    };
    const bea = (await crearProfesional(db, M, O, centro, { nombre: "Bea" })).id;
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Pérez" })).id;
    const sinUsuario = (await crearProfesional(db, M, O, centro, { nombre: "Clara" })).id;
    await db.profesional.update({ where: { id: ana }, data: { usuarioId: P } });
    const OTRA = await usuario("otra", { rol: "PROFESIONAL", alcance: "PROPIO" }), ADM_NORTE = await usuario("admin-norte", { rol: "ADMIN_SEDE", alcance: "SEDE", sedeId: a.norte.id });
    await db.profesional.update({ where: { id: bea }, data: { usuarioId: OTRA } });
    /** Una liquidación de un solo ajuste manual, aprobada. `n`: su día, para que no se pisen. */
    const aprobada = async (profesionalId: string, n: number) => {
      const { id } = await cargarLiquidacion(db, ADM, O, { sedeId: centro, profesionalId, desde: dia(n), hasta: dia(n), ajusteMonto: "10000", ajusteMotivo: "Reemplazo del sábado" });
      await aprobarLiquidacion(db, F, O, id);
      return id;
    };
    const pagada = async (profesionalId: string, n: number) => pagarLiquidacion(db, F, O, await aprobada(profesionalId, n), { medioPago: "TRANSFERENCIA" });

    const dePago = async (u: string, id: string) => { const r = await obtenerRecibo(db, u, O, id); assert.ok(r.tipo === "PAGO"); return r; };

    let recibo = "", liquidacion = "";
    await t.test("se genera al pagar, no antes, con lo que dice la liquidación", async () => {
      const id = liquidacion = await aprobada(ana, 20);
      assert.equal(await db.reciboStaff.count({ where: { organizacionId: O } }), 0);
      assert.equal((await obtenerLiquidacion(db, ADM, O, id)).recibo, null);
      // En efectivo con la caja cerrada no se paga: tampoco queda recibo.
      await assert.rejects(pagarLiquidacion(db, F, O, id, { medioPago: "EFECTIVO", desdeCaja: true }), /caja/);
      assert.equal(await db.reciboStaff.count({ where: { organizacionId: O } }), 0);
      recibo = (await pagarLiquidacion(db, F, O, id, { medioPago: "TRANSFERENCIA" })).reciboId!;
      const r = await dePago(P, recibo);
      assert.deepEqual([r.contenido.nombre, r.contenido.sede, r.contenido.desde, r.contenido.pagadoEl, r.contenido.medioPago, r.contenido.total], ["Ana Pérez", "Centro", dia(20), hoy, "TRANSFERENCIA", "1000000"]);
      assert.deepEqual(r.contenido.lineas, [{ concepto: "Premio", detalle: "Reemplazo del sábado", monto: "1000000" }]);
      assert.deepEqual([r.estado, r.dni, r.puede], ["PENDIENTE", null, { firmar: true, acreditar: false }]);
      assert.deepEqual((await listarLiquidaciones(db, P, O)).map(l => l.recibo), [{ id: recibo, estado: "PENDIENTE" }]);
    });

    await t.test("lo ven la persona, la administración de la sede y el dueño; nadie más", async () => {
      for (const u of [P, ADM, F, M]) assert.equal((await obtenerRecibo(db, u, O, recibo)).id, recibo);
      for (const u of [OTRA, R, ADM_NORTE, a.sinRol.id]) {
        await assert.rejects(obtenerRecibo(db, u, O, recibo), AccesoDenegado);
        await assert.rejects(firmarRecibo(db, u, O, recibo, { firma: firma(), dni: null }), AccesoDenegado);
        await assert.rejects(observarRecibo(db, u, O, recibo, { tipo: "NO_RECIBIDO", comentario: "No me lo dieron" }), AccesoDenegado);
        await assert.rejects(acreditarReciboPapel(db, u, O, recibo), AccesoDenegado);
        await assert.rejects(fotoRecibo(db, u, O, recibo), AccesoDenegado);
      }
      // Otra organización, un id mal formado y uno que no existe.
      const otraOrg = await crearFixture(db);
      await assert.rejects(obtenerRecibo(db, otraOrg.master.id, otraOrg.org.id, recibo), AccesoDenegado);
      await assert.rejects(obtenerRecibo(db, P, O, "nada"), AccesoDenegado);
      await assert.rejects(obtenerRecibo(db, P, O, crypto.randomUUID()), AccesoDenegado);
      for (const u of [P, R, ADM_NORTE]) await assert.rejects(recibosDeSede(db, u, O, { sedeId: centro }), AccesoDenegado);
      for (const u of [P, R]) assert.equal(await recibosObservados(db, u, O), null);
      assert.deepEqual([(await misRecibosSinFirmar(db, P, O)).map(r => r.id), await misRecibosSinFirmar(db, OTRA, O), await misRecibosSinFirmar(db, ADM, O)], [[recibo], [], []]);
    });

    await t.test("ni la administración ni el dueño firman por la persona, ni acreditan en papel si tiene usuario", async () => {
      for (const u of [ADM, F, M]) {
        await assert.rejects(firmarRecibo(db, u, O, recibo, { firma: firma(), dni: null }), AccesoDenegado);
        await assert.rejects(observarRecibo(db, u, O, recibo, { tipo: "NO_RECIBIDO", comentario: "No se lo di" }), AccesoDenegado);
        await assert.rejects(acreditarReciboPapel(db, u, O, recibo), /tiene usuario/);
      }
      await assert.rejects(acreditarReciboPapel(db, P, O, recibo), AccesoDenegado);
    });

    await t.test("avisos: con comentario, los ven el dueño y la administración, y no impiden firmar", async () => {
      await assert.rejects(observarRecibo(db, P, O, recibo, { tipo: "NO_RECIBIDO", comentario: "" }), /Contá qué pasó/);
      const aviso = { tipo: "MONTO_NO_COINCIDE", comentario: "Me dieron 8.000" };
      await Promise.all([observarRecibo(db, P, O, recibo, aviso), observarRecibo(db, P, O, recibo, aviso)]);
      const r = await obtenerRecibo(db, ADM, O, recibo);
      assert.deepEqual([r.estado, r.observaciones.map(o => o.comentario)], ["OBSERVADO", ["Me dieron 8.000"]], "el doble clic no lo repite");
      for (const u of [ADM, F, M]) assert.deepEqual((await recibosObservados(db, u, O))?.map(x => [x.id, x.aviso?.comentario]), [[recibo, "Me dieron 8.000"]]);
      assert.deepEqual(await recibosObservados(db, ADM_NORTE, O), []);
      const audit = await db.auditLog.findFirstOrThrow({ where: { accion: "recibo.staff.observar", entidadId: recibo } });
      assert.ok(!JSON.stringify(audit.datos).includes("8.000"), "la auditoría no lleva el comentario");
    });

    await t.test("firmar: exige el trazo y el mismo DNI que se mostró; dos envíos dejan una firma", async () => {
      await assert.rejects(firmarRecibo(db, P, O, recibo, { firma: "", dni: null }), /Falta la firma/);
      await guardarLegajo(db, ADM, O, ana, { dni: "30123456" });
      await assert.rejects(firmarRecibo(db, P, O, recibo, { firma: firma(), dni: null }), /DNI cambió/);
      const { dni } = await obtenerRecibo(db, P, O, recibo);
      assert.ok(dni);
      await Promise.all([firmarRecibo(db, P, O, recibo, { firma: firma(), dni, ip: "200.1.2.3", userAgent: "Android" }), firmarRecibo(db, P, O, recibo, { firma: firma(9), dni })]);
      await guardarLegajo(db, ADM, O, ana, { dni: "31999888" });
      const r = await obtenerRecibo(db, F, O, recibo);
      assert.deepEqual([r.estado, r.dni, r.firma?.tipo, r.firma?.por, !!r.firma?.png, r.puede.firmar, r.observaciones.length], ["FIRMADO", dni, "DIGITAL", "profesional", true, false, 1], "conserva el DNI con el que se firmó y el aviso");
      assert.equal(await db.auditLog.count({ where: { accion: "recibo.staff.firmar", entidadId: recibo } }), 1);
      await assert.rejects(observarRecibo(db, P, O, recibo, { tipo: "NO_RECIBIDO", comentario: "Tarde" }), /Ya firmaste/);
      assert.deepEqual([await misRecibosSinFirmar(db, P, O), await recibosObservados(db, ADM, O)], [[], []]);
    });

    await t.test("firmado en papel: solo sin usuario, con foto opcional sin metadatos, y nadie el suyo", async () => {
      const r1 = await pagada(sinUsuario, 20), r2 = await pagada(sinUsuario, 19), r3 = await pagada(sinUsuario, 18);
      assert.deepEqual((await obtenerRecibo(db, ADM, O, r1.reciboId!)).puede, { firmar: false, acreditar: true });
      await assert.rejects(acreditarReciboPapel(db, ADM, O, r1.reciboId!, new Uint8Array([1, 2, 3])), /imagen/);
      const papel = new Uint8Array(await sharp({ create: { width: 2400, height: 1800, channels: 3, background: "#fff" } }).withExif({ IFD0: { Make: "Celular" } }).jpeg().toBuffer());
      const dos = await Promise.allSettled([acreditarReciboPapel(db, ADM, O, r1.reciboId!, papel), acreditarReciboPapel(db, F, O, r1.reciboId!)]);
      assert.equal(dos.filter(x => x.status === "fulfilled").length, 1, "dos a la vez: gana una");
      await acreditarReciboPapel(db, ADM, O, r2.reciboId!, papel);
      const v = await obtenerRecibo(db, F, O, r2.reciboId!);
      assert.deepEqual([v.estado, v.firma?.por, v.firma?.conFoto, v.firma?.png, v.puede.acreditar], ["FIRMADO_PAPEL", "admin", true, null, false]);
      const meta = await sharp(await fotoRecibo(db, ADM, O, r2.reciboId!)).metadata();
      assert.deepEqual([meta.format, meta.width, meta.exif], ["webp", 1600, undefined]);
      // La administración con su email en el legajo de esa ficha no se acredita a sí misma.
      await guardarLegajo(db, M, O, sinUsuario, { email: `admin-${O}@example.invalid` });
      await assert.rejects(acreditarReciboPapel(db, ADM, O, r3.reciboId!), /tu propio recibo/);
      await acreditarReciboPapel(db, F, O, r3.reciboId!);
      assert.equal((await obtenerRecibo(db, F, O, r3.reciboId!)).firma?.conFoto, false);
      await assert.rejects(fotoRecibo(db, F, O, r3.reciboId!), AccesoDenegado);
    });

    await t.test("no firmar no frena el próximo pago; en $0 por adelantos también hay recibo", async () => {
      const r1 = await pagada(bea, 20);
      await db.$transaction(tx => registrarAdelantoEn(tx, ADM, O, { sedeId: centro, profesionalId: bea, monto: "10000", medioPago: "TRANSFERENCIA", motivo: null }));
      await db.adelanto.updateMany({ where: { profesionalId: bea }, data: { estado: "CONFIRMADO", respondidoEn: new Date() } });
      const r2 = await pagada(bea, 0);
      assert.equal(r2.gastoId, null);
      const c = (await dePago(OTRA, r2.reciboId!)).contenido;
      assert.deepEqual([c.generado, c.descontado, c.total, c.medioPago, c.adelantos.length], ["1000000", "-1000000", "0", null, 1]);
      const lista = await recibosDeSede(db, ADM, O, { sedeId: centro, sinFirmar: true });
      assert.deepEqual([lista.sinFirmar, lista.lista.map(r => r.id).sort()], [2, [r1.reciboId!, r2.reciboId!].sort()]);
      assert.equal((await recibosDeSede(db, ADM, O, { sedeId: centro })).lista.length, 6);
    });

    await t.test("una liquidación pagada antes de este cambio (sin recibo) no pide firma", async () => {
      const id = await aprobada(ana, 10);
      await db.liquidacionComision.update({ where: { id }, data: { estado: "PAGADA", pagadaEn: new Date(), pagadaPorId: F, medioPago: "TRANSFERENCIA" } });
      const l = await obtenerLiquidacion(db, P, O, id);
      assert.deepEqual([l.estado, l.recibo], ["PAGADA", null]);
      assert.deepEqual(await misRecibosSinFirmar(db, P, O), []);
    });

    await t.test("sin el usuario vinculado o con la membresía de baja, deja de ver el suyo", async () => {
      await db.membresiaOrganizacion.updateMany({ where: { usuarioId: P }, data: { activo: false } });
      await assert.rejects(obtenerRecibo(db, P, O, recibo), AccesoDenegado);
      await assert.rejects(misRecibosSinFirmar(db, P, O), AccesoDenegado);
      await db.membresiaOrganizacion.updateMany({ where: { usuarioId: P }, data: { activo: true } });
      await db.profesional.update({ where: { id: ana }, data: { usuarioId: null } });
      await assert.rejects(obtenerRecibo(db, P, O, recibo), AccesoDenegado);
      assert.equal((await obtenerRecibo(db, ADM, O, recibo)).firma?.por, "profesional");
    });

    await t.test("la base: nada se edita ni se borra, y cada firma tiene la forma de su tipo", async () => {
      await assert.rejects(db.reciboStaff.update({ where: { id: recibo }, data: { contenido: {} } }));
      await assert.rejects(db.reciboStaff.delete({ where: { id: recibo } }));
      await assert.rejects(db.reciboStaffFirma.update({ where: { reciboId: recibo }, data: { dni: "1" } }));
      await assert.rejects(db.reciboStaffFirma.delete({ where: { reciboId: recibo } }));
      await assert.rejects(db.reciboStaffObservacion.updateMany({ where: { reciboId: recibo }, data: { comentario: "Otra cosa" } }));
      await assert.rejects(db.reciboStaffObservacion.deleteMany({ where: { reciboId: recibo } }));
      await assert.rejects(db.reciboStaff.create({ data: { organizacionId: O, sedeId: centro, profesionalId: ana, tipo: "PAGO", contenido: {} } }), /ReciboStaff_origen/);
      await assert.rejects(db.reciboStaff.create({ data: { organizacionId: O, sedeId: centro, profesionalId: ana, tipo: "PAGO", liquidacionId: liquidacion, contenido: {} } }), /Unique constraint/);
      const libre = (await recibosDeSede(db, ADM, O, { sedeId: centro, sinFirmar: true })).lista[0]!.id;
      const base = { reciboId: libre, organizacionId: O, usuarioId: ADM }, png = Buffer.from(firma().slice(PREFIJO_FIRMA.length), "base64");
      await assert.rejects(db.reciboStaffFirma.create({ data: { ...base, tipo: "DIGITAL" } }), /ReciboStaffFirma_forma/);
      await assert.rejects(db.reciboStaffFirma.create({ data: { ...base, tipo: "PAPEL", firma: png } }), /ReciboStaffFirma_forma/);
      await assert.rejects(db.reciboStaffFirma.create({ data: { ...base, tipo: "DIGITAL", firma: Buffer.alloc(50) } }), /ReciboStaffFirma_png/);
      await assert.rejects(db.reciboStaffFirma.create({ data: { ...base, tipo: "PAPEL", foto: png } }), /ReciboStaffFirma_webp/);
    });
  } finally {
    await db.$disconnect();
  }
});

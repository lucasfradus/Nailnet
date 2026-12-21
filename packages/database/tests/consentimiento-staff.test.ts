import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { PREFIJO_FIRMA } from "@nailnet/domain/consentimiento-staff";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { vincularUsuarioProfesional } from "../src/comisiones.ts";
import {
  consentimientoStaffPendiente, firmarConsentimientoStaff, firmasDeProfesional, misFirmasStaff, obtenerFirmaStaff,
  publicarConsentimientoStaff, resumenConsentimientoStaff, ultimosDatosFirmante,
} from "../src/consentimiento-staff.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { crearFixture } from "../prisma/fixture.ts";

const CABECERA = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const firma = (relleno = 7) => { const b = Buffer.alloc(4000, relleno); Buffer.from(CABECERA).copy(b); return PREFIJO_FIRMA + b.toString("base64"); };
const TEXTO = "Me comprometo a no compartir los datos de las clientas fuera del sistema.";

test("consentimiento del staff (doc 47)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, P = a.profesional.id;

    await t.test("sin texto publicado no se le exige a nadie", async () => {
      assert.equal(await consentimientoStaffPendiente(db, P, O), null);
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: crypto.randomUUID(), firma: firma() }), DatosInvalidos);
    });

    await t.test("solo el master publica", async () => {
      for (const u of [a.franquiciado.id, a.admin.id, a.recepcion.id, P]) {
        await assert.rejects(publicarConsentimientoStaff(db, u, O, { titulo: "Compromiso", texto: TEXTO }), AccesoDenegado);
      }
      await assert.rejects(publicarConsentimientoStaff(db, M, O, { titulo: "Compromiso", texto: "corto" }), DatosInvalidos);
      const v1 = await publicarConsentimientoStaff(db, M, O, { titulo: "Compromiso", texto: TEXTO });
      assert.equal(v1.version, 1);
    });

    await t.test("solo el rol Staff tiene que firmar", async () => {
      for (const u of [M, a.franquiciado.id, a.admin.id, a.recepcion.id]) assert.equal(await consentimientoStaffPendiente(db, u, O), null);
      const pendiente = await consentimientoStaffPendiente(db, P, O);
      assert.equal(pendiente?.version, 1);
      await assert.rejects(firmarConsentimientoStaff(db, a.recepcion.id, O, { versionId: pendiente!.id, firma: firma() }), AccesoDenegado);
      await assert.rejects(firmarConsentimientoStaff(db, a.sinRol.id, O, { versionId: pendiente!.id, firma: firma() }), AccesoDenegado);
    });

    await t.test("firma inválida, versión ajena y firma válida", async () => {
      const v = (await consentimientoStaffPendiente(db, P, O))!;
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: v.id, firma: "" }), DatosInvalidos);
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: crypto.randomUUID(), firma: firma() }), DatosInvalidos);
      const f = await firmarConsentimientoStaff(db, P, O, { versionId: v.id, firma: firma(), ip: "200.1.2.3", userAgent: "Mozilla/5.0 (Android)" });
      // Doble envío: devuelve la misma firma, no crea otra.
      const otra = await firmarConsentimientoStaff(db, P, O, { versionId: v.id, firma: firma(9) });
      assert.equal(otra.id, f.id);
      assert.equal(await consentimientoStaffPendiente(db, P, O), null);
      assert.equal(await db.consentimientoStaffFirma.count({ where: { usuarioId: P } }), 1);
      const auditoria = await db.auditLog.findFirst({ where: { organizacionId: O, accion: "consentimiento.staff.firmar", entidadId: f.id } });
      assert.equal(auditoria?.actorId, P);
    });

    await t.test("dos firmas simultáneas de la misma versión dejan una sola", async () => {
      const v2 = await publicarConsentimientoStaff(db, M, O, { titulo: "Compromiso", texto: TEXTO + " Versión 2." });
      const [x, y] = await Promise.all([
        firmarConsentimientoStaff(db, P, O, { versionId: v2.id, firma: firma() }),
        firmarConsentimientoStaff(db, P, O, { versionId: v2.id, firma: firma(8) }),
      ]);
      assert.equal(x.id, y.id);
    });

    await t.test("una versión nueva obliga a firmar otra vez, y no se firma la anterior", async () => {
      const anterior = (await db.consentimientoStaffVersion.findFirst({ where: { organizacionId: O }, orderBy: { version: "desc" } }))!;
      const v3 = await publicarConsentimientoStaff(db, M, O, { titulo: "Compromiso de confidencialidad", texto: TEXTO + " Versión 3." });
      assert.equal(v3.version, 3);
      assert.equal((await consentimientoStaffPendiente(db, P, O))?.id, v3.id);
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: anterior.id, firma: firma() }), /versión nueva/);
    });

    await t.test("textos y firmas no se modifican ni se borran; la firma tiene que ser un PNG", async () => {
      await assert.rejects(db.consentimientoStaffVersion.updateMany({ where: { organizacionId: O }, data: { texto: TEXTO + " editado" } }));
      await assert.rejects(db.consentimientoStaffFirma.deleteMany({ where: { usuarioId: P } }));
      await assert.rejects(db.$executeRaw`INSERT INTO "ConsentimientoStaffFirma" (id, "organizacionId", "versionId", "usuarioId", nombre, email, firma) SELECT gen_random_uuid(), "organizacionId", id, ${a.admin.id}::uuid, 'x', 'x', '\\x00'::bytea FROM "ConsentimientoStaffVersion" WHERE "organizacionId" = ${O}::uuid LIMIT 1`);
    });

    await t.test("quién ve las firmas: la persona, el master y la administración de sus sedes", async () => {
      // El usuario del staff queda vinculado a una ficha de la sede Centro.
      const ficha = (await crearProfesional(db, M, O, a.centro.id, { nombre: "Profesional", apellido: "Demo" })).id;
      await vincularUsuarioProfesional(db, M, O, ficha, a.profesional.email);
      const v3 = (await db.consentimientoStaffVersion.findFirst({ where: { organizacionId: O }, orderBy: { version: "desc" } }))!;
      const f = await firmarConsentimientoStaff(db, P, O, { versionId: v3.id, firma: firma() });

      const estado = await firmasDeProfesional(db, a.admin.id, O, ficha);
      assert.equal(estado?.firmoVigente, true);
      assert.deepEqual(estado?.firmas.map(x => x.version), [3, 2, 1]);
      assert.equal((await misFirmasStaff(db, P, O)).firmas.length, 3);

      for (const u of [M, a.franquiciado.id, a.admin.id, P]) {
        const completa = await obtenerFirmaStaff(db, u, O, f.id);
        assert.equal(completa.version, 3);
        assert.equal(completa.email, a.profesional.email);
        assert.ok(completa.firmaPng.length > 100);
      }
      // Recepción no administra el staff.
      await assert.rejects(obtenerFirmaStaff(db, a.recepcion.id, O, f.id), AccesoDenegado);
      await assert.rejects(firmasDeProfesional(db, a.recepcion.id, O, ficha), AccesoDenegado);
    });

    await t.test("resumen del master: quién firmó la vigente", async () => {
      await assert.rejects(resumenConsentimientoStaff(db, a.admin.id, O), AccesoDenegado);
      const r = await resumenConsentimientoStaff(db, M, O);
      assert.equal(r.vigente?.version, 3);
      assert.deepEqual(r.anteriores.map(v => v.version), [2, 1]);
      assert.deepEqual(r.staff.map(s => [s.usuarioId, !!s.firma]), [[P, true]]);
    });

    await t.test("datos de quien firma: el texto con marcadores los pide y quedan con la firma (doc 53)", async () => {
      const acuerdo = "Entre el Centro y {{nombre}}, DNI {{dni}}, CUIT {{cuit}}, con domicilio en {{domicilio}}. Fecha: {{fecha}}.";
      assert.deepEqual(await ultimosDatosFirmante(db, P, O), {});
      await assert.rejects(publicarConsentimientoStaff(db, M, O, { titulo: "Acuerdo", texto: acuerdo + " {{dnni}}" }), /no existen/);
      const v4 = await publicarConsentimientoStaff(db, M, O, { titulo: "Acuerdo de uso del puesto", texto: acuerdo });
      const datos = { nombre: "Ana Pérez", dni: "30123456", cuit: "27301234568", domicilio: "Av. Siempreviva 742, Pilar" };
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: v4.id, firma: firma() }), /Completá: Nombre/);
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: v4.id, firma: firma(), firmante: { ...datos, cuit: "27301234567" } }), /CUIT/);
      assert.equal((await consentimientoStaffPendiente(db, P, O))?.id, v4.id);
      const f = await firmarConsentimientoStaff(db, P, O, { versionId: v4.id, firma: firma(), firmante: { ...datos, cuenta: "no se pide" } });
      const guardado = { nombre: "Ana Pérez", dni: "30.123.456", cuit: "27-30123456-8", domicilio: "Av. Siempreviva 742, Pilar" };
      assert.deepEqual((await obtenerFirmaStaff(db, M, O, f.id)).datos, guardado);
      assert.deepEqual(await ultimosDatosFirmante(db, P, O), guardado);
      // Son evidencia: no se pueden cambiar después.
      await assert.rejects(db.consentimientoStaffFirma.update({ where: { id: f.id }, data: { datos: { ...guardado, dni: "1" } } }));
      // Las firmas de textos sin marcadores no guardan datos.
      const sinDatos = (await db.consentimientoStaffFirma.findMany({ where: { usuarioId: P, id: { not: f.id } }, select: { datos: true } }));
      assert.ok(sinDatos.length > 0 && sinDatos.every(x => x.datos === null));
    });
  } finally {
    await db.$disconnect();
  }
});

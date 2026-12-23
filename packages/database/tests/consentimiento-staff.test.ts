import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { AccesoDenegado } from "@nailnet/domain";
import { PREFIJO_FIRMA } from "@nailnet/domain/consentimiento-staff";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { vincularUsuarioProfesional } from "../src/comisiones.ts";
import {
  anularFirmaStaff, consentimientoStaffPendiente, firmarConsentimientoStaff, firmasDeProfesional, ingresoStaffPendiente, misFirmasStaff, obtenerFirmaStaff,
  publicarConsentimientoStaff, resumenConsentimientoStaff, ultimosDatosFirmante,
} from "../src/consentimiento-staff.ts";
import { fotoDni, ladosDniFaltantes, subirFotosDni, subirFotosDniPropias } from "../src/fotos-dni.ts";
import { obtenerLegajo } from "../src/legajo-staff.ts";
import { crearProfesional } from "../src/profesionales.ts";
import { crearFixture } from "../prisma/fixture.ts";

const CABECERA = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const firma = (relleno = 7) => { const b = Buffer.alloc(4000, relleno); Buffer.from(CABECERA).copy(b); return PREFIJO_FIRMA + b.toString("base64"); };
const foto = async (color: string, lado = 2000) => new Uint8Array(await sharp({ create: { width: lado, height: Math.round(lado * 0.6), channels: 3, background: color } }).withExif({ IFD0: { Make: "Celular" } }).jpeg().toBuffer());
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
      // Doc 56: con ficha, sin las dos fotos del DNI no se firma, y no queda nada a medias.
      assert.deepEqual((await ingresoStaffPendiente(db, P, O))?.dni, ["FRENTE", "DORSO"]);
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: v3.id, firma: firma() }), /dos fotos de tu DNI/);
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: v3.id, firma: firma(), fotosDni: { FRENTE: await foto("red") } }), /dos fotos/);
      await assert.rejects(firmarConsentimientoStaff(db, P, O, { versionId: v3.id, firma: firma(), fotosDni: { FRENTE: await foto("red"), DORSO: new Uint8Array(500) } }), /No pudimos leer/);
      assert.equal(await db.fotoDniStaff.count({ where: { profesionalId: ficha } }), 0);
      const f = await firmarConsentimientoStaff(db, P, O, { versionId: v3.id, firma: firma(), fotosDni: { FRENTE: await foto("red"), DORSO: await foto("blue") } });
      assert.equal(await ingresoStaffPendiente(db, P, O), null);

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
      assert.deepEqual(await ingresoStaffPendiente(db, P, O).then(x => [x?.consentimiento?.id, x?.dni]), [v4.id, []], "las fotos no se piden otra vez con cada versión");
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

    await t.test("fotos del DNI: a quien ya firmó se le piden solas; privadas y sin metadatos (doc 56)", async () => {
      const ficha = (await db.profesional.findFirstOrThrow({ where: { organizacionId: O, usuarioId: P } })).id;
      // Como quien firmó antes de que se pidieran las fotos.
      await db.fotoDniStaff.deleteMany({ where: { profesionalId: ficha } });
      assert.deepEqual(await ingresoStaffPendiente(db, P, O), { consentimiento: null, dni: ["FRENTE", "DORSO"] });
      for (const u of [M, a.admin.id, a.recepcion.id]) assert.equal(await ingresoStaffPendiente(db, u, O), null, "solo el staff");
      await assert.rejects(subirFotosDniPropias(db, P, O, { FRENTE: await foto("red") }), /dorso/);
      // La administración sube una por ella: a la persona le queda pendiente solo la otra.
      await subirFotosDni(db, a.admin.id, O, ficha, { FRENTE: await foto("green") });
      assert.deepEqual(await ladosDniFaltantes(db, P, O), ["DORSO"]);
      await Promise.allSettled([subirFotosDniPropias(db, P, O, { DORSO: await foto("blue") }), subirFotosDniPropias(db, P, O, { DORSO: await foto("blue") })]);
      assert.equal(await ingresoStaffPendiente(db, P, O), null);

      const fotos = (await obtenerLegajo(db, a.admin.id, O, ficha)).fotos;
      assert.deepEqual(fotos.map(f => f.lado), ["FRENTE", "DORSO"]);
      const meta = await sharp(await fotoDni(db, P, O, fotos[0]!.id)).metadata();
      assert.deepEqual([meta.format, meta.width, meta.exif], ["webp", 1600, undefined]);
      for (const u of [M, a.franquiciado.id, a.admin.id]) assert.ok((await fotoDni(db, u, O, fotos[0]!.id)).byteLength > 100);
      await assert.rejects(fotoDni(db, a.recepcion.id, O, fotos[0]!.id), AccesoDenegado);
      await assert.rejects(subirFotosDni(db, a.recepcion.id, O, ficha, { FRENTE: await foto("red") }), AccesoDenegado);
      await assert.rejects(subirFotosDni(db, a.admin.id, O, ficha, {}), /al menos una/);
      // Reemplazar da otro id: el enlace viejo deja de valer.
      await subirFotosDni(db, a.admin.id, O, ficha, { FRENTE: await foto("black") });
      await assert.rejects(fotoDni(db, a.admin.id, O, fotos[0]!.id), AccesoDenegado);
      await assert.rejects(db.fotoDniStaff.create({ data: { organizacionId: O, profesionalId: (await crearProfesional(db, M, O, a.centro.id, { nombre: "X" })).id, lado: "FRENTE", datos: new Uint8Array(500), subidaPorId: M } }), /FotoDniStaff_webp/);
      const log = await db.auditLog.findFirstOrThrow({ where: { organizacionId: O, accion: "profesional.dni.fotos" } });
      assert.equal(JSON.stringify(log).includes("RIFF"), false);
    });

    await t.test("legajo: sugiere lo que completó al firmar (doc 56)", async () => {
      const ficha = (await db.profesional.findFirstOrThrow({ where: { organizacionId: O, usuarioId: P } })).id;
      const { sugeridos } = await obtenerLegajo(db, a.admin.id, O, ficha);
      assert.deepEqual(sugeridos, { dni: "30.123.456", cuil: "27-30123456-8", domicilio: "Av. Siempreviva 742, Pilar", email: a.profesional.email });
    });

    await t.test("anular la firma: firma de nuevo desde cero y la anterior queda (doc 58)", async () => {
      const ficha = (await db.profesional.findFirstOrThrow({ where: { organizacionId: O, usuarioId: P } })).id;
      const [vieja, anterior] = (await misFirmasStaff(db, P, O)).firmas;
      const f = vieja!.id;
      for (const u of [a.recepcion.id, P]) await assert.rejects(anularFirmaStaff(db, u, O, f, "CUIT mal"), AccesoDenegado);
      assert.equal((await firmasDeProfesional(db, P, O, ficha))?.puedeAnular, false);
      await assert.rejects(anularFirmaStaff(db, a.admin.id, O, f, "  "), /motivo/);
      await assert.rejects(anularFirmaStaff(db, a.admin.id, O, anterior!.id, "CUIT mal"), /versión anterior/);
      assert.equal(await ingresoStaffPendiente(db, P, O), null);

      const dos = await Promise.allSettled([anularFirmaStaff(db, a.admin.id, O, f, "CUIT mal"), anularFirmaStaff(db, a.admin.id, O, f, "CUIT mal")]);
      assert.deepEqual(dos.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      const pendiente = (await ingresoStaffPendiente(db, P, O))!;
      assert.equal(pendiente.consentimiento?.version, 4);
      assert.deepEqual(pendiente.dni, [], "las fotos ya cargadas no se piden de nuevo");
      assert.deepEqual(await ultimosDatosFirmante(db, P, O), {}, "el formulario arranca vacío");
      assert.deepEqual((await obtenerLegajo(db, a.admin.id, O, ficha)).sugeridos, { email: a.profesional.email });
      assert.deepEqual((await resumenConsentimientoStaff(db, M, O)).staff.map(s => s.firma), [null]);
      const constancia = await obtenerFirmaStaff(db, a.admin.id, O, f);
      assert.equal(constancia.anulada?.motivo, "CUIT mal");
      assert.equal(constancia.datos?.dni, "30.123.456");
      await assert.rejects(db.consentimientoStaffAnulacion.deleteMany({ where: { firmaId: f } }));

      const datos = { nombre: "Ana Pérez", dni: "30123456", cuit: "27301234568", domicilio: "Calle Nueva 123, Pilar" };
      const firmar = () => firmarConsentimientoStaff(db, P, O, { versionId: pendiente.consentimiento!.id, firma: firma(), firmante: datos });
      const [x, y] = await Promise.all([firmar(), firmar()]);
      assert.equal(x.id, y.id);
      assert.notEqual(x.id, f);
      assert.equal(await ingresoStaffPendiente(db, P, O), null);
      assert.equal((await ultimosDatosFirmante(db, P, O)).domicilio, datos.domicilio);
      const estado = (await firmasDeProfesional(db, a.admin.id, O, ficha))!;
      assert.deepEqual([estado.firmoVigente, estado.puedeAnular, estado.firmas.filter(v => v.vigente).map(v => v.id)], [true, true, [x.id]]);
      const log = await db.auditLog.findFirstOrThrow({ where: { organizacionId: O, accion: "consentimiento.staff.anular", entidadId: f } });
      assert.equal(log.actorId, a.admin.id);
      assert.equal(JSON.stringify(log).includes("CUIT"), false);
    });
  } finally {
    await db.$disconnect();
  }
});

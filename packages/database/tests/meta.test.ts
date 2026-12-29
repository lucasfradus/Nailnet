import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { aUtc } from "@nailnet/domain/agenda";
import type { ReservaPublicaRespuesta } from "@nailnet/contracts/publico";
import { createDatabase } from "../src/client.ts";
import { abrirCaja } from "../src/caja.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { publicarConsentimiento, registrarConsentimiento } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { CLAVE_AVISO_META, TIPO_JOB_META, buscarEventosMeta, limpiarOrigenesMeta, procesarEventoMeta, type EventoMeta } from "../src/meta.ts";
import { aplicarPago } from "../src/pagos.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { crearReservaPublica } from "../src/publico.ts";
import { marcarAtendida, reprogramarReserva } from "../src/reservas.ts";
import { anularVenta, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const FECHA = "2099-10-13";
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, "America/Argentina/Buenos_Aires"); };
const ahora = new Date("2099-10-01T12:00:00Z");

test("conversiones de Meta desde el servidor (doc 46)", async t => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat.id, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "PORCENTAJE", valor: "30" }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, precio: "30000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [semi] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    await abrirCaja(db, R, O, { sedeId: centro, montoInicial: "0" });
    const reservar = async (hhmm: string, quien: string, medicion: { fbp: string | null; fbc: string | null } | undefined) => {
      const r = await crearReservaPublica(db, {
        solicitud: { sedeId: centro, fecha: FECHA, inicio: en(hhmm).toISOString(), items: [{ servicioId: semi }], cliente: { nombre: quien, email: `${quien}-${O}@example.invalid`, telefono: "1155551234" }, aceptaTerminos: true, medicion },
        claveIdempotencia: randomUUID(), userAgent: "Mozilla/5.0", portal: "https://turnos.example",
      }, ahora);
      assert.equal(r.codigo, 201);
      return (r.cuerpo as ReservaPublicaRespuesta).reservaId;
    };
    const cookies = { fbp: "fb.1.1.2", fbc: "fb.1.1.abc" };
    const jobs = async () => (await db.job.findMany({ where: { organizacionId: O, tipo: TIPO_JOB_META }, orderBy: { createdAt: "asc" } }));
    const enviados: EventoMeta[] = [];
    const procesar = async (evento: string, id: string) => procesarEventoMeta(db, async e => { enviados.push(e); }, (await jobs()).find(j => j.clave === `${TIPO_JOB_META}:${evento}:${id}`)!);
    const luego = () => new Date(Date.now() + 2 * 3_600_000);

    await t.test("la migración publica el aviso una vez, solo donde ya hay términos", async () => {
      const sql = await readFile(new URL("../prisma/migrations/202701110010_origen_meta/migration.sql", import.meta.url), "utf8");
      // Solo en esta organización: los otros tests corren a la vez en la misma base.
      const insert = sql.slice(sql.indexOf('INSERT INTO "ConsentimientoVersion"')).replace("WHERE EXISTS", `WHERE o."id" = '${O}' AND EXISTS`);
      const avisos = () => db.consentimientoVersion.count({ where: { organizacionId: O, clave: CLAVE_AVISO_META, tipo: "TERMINOS" } });
      await db.$executeRawUnsafe(insert);
      assert.equal(await avisos(), 0, "sin términos publicados no agrega nada");
      await publicarConsentimiento(db, M, O, { tipo: "TERMINOS", clave: "terminos", titulo: "Términos", texto: "Acepto los términos y condiciones del servicio de turnos." });
      const sinAviso = await reservar("08:00", "sinaviso", cookies);
      assert.equal(await db.origenMeta.count({ where: { reservaId: sinAviso } }), 0, "sin aviso publicado no se guarda el origen");
      await db.$executeRawUnsafe(insert);
      await db.$executeRawUnsafe(insert);
      assert.equal(await avisos(), 1);
      // La versión corta se suma una sola vez y no pisa la anterior.
      const breve = (await readFile(new URL("../prisma/migrations/202701120010_aviso_meta_breve/migration.sql", import.meta.url), "utf8")).replace(`WHERE c."clave"`, `WHERE c."organizacionId" = '${O}' AND c."clave"`);
      await db.$executeRawUnsafe(breve); await db.$executeRawUnsafe(breve);
      const versiones = await db.consentimientoVersion.findMany({ where: { organizacionId: O, clave: CLAVE_AVISO_META }, orderBy: { version: "asc" } });
      assert.deepEqual(versiones.map(v => [v.version, v.texto.includes("avisanos y listo")]), [[1, false], [2, true]]);
    });

    let raiz = "", nueva = "", venta = "";
    await t.test("reserva: guarda el origen, encola una vez y manda lo mismo que el pixel", async () => {
      raiz = await reservar("10:00", "lucia", cookies);
      const sinPixel = await reservar("12:00", "sinpixel", undefined);
      assert.equal(await db.origenMeta.count({ where: { reservaId: sinPixel } }), 0);
      await buscarEventosMeta(db); await buscarEventosMeta(db);
      assert.deepEqual((await jobs()).map(j => j.clave), [`${TIPO_JOB_META}:Schedule:${raiz}`]);
      assert.doesNotMatch(JSON.stringify((await jobs())[0]!.payload), /example|5555/, "el trabajo no guarda datos personales");
      assert.deepEqual(await procesar("Schedule", raiz), { enviado: true });
      const { fecha, ...e } = enviados.at(-1)!;
      assert.ok(Math.abs(fecha.getTime() - Date.now()) < 120_000, "la hora es la real, no corrida por la zona");
      assert.deepEqual(e, { nombre: "Schedule", eventoId: `reserva-${raiz}`, lugar: "web", email: `lucia-${O}@example.invalid`, telefono: "1155551234", fbp: cookies.fbp, fbc: cookies.fbc, userAgent: "Mozilla/5.0", paginaUrl: "https://turnos.example/centro", valor: 30000, categoria: "Reserva", sede: "Centro", ordenId: raiz });
    });

    await t.test("asistencia y venta: siguen la reprogramación, esperan una hora y la venta descuenta la seña", async () => {
      const checkout = await db.checkoutPago.create({ data: { organizacionId: O, sedeId: centro, reservaId: raiz, proveedor: "MERCADO_PAGO", ambiente: "PRUEBA", monto: "9000.00", expiraEn: new Date(ahora.getTime() + 900_000) } });
      await aplicarPago(db, { sedeId: centro, ambiente: "PRUEBA", cuentaId: "c1" }, { id: `9${Date.now()}`, status: "approved", statusDetail: "accredited", monto: "9000.00", moneda: "ARS", referenciaExterna: checkout.id, cobradorId: "c1", aprobadoEn: ahora }, ahora);
      await reprogramarReserva(db, R, O, raiz, { fecha: FECHA, inicio: en("15:00") }, ahora);
      nueva = (await db.reserva.findFirstOrThrow({ where: { reemplazaId: raiz } })).id;
      await marcarAtendida(db, R, O, nueva, en("15:00"));
      venta = (await registrarVenta(db, R, O, { sedeId: centro, reservaId: nueva, productos: [], cobros: [{ medio: "EFECTIVO", monto: "21000" }], claveIdempotencia: randomUUID() })).id;
      await buscarEventosMeta(db);
      assert.equal((await jobs()).length, 1, "recién pasado: todavía se puede corregir");
      await buscarEventosMeta(db, luego()); await buscarEventosMeta(db, luego());
      assert.deepEqual((await jobs()).map(j => j.clave).sort(), [`Purchase:${venta}`, `Schedule:${raiz}`, `TurnoAtendido:${nueva}`].map(c => `${TIPO_JOB_META}:${c}`).sort());
      await procesar("TurnoAtendido", nueva);
      assert.deepEqual([enviados.at(-1)!.eventoId, enviados.at(-1)!.lugar, enviados.at(-1)!.valor, enviados.at(-1)!.fbc], [`atendido-${nueva}`, "local", null, cookies.fbc]);
      await procesar("Purchase", venta);
      assert.deepEqual([enviados.at(-1)!.eventoId, enviados.at(-1)!.valor], [`venta-${venta}`, 21000]);
    });

    await t.test("al enviar se respeta lo último: consentimiento retirado o venta anulada", async () => {
      const antes = enviados.length;
      const { clienteId } = await db.reserva.findUniqueOrThrow({ where: { id: raiz } });
      const version = await db.consentimientoVersion.findFirstOrThrow({ where: { organizacionId: O, clave: CLAVE_AVISO_META }, orderBy: { version: "desc" } });
      await registrarConsentimiento(db, R, O, { clienteId: clienteId!, versionId: version.id, sedeId: centro, accion: "REVOCA" });
      assert.deepEqual(await procesar("Schedule", raiz), { omitido: "sin consentimiento" });
      const otra = await reservar("18:00", "lucia", cookies);
      assert.equal(await db.origenMeta.count({ where: { reservaId: otra } }), 0, "volver a reservar no reactiva el envío");
      assert.deepEqual(await procesar("Schedule", raiz), { omitido: "sin consentimiento" });
      await registrarConsentimiento(db, R, O, { clienteId: clienteId!, versionId: version.id, sedeId: centro, accion: "ACEPTA" });
      await anularVenta(db, R, O, venta, { motivo: "Cobrada por error", reponerStock: false });
      assert.deepEqual(await procesar("Purchase", venta), { omitido: "venta anulada" });
      assert.equal(enviados.length, antes);
    });

    await t.test("los orígenes se borran a los 90 días", async () => {
      assert.equal(await db.origenMeta.count({ where: { organizacionId: O } }), 1);
      await limpiarOrigenesMeta(db);
      assert.equal(await db.origenMeta.count({ where: { organizacionId: O } }), 1);
      await limpiarOrigenesMeta(db, new Date(Date.now() + 91 * 86_400_000));
      assert.equal(await db.origenMeta.count({ where: { organizacionId: O } }), 0);
    });
  } finally { await db.$disconnect(); }
});

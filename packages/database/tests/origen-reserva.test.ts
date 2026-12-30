import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { sumarDias } from "@nailnet/domain/gastos";
import { validarReservaPublica, type ReservaPublicaRespuesta } from "@nailnet/contracts/publico";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente, publicarConsentimiento } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { guardarReservasMeta, limpiarIdentificadoresOrigen, reporteOrigen } from "../src/origen-reserva.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { crearReservaPublica } from "../src/publico.ts";
import { cancelarReserva, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires", FECHA = "2099-10-13", DIA = 86_400_000;
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");
const visita = (extra: object, dias = 0) => ({ visitaEn: new Date(ahora.getTime() - dias * DIA).toISOString(), ...extra });
const META = { utmSource: "meta", utmMedium: "paid", utmCampaign: "Verano", utmContent: "Video", campaignId: "120", adId: "140", fbclid: "IwAR_1", referrer: "https://l.instagram.com/" };
const BIO = { utmSource: "instagram", utmMedium: "organic", utmCampaign: "bio" };

test("origen de las reservas web (doc 67)", async t => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat.id, nombre: "Semi", duracionMinutos: 30, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, precio: "30000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [semi] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    await publicarConsentimiento(db, M, O, { tipo: "TERMINOS", clave: "terminos", titulo: "Términos", texto: "Acepto los términos y condiciones del servicio de turnos." });

    let telefono = 1155550000;
    // Pasa por la misma validación que la ruta pública.
    const reservar = async (hhmm: string, quien: string, origen: unknown, extra: { telefono?: string; clave?: string } = {}) => {
      const v = validarReservaPublica({ sedeId: centro, fecha: FECHA, inicio: en(hhmm).toISOString(), items: [{ servicioId: semi }], cliente: { nombre: quien, email: `${quien}-${O}@example.invalid`, telefono: extra.telefono ?? String(++telefono) }, aceptaTerminos: true, origen });
      assert.ok(v.ok, "un origen inválido no impide reservar");
      const r = await crearReservaPublica(db, { solicitud: v.valor, claveIdempotencia: extra.clave ?? randomUUID() }, ahora);
      assert.equal(r.codigo, 201);
      const cuerpo = r.cuerpo as ReservaPublicaRespuesta;
      return { ...cuerpo, fila: await db.origenReserva.findUnique({ where: { reservaId: cuerpo.reservaId } }) };
    };
    const hoy = aLocal(new Date(), TZ).fecha;
    const periodo = { sedeId: centro, desde: hoy, hasta: sumarDias(hoy, 1) };
    const reporte = () => reporteOrigen(db, M, O, periodo);
    const fila = (r: Awaited<ReturnType<typeof reporte>>, origen: string) => { const c: Partial<(typeof r.origenes)[number]> = { ...r.origenes.find(o => o.origen === origen)! }; delete c.origen; return c; };

    let deMeta = "";
    await t.test("el servidor decide el origen con la ventana de 7 días", async () => {
      const m = await reservar("08:00", "lucia", { principal: visita(META, 3), ultima: visita({ ...BIO, fbclid: "x" }, 1) });
      deMeta = m.reservaId;
      assert.deepEqual([m.fila?.origen, m.fila?.utmCampaign, m.fila?.campaignId, m.fila?.adId, m.fila?.fbclid], ["META_PAGO", "Verano", "120", "140", "IwAR_1"]);
      assert.deepEqual([(m.fila?.ultimaVisita as { utmSource: string }).utmSource, "fbclid" in (m.fila?.ultimaVisita as object)], ["instagram", false]);
      assert.equal((await reservar("08:30", "vencida", { principal: visita(META, 8), ultima: null })).fila?.origen, "SIN_IDENTIFICAR");
      assert.equal((await reservar("09:00", "bio", { principal: visita(BIO), ultima: null })).fila?.origen, "ORGANICO");
      assert.equal((await reservar("09:30", "soloclic", { principal: visita({ fbclid: "IwAR_2" }), ultima: null })).fila?.origen, "SIN_IDENTIFICAR");
      assert.equal((await reservar("10:00", "otro", { principal: visita({ utmSource: "google", utmMedium: "cpc" }), ultima: null })).fila?.origen, "OTRO");
      assert.equal((await reservar("10:30", "nada", undefined)).fila?.origen, "SIN_IDENTIFICAR");
    });

    await t.test("datos externos: se recortan o se ignoran, y siempre se reserva", async () => {
      const r = await reservar("11:00", "rara", { principal: visita({ utmSource: "meta", utmMedium: "paid", utmCampaign: `a\u0000${"x".repeat(900)}`, campaignId: "1; DROP", fbclid: "<script>", referrer: 5 }, -400), ultima: "basura" });
      assert.equal(r.fila?.utmCampaign?.length, 250);
      assert.ok(!r.fila?.utmCampaign?.includes("\u0000"));
      assert.deepEqual([r.fila?.campaignId, r.fila?.fbclid, r.fila?.referrer, r.fila?.visitaEn?.getTime()], [null, null, null, ahora.getTime()]);
      for (const [n, o] of ["texto", 7, [], { principal: { visitaEn: "nunca" } }].entries()) assert.equal((await reservar(["11:30", "12:00", "12:30", "13:00"][n]!, `mala${n}`, o)).fila?.origen, "SIN_IDENTIFICAR");
      await cancelarTodas(["rara", "mala0", "mala1", "mala2", "mala3"]);
    });
    /** Fuera del reporte: se borran para que los totales de abajo se lean fácil. */
    async function cancelarTodas(quienes: string[]) {
      await db.reserva.updateMany({ where: { organizacionId: O, cliente: { email: { in: quienes.map(q => `${q}-${O}@example.invalid`) } } }, data: { createdAt: new Date("2020-01-01T12:00:00Z") } });
    }

    await t.test("nuevo o habitual: por ficha o por teléfono, sin contar las vencidas; reintentar no cambia nada", async () => {
      const clave = randomUUID();
      const uno = await reservar("14:00", "vero", { principal: visita(BIO), ultima: null }, { telefono: "1144440000", clave });
      assert.equal(uno.tipoCliente, "nuevo");
      const repetida = await reservar("14:00", "vero", { principal: visita(META), ultima: null }, { telefono: "1144440000", clave });
      assert.deepEqual([repetida.reservaId, repetida.tipoCliente, repetida.fila?.origen], [uno.reservaId, "nuevo", "ORGANICO"]);
      assert.equal((await reservar("14:30", "vero", undefined, { telefono: "1144440000" })).tipoCliente, "habitual");
      const delLocal = await crearCliente(db, R, O, centro, { nombre: "Mora", telefono: "+54 9 11 3333-0000" });
      await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: delLocal.id, items: [{ servicioId: semi }], inicio: en("15:00") }, ahora);
      assert.equal((await reservar("15:30", "mora", undefined, { telefono: "11 3333-0000" })).tipoCliente, "habitual", "la ficha del local no tenía email");
      const v = await reservar("16:00", "vence", undefined, { telefono: "1122220000" });
      await db.reserva.update({ where: { id: v.reservaId }, data: { estado: "EXPIRADA" } });
      assert.equal((await reservar("16:30", "vence", undefined, { telefono: "1122220000" })).tipoCliente, "nuevo");
    });

    await t.test("si no se puede guardar el origen, la reserva se hace igual", async () => {
      const falla = new Proxy(db, { get: (o, k) => (k === "origenReserva" ? { create: async () => { throw new Error("caída"); } } : Reflect.get(o, k)) }) as typeof db;
      const v = validarReservaPublica({ sedeId: centro, fecha: FECHA, inicio: en("17:00").toISOString(), items: [{ servicioId: semi }], cliente: { nombre: "Sin", email: `sin-${O}@example.invalid`, telefono: "1199990000" }, aceptaTerminos: true, origen: { principal: visita(META), ultima: null } });
      assert.ok(v.ok);
      const r = await crearReservaPublica(falla, { solicitud: v.valor, claveIdempotencia: randomUUID() }, ahora);
      assert.equal(r.codigo, 201);
      assert.equal("tipoCliente" in r.cuerpo, false);
    });

    await t.test("reporte: por origen, reprogramadas una vez, canceladas y vencidas aparte, local y sin datos", async () => {
      const antes = await reporte();
      assert.deepEqual(fila(antes, "META_PAGO"), { total: 1, nuevas: 1, habituales: 0, sinTipo: 0, canceladas: 0, vencidas: 0 });
      assert.deepEqual(fila(antes, "SIN_DATOS"), { total: 1, nuevas: 0, habituales: 0, sinTipo: 1, canceladas: 0, vencidas: 0 });
      assert.equal(fila(antes, "SIN_IDENTIFICAR").vencidas, 1);
      assert.equal(antes.local, 1);
      assert.deepEqual(antes.campanas.map(c => [c.clave, c.nombre, c.total, c.anuncios.map(x => [x.clave, x.nombre, x.total])]), [["120", "Verano", 1, [["140", "Video", 1]]]]);
      // Dos reprogramaciones y después cancelada: sigue siendo una reserva de Meta, cancelada.
      await reprogramarReserva(db, R, O, deMeta, { fecha: FECHA, inicio: en("18:00") }, ahora);
      const dos = (await db.reserva.findFirstOrThrow({ where: { reemplazaId: deMeta } })).id;
      assert.deepEqual(fila(await reporte(), "META_PAGO"), fila(antes, "META_PAGO"), "reprogramar no es cancelar");
      await reprogramarReserva(db, R, O, dos, { fecha: FECHA, inicio: en("18:30") }, ahora);
      const tres = (await db.reserva.findFirstOrThrow({ where: { reemplazaId: dos } })).id;
      await cancelarReserva(db, R, O, tres, "No puede venir", ahora);
      const despues = await reporte();
      assert.deepEqual(fila(despues, "META_PAGO"), { total: 1, nuevas: 0, habituales: 0, sinTipo: 0, canceladas: 1, vencidas: 0 });
      assert.equal(despues.total.total, antes.total.total);
    });

    await t.test("usa el día de creación en la hora de la sede", async () => {
      // 01:30 UTC del 2 de marzo es todavía 1 de marzo en Buenos Aires.
      await db.reserva.update({ where: { id: deMeta }, data: { createdAt: new Date("2026-03-02T01:30:00Z") } });
      const del = async (dia: string) => (await reporteOrigen(db, M, O, { sedeId: centro, desde: dia, hasta: dia })).total.total;
      assert.deepEqual([await del("2026-03-01"), await del("2026-03-02")], [1, 0]);
      await db.reserva.update({ where: { id: deMeta }, data: { createdAt: new Date() } });
    });

    await t.test("número de Meta: se guarda por campaña y período, se corrige y se borra; recepción no entra", async () => {
      const cargar = (d: object, actor = M) => guardarReservasMeta(db, actor, O, { ...periodo, campana: "120", nombre: "Verano", reservas: "4", ...d });
      await cargar({}); await cargar({ reservas: "3" });
      await cargar({ campana: "", nombre: " Otoño ", reservas: "2" });
      assert.deepEqual((await reporte()).comparacion.map(c => [c.clave, c.nailnet, c.meta, c.diferencia]), [["120", 1, 3, -2], ["nombre:otoño", 0, 2, -2]]);
      assert.equal((await reporteOrigen(db, M, O, { ...periodo, hasta: hoy })).comparacion[0]!.meta, null, "otro período no lo muestra");
      await cargar({ campana: "nombre:otoño", nombre: "Otoño", reservas: "" });
      assert.equal((await reporte()).comparacion.length, 1);
      await assert.rejects(cargar({ reservas: "-1" }), DatosInvalidos);
      await assert.rejects(cargar({ campana: "abc" }), DatosInvalidos);
      await assert.rejects(cargar({ hasta: "2020-01-01" }), DatosInvalidos);
      await assert.rejects(cargar({}, R), AccesoDenegado);
      await assert.rejects(reporteOrigen(db, R, O, periodo), AccesoDenegado);
      assert.equal(await db.auditLog.count({ where: { organizacionId: O, entidad: "ReservasMeta" } }), 4);
    });

    await t.test("a los 90 días se borran fbclid y referrer; el origen queda", async () => {
      await limpiarIdentificadoresOrigen(db);
      assert.equal((await db.origenReserva.findUniqueOrThrow({ where: { reservaId: deMeta } })).fbclid, "IwAR_1");
      await limpiarIdentificadoresOrigen(db, new Date(Date.now() + 91 * DIA));
      const f = await db.origenReserva.findUniqueOrThrow({ where: { reservaId: deMeta } });
      assert.deepEqual([f.fbclid, f.referrer, f.origen, f.utmCampaign], [null, null, "META_PAGO", "Verano"]);
    });
  } finally { await db.$disconnect(); }
});

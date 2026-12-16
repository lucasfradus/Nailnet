import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente } from "../src/clientes.ts";
import { vincularUsuarioProfesional } from "../src/comisiones.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { DIAS_MIS_TURNOS, misProximosTurnos, nombreDePila } from "../src/mis-turnos.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { fotoReferencia } from "../src/referencias.ts";
import { cancelarReserva, terminarAtencion, tomarTurno } from "../src/reservas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const en = (fecha: string, hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(fecha, h! * 60 + m!, TZ); };
// Después de las fechas de los demás tests: la limpieza de fotos de referencia viejas (doc 40) corre en paralelo.
const LUNES = "2100-03-08", MARTES = "2100-03-09", MARTES_SIGUIENTE = "2100-03-16";
const ahora = en(LUNES, "12:00");

test("mis turnos del staff (doc 42)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, P = a.profesional.id, centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true, precio: "15000" });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 1: "09:00-20:00", 2: "09:00-20:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30 });
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Pérez" })).id;
    const bea = (await crearProfesional(db, M, O, centro, { nombre: "Bea" })).id;
    for (const p of [ana, bea]) {
      await guardarHabilidades(db, M, O, p, { skillIds: [], servicioIds: [semi] });
      await guardarHorarioProfesional(db, M, O, p, centro, semanaDesdeTextos({ 1: "09:00-18:00", 2: "09:00-18:00" }));
    }
    const maria = (await crearCliente(db, R, O, centro, { nombre: "María José", apellido: "Gómez", email: `maria-${O}@example.invalid`, telefono: "1155556666", tipoDocumento: "DNI", documento: "30111222" })).id;
    await db.cliente.update({ where: { id: maria }, data: { alergias: ["LATEX"], alergiasDetalle: "esmalte rojo" } });
    const turno = (fecha: string, hhmm: string, profesionalId: string, extra: { clienteId?: string; clienteProvisional?: string | null; notas?: string; conversacion?: "TRANQUILA" } = {}) =>
      tomarTurno(db, R, O, { sedeId: centro, fecha, canal: "RECEPCION", items: [{ servicioId: semi, profesionalId }], inicio: en(fecha, hhmm), clienteProvisional: "Lu", ...extra }, en(LUNES, "08:00"));

    // De Ana: hoy a las 10 (ya pasó), hoy a las 11:30 (en curso), mañana con María (con notas), uno cancelado,
    // uno ya terminado y uno a más de una semana. De Bea: uno mañana.
    await turno(LUNES, "10:00", ana);
    await turno(LUNES, "11:30", ana, { clienteProvisional: "Sofi Ramos" });
    const conMaria = await turno(MARTES, "10:00", ana, { clienteId: maria, clienteProvisional: null, notas: "Llamar al 1155556666", conversacion: "TRANQUILA" });
    await db.reservaItem.updateMany({ where: { reservaId: conMaria.reservaId }, data: { presion: "FUERTE" } });
    const cancelado = await turno(MARTES, "12:00", ana);
    await cancelarReserva(db, R, O, cancelado.reservaId, "La clienta avisó", ahora);
    const terminado = await turno(MARTES, "14:00", ana);
    await db.reserva.update({ where: { id: terminado.reservaId }, data: { iniciadaEn: en(MARTES, "14:00") } });
    await terminarAtencion(db, R, O, terminado.reservaId, en(MARTES, "14:30"));
    await turno(MARTES_SIGUIENTE, "13:00", ana);
    await turno(MARTES, "10:00", bea);

    await t.test("sin rol Staff no entra; con el rol pero sin ficha vinculada, no hay turnos", async () => {
      await assert.rejects(misProximosTurnos(db, R, O, ahora), AccesoDenegado);
      await assert.rejects(misProximosTurnos(db, M, O, ahora), AccesoDenegado, "ni el master: la agenda de la sede es otra pantalla");
      const sinFicha = await misProximosTurnos(db, P, O, ahora);
      assert.equal(sinFicha.profesional, null);
      assert.deepEqual(sinFicha.turnos, []);
    });

    await vincularUsuarioProfesional(db, M, O, ana, a.profesional.email);

    await t.test("solo los suyos, desde el que está en curso hasta una semana", async () => {
      const r = await misProximosTurnos(db, P, O, ahora);
      assert.equal(r.profesional?.nombre, "Ana");
      assert.equal(r.hasta.getTime() - ahora.getTime(), DIAS_MIS_TURNOS * 24 * 60 * 60 * 1000);
      assert.deepEqual(r.turnos.map(x => x.inicio.toISOString()), [en(LUNES, "11:30").toISOString(), en(MARTES, "10:00").toISOString()],
        "sin el que ya pasó, el cancelado, el terminado, el de la semana siguiente ni el de Bea");
      assert.equal(r.turnos[0]!.clienta, "Sofi", "nombre de pila también sin ficha");
      assert.equal(r.turnos[0]!.sede, a.centro.nombre);
    });

    await t.test("de la clienta, solo el nombre de pila y lo cargado al reservar: nada de contacto ni notas", async () => {
      const r = await misProximosTurnos(db, P, O, ahora);
      const t2 = r.turnos[1]!;
      assert.equal(t2.clienta, "María");
      assert.equal(t2.servicio, "Semi");
      assert.equal(t2.senaPendiente, false);
      assert.ok(t2.avisos.some(x => /Látex/.test(x) && /esmalte rojo/.test(x)), "alergias de la ficha");
      assert.ok(t2.avisos.some(x => /silencio/.test(x)), "preferencia de conversación");
      assert.ok(t2.avisos.some(x => /fuerte/i.test(x)), "presión");
      assert.deepEqual(Object.keys(t2).sort(), ["avisos", "clienta", "fin", "fotoReferenciaId", "id", "inicio", "sede", "senaPendiente", "servicio", "timezone"]);
      const todo = JSON.stringify(r);
      for (const dato of ["Gómez", "1155556666", "30111222", "example.invalid", "Llamar"]) assert.ok(!todo.includes(dato), `no expone ${dato}`);
    });

    await t.test("la foto de referencia: la ve el staff del servicio, no otra persona del staff", async () => {
      const datos = Buffer.from("foto");
      const imagen = await db.imagen.create({ data: { organizacionId: O, mime: "image/webp", ancho: 1, alto: 1, datos, sha256: createHash("sha256").update(datos).digest("hex") } });
      await db.reservaItem.updateMany({ where: { reservaId: conMaria.reservaId }, data: { fotoReferenciaId: imagen.id } });
      assert.equal((await misProximosTurnos(db, P, O, ahora)).turnos[1]!.fotoReferenciaId, imagen.id);
      assert.equal((await fotoReferencia(db, P, O, imagen.id)).mime, "image/webp");
      assert.equal((await fotoReferencia(db, R, O, imagen.id)).mime, "image/webp", "recepción la sigue viendo");
      await db.reservaItem.updateMany({ where: { reservaId: conMaria.reservaId }, data: { profesionalId: bea } });
      await assert.rejects(fotoReferencia(db, P, O, imagen.id), AccesoDenegado, "si el servicio pasa a Bea, Ana ya no la ve");
    });
  } finally {
    await db.$disconnect();
  }
});

test("nombre de pila", () => {
  assert.equal(nombreDePila("  María   José "), "María");
  assert.equal(nombreDePila(""), "Clienta");
  assert.equal(nombreDePila(null), "Clienta");
});

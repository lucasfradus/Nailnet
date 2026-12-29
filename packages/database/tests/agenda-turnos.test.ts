import "dotenv/config";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { agendaDia, destinosDeTurno } from "../src/agenda-dia.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { publicarConsentimiento } from "../src/clientes.ts";
import { corregirProfesionalVenta } from "../src/correcciones-profesional.ts";
import { consultarDisponibilidad } from "../src/disponibilidad.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { crearReservaPublica, disponibilidadPublica } from "../src/publico.ts";
import { agendaSede, atenderAhora, marcarVieneConOtra, reprogramarReserva, sumarAReserva, terminarAtencion, tomarTurno } from "../src/reservas.ts";
import { agregarEspera, sentarEspera, tableroSede } from "../src/tablero.ts";
import { anularVenta, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

// Doc 63: turnos pegados, más de tres servicios, lo agregado al cobrar en la agenda y «Viene con otra persona».

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-11-03"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const hora = (iso: string | Date) => new Date(iso).toLocaleTimeString("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const temprano = new Date("2099-10-20T12:00:00Z");

test("agenda y turnos (doc 64)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db), otra = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, S = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Salón"))!;
    const servicio = async (nombre: string, duracionMinutos: number) => {
      const id = (await guardarServicio(db, M, O, { categoriaId: cat.id, nombre, duracionMinutos, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, activo: true, consentimientos: [], recursos: [], skillIds: [], sena: { tipo: "FIJA", valor: "1000" } }))!.id;
      await guardarServicioSede(db, M, O, S, id, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
      return id;
    };
    const semi = await servicio("Semi", 45), corto = await servicio("Esmaltado", 30), kapping = await servicio("Kapping", 60);
    const extras = await Promise.all(["Cejas", "Labio", "Parafina", "Masaje de manos"].map(n => servicio(n, 15)));
    const todos = [semi, corto, kapping, ...extras];
    await guardarHorarioSede(db, M, O, S, semanaDesdeTextos({ 2: "09:00-20:00" }));
    const pro = async (nombre: string) => {
      const id = (await crearProfesional(db, M, O, S, { nombre })).id;
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds: todos });
      await guardarHorarioProfesional(db, M, O, id, S, semanaDesdeTextos({ 2: "09:00-20:00" }));
      return id;
    };
    const ana = await pro("Ana"), bea = await pro("Bea"), caro = await pro("Caro");
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    await publicarConsentimiento(db, M, O, { tipo: "TERMINOS", clave: "terminos", titulo: "Términos", texto: "Acepto los términos y condiciones del servicio de turnos." });
    const lucia = (await crearCliente(db, R, O, S, { nombre: "Lucía", telefono: "1144445555" }))!.id;
    const reservar = (items: { servicioId: string; profesionalId: string | null; conAnterior?: boolean }[], hhmm: string, extra: { vieneConOtra?: boolean } = {}) =>
      tomarTurno(db, R, O, { sedeId: S, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items, inicio: en(hhmm), ...extra }, temprano);

    await t.test("un turno que termina 12:15 deja empezar 12:15, en recepción y en el portal", async () => {
      await reservar([{ servicioId: semi, profesionalId: ana }], "11:30");
      const deAna = [{ servicioId: corto, profesionalId: ana }];
      const recepcion = (await consultarDisponibilidad(db, R, O, { sedeId: S, fecha: FECHA, canal: "RECEPCION", items: deAna }, temprano)).map(x => hora(x.inicio));
      const portal = (await disponibilidadPublica(db, S, FECHA, deAna, temprano)).map(x => hora(x.inicio));
      for (const horas of [recepcion, portal]) {
        assert.ok(horas.includes("12:15") && horas.includes("12:30"), horas.join(" "));
        assert.deepEqual(horas, [...horas].sort(), "en orden");
        assert.deepEqual(horas.filter(h => !/:(00|30)$/.test(h)), ["12:15"], "fuera de la grilla, solo el pegado");
      }
      // «Cualquiera»: el horario pegado es de Ana, aunque Bea no tenga nada en el día.
      const cualquiera = (await disponibilidadPublica(db, S, FECHA, [{ servicioId: corto }], temprano)).find(x => hora(x.inicio) === "12:15")!;
      assert.equal(cualquiera.items[0]!.profesionalId, ana);

      const online = await crearReservaPublica(db, { solicitud: { sedeId: S, fecha: FECHA, inicio: en("12:15").toISOString(), items: [{ servicioId: corto }], cliente: { nombre: "Mora", email: `mora-${O}@example.invalid`, telefono: "1155551234" }, aceptaTerminos: true }, claveIdempotencia: `k${randomUUID().replace(/-/g, "")}`, ip: null }, temprano);
      assert.ok(online);
      const item = await db.reservaItem.findFirstOrThrow({ where: { reserva: { organizacionId: O, canal: "ONLINE" } } });
      assert.deepEqual([item.profesionalId, hora(item.inicio), hora(item.fin)], [ana, "12:15", "12:45"]);
      // Y pegado a ese, uno de recepción a las 12:45.
      await reservar([{ servicioId: corto, profesionalId: ana }], "12:45");
      await assert.rejects(reservar([{ servicioId: corto, profesionalId: ana }], "13:00"), /ya no está/i);
    });

    await t.test("mover un turno también ofrece los horarios pegados", async () => {
      const r = await reservar([{ servicioId: corto, profesionalId: bea }], "18:00");
      const d = await destinosDeTurno(db, R, O, r.reservaId, FECHA, temprano);
      const horas = (id: string) => d.destinos.find(x => x.profesionalIds[0] === id)!.inicios.map(i => hora(i.inicio));
      assert.ok(horas(ana).includes("13:15"), "Ana termina 13:15");
      assert.ok(!horas(bea).includes("13:15"));
    });

    await t.test("seis servicios desde recepción; el portal sigue en cinco", async () => {
      const seis = [semi, corto, ...extras].map(servicioId => ({ servicioId, profesionalId: caro }));
      assert.equal(seis.length, 6);
      const r = await reservar(seis, "09:00");
      assert.equal(await db.reservaItem.count({ where: { reservaId: r.reservaId } }), 6);
      await assert.rejects(disponibilidadPublica(db, S, FECHA, seis, temprano), (e: unknown) => e instanceof DatosInvalidos && e.message === "Elegí entre 1 y 5 servicios");
      const trece = Array.from({ length: 13 }, () => ({ servicioId: extras[0]!, profesionalId: caro }));
      await assert.rejects(reservar(trece, "14:00"), /entre 1 y 12 servicios/);
      const doce = await reservar(trece.slice(1), "14:00");
      await assert.rejects(sumarAReserva(db, R, O, { reservaId: doce.reservaId, servicioId: semi, profesionalId: bea }, temprano), /ya tiene 12 servicios/);
    });

    await t.test("«Atender ahora» y lista de espera con más de tres servicios", async () => {
      const ahora = en("16:00"); // Bea está libre; Caro termina 17:00.
      const r = await atenderAhora(db, R, O, { sedeId: S, clienteId: lucia, vieneConOtra: true, items: extras.map(servicioId => ({ servicioId, profesionalId: bea })) }, ahora);
      assert.equal(r.items.length, 4);
      const fila = (await tableroSede(db, R, O, S, ahora)).profesionales.find(p => p.id === bea)!;
      assert.deepEqual([fila.atencion?.vieneConOtra, fila.atencion?.items.length], [true, 4]);
      await terminarAtencion(db, R, O, r.reservaId, en("16:30"));

      const e = await agregarEspera(db, R, O, { sedeId: S, nombre: "Paula", servicioIds: [semi, corto, ...extras.slice(0, 3)] }, en("17:05"));
      assert.equal((await db.esperaRecepcion.findUniqueOrThrow({ where: { id: e.id } })).servicioIds.length, 5);
      const s = await sentarEspera(db, R, O, { esperaId: e.id, items: [{ servicioId: semi, profesionalId: ana }, { servicioId: corto, profesionalId: bea }] }, en("17:05"));
      assert.deepEqual((await db.esperaRecepcion.findUniqueOrThrow({ where: { id: e.id } })).servicioIds, extras.slice(0, 3), "el resto sigue esperando");
      // Sin ficha: el día trae el nombre que dejó.
      const dia = await agendaDia(db, R, O, { sedeId: S, fecha: FECHA }, en("17:10"));
      assert.deepEqual([...new Set(dia.turnos.filter(x => x.reservaId === s.reservaId).map(x => x.clienteProvisional))], ["Paula"]);
    });

    await t.test("«Viene con otra persona»: se marca, se conserva al reprogramar, se quita y queda auditada", async () => {
      const r = await reservar([{ servicioId: corto, profesionalId: ana }], "09:00", { vieneConOtra: true });
      const nueva = await reprogramarReserva(db, R, O, r.reservaId, { fecha: FECHA, inicio: en("09:30"), profesionales: [ana] }, temprano);
      const marca = async () => (await agendaSede(db, R, O, { sedeId: S, desde: FECHA, dias: 1 }, temprano)).items.find(i => i.reservaId === nueva.reservaId)!.vieneConOtra;
      assert.equal(await marca(), true);
      await marcarVieneConOtra(db, R, O, nueva.reservaId, false);
      assert.equal(await marca(), false);
      assert.equal(await db.auditLog.count({ where: { entidadId: nueva.reservaId, accion: "reserva.viene_con_otra" } }), 1);
      await assert.rejects(marcarVieneConOtra(db, R, O, r.reservaId, true), /cancelado o vencido/);
      await assert.rejects(marcarVieneConOtra(db, otra.recepcion.id, otra.org.id, nueva.reservaId, true), AccesoDenegado);
      await assert.rejects(marcarVieneConOtra(db, otra.recepcion.id, O, nueva.reservaId, true), AccesoDenegado);
    });

    await t.test("lo agregado al cobrar se ve en el día, con quien lo hizo, sin horario ni lugar ocupado", async () => {
      const r = await reservar([{ servicioId: corto, profesionalId: ana }], "10:00");
      const antes = await consultarDisponibilidad(db, R, O, { sedeId: S, fecha: FECHA, canal: "RECEPCION", items: [{ servicioId: kapping, profesionalId: bea }] }, temprano);
      await terminarAtencion(db, R, O, r.reservaId, en("10:30"));
      const item = await db.reservaItem.findFirstOrThrow({ where: { reservaId: r.reservaId } });
      const venta = await registrarVenta(db, R, O, { sedeId: S, reservaId: r.reservaId, productos: [], cobros: [], claveIdempotencia: randomUUID(), servicios: [
        { servicioId: corto, profesionalId: ana, reservaItemId: item.id, precio: null }, { servicioId: kapping, profesionalId: bea, reservaItemId: null, precio: null },
      ] });
      const dia = await agendaDia(db, R, O, { sedeId: S, fecha: FECHA }, en("10:40"));
      const esperado = { reservaId: r.reservaId, servicio: "Kapping", cantidad: 1, profesionalId: bea, profesional: "Bea" };
      const sinId = (xs: { id: string }[]) => xs.map(x => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id")));
      assert.deepEqual(sinId(dia.agregados), [esperado]);
      assert.equal(dia.turnos.filter(x => x.reservaId === r.reservaId).length, 1, "no se inventa un bloque");
      const despues = await consultarDisponibilidad(db, R, O, { sedeId: S, fecha: FECHA, canal: "RECEPCION", items: [{ servicioId: kapping, profesionalId: bea }] }, temprano);
      assert.deepEqual(despues, antes, "no ocupa a Bea");

      // La lista de la agenda, y al filtrar por Bea, que no figuraba en el turno.
      const lista = await agendaSede(db, R, O, { sedeId: S, desde: FECHA, dias: 1, profesionalId: bea }, temprano);
      assert.ok(lista.items.some(i => i.reservaId === r.reservaId));
      assert.deepEqual(sinId(lista.agregados), [esperado]);
      assert.ok(!(await agendaSede(db, R, O, { sedeId: S, desde: FECHA, dias: 1, profesionalId: caro }, temprano)).items.some(i => i.reservaId === r.reservaId));

      // Si la administración corrige quién lo hizo (doc 57), manda la corrección.
      await corregirProfesionalVenta(db, M, O, { ventaItemId: dia.agregados[0]!.id, profesionalId: caro, figuraId: bea, motivo: "Lo hizo Caro" });
      assert.deepEqual((await agendaDia(db, R, O, { sedeId: S, fecha: FECHA }, en("10:40"))).agregados.map(x => x.profesional), ["Caro"]);
      // Una venta anulada no muestra nada.
      await anularVenta(db, M, O, venta.id, { motivo: "Error de carga", reponerStock: false });
      assert.deepEqual((await agendaDia(db, R, O, { sedeId: S, fecha: FECHA }, en("10:40"))).agregados, []);
    });
  } finally { await db.$disconnect(); }
});

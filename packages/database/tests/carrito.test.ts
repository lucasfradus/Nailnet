import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { aUtc } from "@nailnet/domain/agenda";
import { MAXIMO_SERVICIOS_RESERVA as MAXIMO_MOTOR } from "@nailnet/domain/disponibilidad";
import { MAXIMO_SERVICIOS_RESERVA, validarReservaPublica, type ReservaPublicaRespuesta } from "@nailnet/contracts/publico";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede, guardarSimultaneos } from "../src/catalogo.ts";
import { publicarConsentimiento } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { crearReservaPublica, disponibilidadPublica, LimiteExcedido } from "../src/publico.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const hora = (iso: string | Date) => new Date(iso).toLocaleTimeString("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ahora = new Date("2099-10-01T12:00:00Z");
const clave = () => `k${crypto.randomUUID().replace(/-/g, "")}`;
type Item = { servicioId: string; profesionalId?: string | null; conAnterior?: boolean };

test("carrito de reservas: hasta 5 servicios en una reserva (doc 44)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, S = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Salón"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, activo: true, consentimientos: [], recursos: [], skillIds: [] };
    const servicio = async (nombre: string, duracionMinutos: number, sena: string) => {
      const id = (await guardarServicio(db, M, O, { ...base, nombre, duracionMinutos, sena: { tipo: "FIJA", valor: sena } }))!.id;
      await guardarServicioSede(db, M, O, S, id, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
      return id;
    };
    const manos = await servicio("Manos", 60, "2000"), pies = await servicio("Pies", 45, "1500"), cejas = await servicio("Cejas", 30, "1000");
    const pestanas = await servicio("Pestañas", 30, "1000"), masaje = await servicio("Masaje", 30, "500"), extra = await servicio("Extra", 30, "500");
    await guardarSimultaneos(db, M, O, manos, [pies]);
    await guardarHorarioSede(db, M, O, S, semanaDesdeTextos({ 2: "09:00-20:00" }));
    const pros: string[] = [];
    for (const nombre of ["Ana", "Bea", "Caro"]) {
      const id = (await crearProfesional(db, M, O, S, { nombre })).id;
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds: [manos, pies, cejas, pestanas, masaje, extra] });
      await guardarHorarioProfesional(db, M, O, id, S, semanaDesdeTextos({ 2: "09:00-18:00" }));
      pros.push(id);
    }
    const [ana, bea] = pros as [string, string, string];
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    await publicarConsentimiento(db, M, O, { tipo: "TERMINOS", clave: "terminos", titulo: "Términos", texto: "Acepto los términos y condiciones del servicio de turnos." });

    let n = 0;
    const email = () => `carrito-${++n}-${O}@example.invalid`;
    const solicitud = (inicio: string, items: Item[], correo: string) =>
      ({ sedeId: S, fecha: FECHA, inicio: en(inicio).toISOString(), items, cliente: { nombre: "Lucía", email: correo, telefono: "1155551234" }, aceptaTerminos: true as const });
    const reservar = (inicio: string, items: Item[], correo: string) =>
      crearReservaPublica(db, { solicitud: solicitud(inicio, items, correo), claveIdempotencia: clave(), ip: null }, ahora);
    const itemsDe = (reservaId: string) => db.reservaItem.findMany({ where: { reservaId }, orderBy: { posicion: "asc" }, select: { servicioId: true, profesionalId: true, inicio: true, eligioCualquiera: true } });

    await t.test("tope de 5 servicios en el contrato y en el servidor", async () => {
      assert.equal(MAXIMO_SERVICIOS_RESERVA, MAXIMO_MOTOR, "contrato y motor dicen lo mismo");
      const items = (k: number) => Array.from({ length: k }, () => ({ servicioId: manos }));
      assert.equal(validarReservaPublica(solicitud("10:00", items(5), email())).ok, true);
      assert.deepEqual(validarReservaPublica(solicitud("10:00", items(6), email())), { ok: false, mensaje: "Elegí entre 1 y 5 servicios" });
      await assert.rejects(disponibilidadPublica(db, S, FECHA, items(6), ahora), (e: unknown) => e instanceof DatosInvalidos && e.message === "Elegí entre 1 y 5 servicios");
    });

    await t.test("armado: en fila con profesionales distintas y el par a la vez; ítems en el orden pedido", async () => {
      const turnos = await disponibilidadPublica(db, S, FECHA, [{ servicioId: manos }, { servicioId: cejas }, { servicioId: pies }], ahora);
      const t10 = turnos.find(x => hora(x.inicio) === "10:00")!;
      // Manos y pies (par) arrancan juntos a las 10 con dos profesionales; cejas, cuando termina manos.
      assert.deepEqual(t10.items.map(i => [i.servicioId, hora(i.inicio), hora(i.fin)]), [[manos, "10:00", "11:00"], [cejas, "11:00", "11:30"], [pies, "10:00", "10:45"]]);
      assert.notEqual(t10.items[0]!.profesionalId, t10.items[2]!.profesionalId);
      assert.equal(hora(t10.fin), "11:30");
      // Sin par: todo en fila.
      const fila = (await disponibilidadPublica(db, S, FECHA, [{ servicioId: cejas }, { servicioId: masaje }], ahora)).find(x => hora(x.inicio) === "10:00")!;
      assert.deepEqual(fila.items.map(i => hora(i.inicio)), ["10:00", "10:30"]);
    });

    await t.test("si el par no entra a la vez con las elegidas, va en fila", async () => {
      // Las dos con Ana: no puede hacer manos y pies a la vez; el motor los pone uno detrás del otro.
      const t10 = (await disponibilidadPublica(db, S, FECHA, [{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: ana }], ahora)).find(x => hora(x.inicio) === "10:00")!;
      assert.deepEqual(t10.items.map(i => [i.profesionalId, hora(i.inicio)]), [[ana, "10:00"], [ana, "11:00"]]);
    });

    await t.test("una reserva con 5 servicios: una sola seña por el total, «cualquiera» guardado por ítem", async () => {
      const r = await reservar("09:00", [{ servicioId: manos }, { servicioId: cejas }, { servicioId: pies, profesionalId: bea }, { servicioId: pestanas }, { servicioId: masaje }], email());
      assert.equal(r.codigo, 201, JSON.stringify(r.cuerpo));
      const cuerpo = r.cuerpo as ReservaPublicaRespuesta;
      assert.deepEqual([cuerpo.estado, cuerpo.sena], ["PENDIENTE_PAGO", "6000.00"], "2000 + 1000 + 1500 + 1000 + 500");
      const items = await itemsDe(cuerpo.reservaId);
      assert.deepEqual(items.map(i => i.servicioId), [manos, cejas, pies, pestanas, masaje], "posiciones en el orden del carrito");
      assert.deepEqual(items.map(i => hora(i.inicio)), ["09:00", "10:00", "09:00", "10:30", "11:00"]);
      assert.equal(items[2]!.profesionalId, bea);
      assert.deepEqual(items.map(i => i.eligioCualquiera), [true, true, false, true, true]);
    });

    await t.test("límite de 2 pendientes por email: una reserva de varios servicios cuenta como una", async () => {
      const correo = email();
      assert.equal((await reservar("13:00", [{ servicioId: cejas }, { servicioId: masaje }, { servicioId: extra }], correo)).codigo, 201);
      assert.equal((await reservar("15:00", [{ servicioId: pestanas }], correo)).codigo, 201);
      await assert.rejects(reservar("17:00", [{ servicioId: extra }], correo), LimiteExcedido);
    });

    await t.test("superposición con otra reserva de la misma clienta: rechaza si no es par", async () => {
      const correo = email();
      assert.equal((await reservar("12:00", [{ servicioId: manos }], correo)).codigo, 201);
      const r = await reservar("12:30", [{ servicioId: cejas }], correo);
      assert.equal(r.codigo, 422);
      assert.deepEqual(r.cuerpo, { error: { codigo: "INVALIDO", mensaje: "Ya tenés un turno de Manos el 13/10 a las 12:00 en Centro, y se superpone con Cejas. Esos servicios no se pueden hacer a la vez: elegí otro horario." } });
      assert.equal(await db.reserva.count({ where: { organizacionId: O, cliente: { email: correo } } }), 1, "no quedó la segunda reserva");
      // Pegado (empieza cuando termina manos), sí.
      assert.equal((await reservar("13:00", [{ servicioId: cejas }], correo)).codigo, 201);
    });

    await t.test("superposición con su par simultáneo: se permite", async () => {
      const correo = email();
      assert.equal((await reservar("14:00", [{ servicioId: manos }], correo)).codigo, 201);
      assert.equal((await reservar("14:00", [{ servicioId: pies }], correo)).codigo, 201);
    });

    await t.test("otra clienta en el mismo horario no choca, y una reserva cancelada no cuenta", async () => {
      const correo = email();
      const r = await reservar("16:00", [{ servicioId: cejas }], correo);
      assert.equal((await reservar("16:00", [{ servicioId: masaje }], email())).codigo, 201, "otra clienta");
      await db.reserva.update({ where: { id: (r.cuerpo as ReservaPublicaRespuesta).reservaId }, data: { estado: "CANCELADA" } });
      assert.equal((await reservar("16:00", [{ servicioId: extra }], correo)).codigo, 201);
    });

    await t.test("compatibilidad: un solo servicio y el par explícito del portal actual", async () => {
      const uno = (await disponibilidadPublica(db, S, FECHA, [{ servicioId: cejas }], ahora)).find(x => hora(x.inicio) === "09:30")!;
      assert.deepEqual(uno.items.map(i => [i.servicioId, hora(i.inicio), hora(i.fin)]), [[cejas, "09:30", "10:00"]]);
      // `aLaVez` explícito (portal actual): se respeta tal cual; con una sola profesional no hay turno (no pasa a fila).
      assert.deepEqual(await disponibilidadPublica(db, S, FECHA, [{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: ana, conAnterior: true }], ahora), []);
      const par = (await disponibilidadPublica(db, S, FECHA, [{ servicioId: manos }, { servicioId: pies, conAnterior: true }], ahora)).find(x => hora(x.inicio) === "17:00")!;
      assert.deepEqual(par.items.map(i => hora(i.inicio)), ["17:00", "17:00"]);
      const r = await reservar("17:00", [{ servicioId: cejas }], email());
      assert.equal(r.codigo, 201);
      assert.equal((r.cuerpo as ReservaPublicaRespuesta).sena, "1000.00");
    });
  } finally { await db.$disconnect(); }
});

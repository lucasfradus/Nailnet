import "dotenv/config";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, crearTipoRecurso, guardarServicio, guardarServicioSede, guardarSimultaneos, listarCatalogo } from "../src/catalogo.ts";
import { disponibilidadPublica, serviciosPublicos } from "../src/publico.ts";
import { crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { crearProfesional, crearRecurso, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { PROFESIONAL_OCUPADA, atenderAhora, marcarLlegada, reprogramarReserva, terminarAtencion, tomarTurno } from "../src/reservas.ts";
import { EsperaRepetida, agregarEspera, esperaDuplicada, esperaSeFue, pareceLaMisma, registrarEntrada, registrarSalida, tableroSede } from "../src/tablero.ts";
import { registrarVenta } from "../src/ventas.ts";
import { disponiblesAhora } from "../src/disponibilidad.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13";
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ocupada = (e: unknown) => e instanceof DatosInvalidos && e.message === PROFESIONAL_OCUPADA;

test("tablero de recepción (doc 29)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  const db2 = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id;
    const centro = a.centro.id;

    // Manos (60 min) sin recurso; Pies (45 min) en el único sillón de pedicuría de la sede.
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const sillon = (await crearTipoRecurso(db, M, O, "Sillón de pedicuría"))!;
    const base = { categoriaId: cat.id, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA" as const, valor: null }, activo: true, consentimientos: [], skillIds: [] };
    const manos = (await guardarServicio(db, M, O, { ...base, nombre: "Manos", duracionMinutos: 60, recursos: [] }))!.id;
    const pies = (await guardarServicio(db, M, O, { ...base, nombre: "Pies", duracionMinutos: 45, recursos: [{ tipoRecursoId: sillon.id, cantidad: 1 }] }))!.id;
    for (const s of [manos, pies]) await guardarServicioSede(db, M, O, centro, s, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
    await crearRecurso(db, M, O, centro, { tipoRecursoId: sillon.id, nombre: "Sillón 1" });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    const bea = (await crearProfesional(db, M, O, centro, { nombre: "Bea" })).id;
    const caro = (await crearProfesional(db, M, O, centro, { nombre: "Caro" })).id;
    const dora = (await crearProfesional(db, M, O, a.norte.id, { nombre: "Dora" })).id;
    for (const p of [ana, bea]) await guardarHabilidades(db, M, O, p, { skillIds: [], servicioIds: [manos, pies] });
    await guardarHabilidades(db, M, O, caro, { skillIds: [], servicioIds: [manos] });
    for (const p of [ana, bea, caro]) await guardarHorarioProfesional(db, M, O, p, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 30, anticipacionMinimaMinutos: 60 });
    const lucia = (await crearCliente(db, R, O, centro, { nombre: "Lucía", telefono: "1144445555" }))!.id;
    const fila = async (id: string, ahora: Date) => (await tableroSede(db, R, O, centro, ahora)).profesionales.find(p => p.id === id)!;

    await t.test("presencia: recepción marca la entrada; una sola abierta por profesional", async () => {
      await registrarEntrada(db, R, O, { sedeId: centro, profesionalId: ana }, en("09:00"));
      await assert.rejects(registrarEntrada(db, R, O, { sedeId: centro, profesionalId: ana }, en("09:01")), /Ya está marcada como presente/);
      await assert.rejects(registrarEntrada(db, R, O, { sedeId: centro, profesionalId: dora }, en("09:01")), /no trabaja en esta sede/);
      await assert.rejects(registrarEntrada(db, a.profesional.id, O, { sedeId: centro, profesionalId: bea }, en("09:01")), AccesoDenegado);
      await assert.rejects(registrarEntrada(db, R, O, { sedeId: a.sur.id, profesionalId: bea }, en("09:01")), AccesoDenegado);
      // Dos recepcionistas marcan a Bea a la vez: entra una sola presencia.
      const r = await Promise.allSettled([db, db2].map(c => registrarEntrada(c, R, O, { sedeId: centro, profesionalId: bea }, en("09:02"))));
      assert.deepEqual(r.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      assert.equal(await db.presenciaProfesional.count({ where: { profesionalId: bea, salida: null } }), 1);

      const tablero = await tableroSede(db, R, O, centro, en("09:05"));
      assert.deepEqual(tablero.profesionales.map(p => [p.nombre, !!p.presencia, p.atencion, p.proximo]), [["Ana", true, null, null], ["Bea", true, null, null], ["Caro", false, null, null]]);
      assert.deepEqual((await fila(caro, en("09:05"))).servicioIds, [manos], "Caro no hace pies");
      assert.deepEqual(tablero.servicios.map(s => [s.nombre, s.duracionMinutos]), [["Manos", 60], ["Pies", 45]]);
      await assert.rejects(tableroSede(db, R, O, a.sur.id, en("09:05")), AccesoDenegado);
    });

    let primera = "";
    await t.test("despacho sin turno: la profesional queda atendiendo hasta «Terminó», que libera la agenda", async () => {
      primera = (await atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: manos, profesionalId: ana }] }, en("10:00"))).reservaId;
      assert.equal((await db.reserva.findUniqueOrThrow({ where: { id: primera } })).iniciadaEn?.toISOString(), en("10:00").toISOString());
      const enAtencion = await fila(ana, en("11:15"));
      assert.deepEqual([enAtencion.atencion?.reservaId, enAtencion.atencion?.servicios, enAtencion.atencion?.finEstimado.toISOString()], [primera, ["Manos"], en("11:00").toISOString()],
        "pasada del estimado sigue atendiendo (demorada) hasta que recepción marque «Terminó»");
      await assert.rejects(registrarSalida(db, R, O, enAtencion.presencia!.id, en("10:30")), /clienta en atención/);
      // «Atender ahora» solo ofrece a quien puede empezar ya: Ana sigue ocupada aunque se pasó del estimado.
      const ahora = (await disponiblesAhora(db, R, O, centro, en("11:15"))).profesionales;
      assert.deepEqual(ahora.map(p => [p.nombre, p.presente, p.estado, p.hasta?.toISOString(), p.entranAhora.length]), [
        ["Ana", true, "ocupada", en("11:15").toISOString(), 0], ["Bea", true, "libre", en("22:00").toISOString(), 2], ["Caro", false, "libre", en("22:00").toISOString(), 1],
      ]);
      await assert.rejects(disponiblesAhora(db, a.profesional.id, O, centro, en("11:15")), AccesoDenegado);
      await assert.rejects(atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: manos, profesionalId: ana }] }, en("10:41")), ocupada);

      await assert.rejects(terminarAtencion(db, a.profesional.id, O, primera, en("10:40")), AccesoDenegado);
      await terminarAtencion(db, R, O, primera, en("10:40"));
      const r = await db.reserva.findUniqueOrThrow({ where: { id: primera }, include: { items: true, eventos: { orderBy: { orden: "asc" } } } });
      assert.deepEqual([r.estado, r.terminadaEn?.toISOString(), r.items[0]!.fin.toISOString(), r.items[0]!.ocupaHasta.toISOString()], ["ATENDIDA", en("10:40").toISOString(), en("10:40").toISOString(), en("10:40").toISOString()]);
      assert.equal(r.eventos.at(-1)!.tipo, "ATENDIDA");
      await assert.rejects(terminarAtencion(db, R, O, primera, en("10:41")), /atendido/);
      // Ana queda libre en el acto: se la puede despachar otra vez a las 10:41 (antes estaba tomada hasta las 11).
      assert.equal((await fila(ana, en("10:41"))).atencion, null);
      const otra = await atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: manos, profesionalId: ana }] }, en("10:41"));
      await terminarAtencion(db, R, O, otra.reservaId, en("11:50"));
      assert.equal((await db.reservaItem.findFirstOrThrow({ where: { reservaId: otra.reservaId } })).fin.toISOString(), en("11:41").toISOString(), "un servicio ya terminado en la agenda no cambia");
    });

    await t.test("encadenados: lo que no empezó se quita del turno y libera profesional y sillón", async () => {
      const r = await atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: pies, profesionalId: bea }, { servicioId: manos, profesionalId: bea }] }, en("12:00"));
      await assert.rejects(atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: pies, profesionalId: ana }] }, en("12:31")), ocupada, "el sillón está tomado");
      await terminarAtencion(db, R, O, r.reservaId, en("12:30"));
      const items = await db.reservaItem.findMany({ where: { reservaId: r.reservaId }, include: { recursos: true } });
      assert.deepEqual(items.map(i => [i.servicioId, i.fin.toISOString(), i.recursos[0]?.ocupaHasta.toISOString()]), [[pies, en("12:30").toISOString(), en("12:30").toISOString()]]);
      const ev = await db.reservaEvento.findFirstOrThrow({ where: { reservaId: r.reservaId, tipo: "ATENDIDA" } });
      assert.deepEqual((ev.detalle as { quitados: { servicioId: string }[] }).quitados.map(q => q.servicioId), [manos]);
      await atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: pies, profesionalId: ana }] }, en("12:31"));
    });

    await t.test("clienta con turno: por llegar, «Llegó» y «Terminó» después de su horario", async () => {
      const turno = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items: [{ servicioId: manos, profesionalId: caro }], inicio: en("15:00") }, en("08:00"));
      const antes = await tableroSede(db, R, O, centro, en("14:30"));
      assert.deepEqual(antes.porLlegar.map(p => p.reservaId), [turno.reservaId]);
      assert.equal(antes.profesionales.find(p => p.id === caro)!.proximo?.inicio.toISOString(), en("15:00").toISOString(), "Caro está libre hasta las 15");
      const caroAhora = async (hhmm: string) => (await disponiblesAhora(db, R, O, centro, en(hhmm))).profesionales.find(p => p.id === caro)!;
      assert.deepEqual((await caroAhora("13:30")).entranAhora, [manos]);
      const justo = await caroAhora("14:30");
      assert.deepEqual([justo.estado, justo.hasta?.toISOString(), justo.entranAhora], ["libre", en("15:00").toISOString(), []], "la mano de 60 min ya no entra antes del turno");
      const tarde = await caroAhora("22:30");
      assert.deepEqual([tarde.estado, tarde.hasta, tarde.entranAhora], ["fuera", null, []], "fuera de su horario");
      await assert.rejects(marcarLlegada(db, R, O, turno.reservaId, en("13:50")), /más de una hora/);
      await marcarLlegada(db, R, O, turno.reservaId, en("14:30"));
      await assert.rejects(marcarLlegada(db, R, O, turno.reservaId, en("14:31")), /ya está en atención/);
      const despues = await tableroSede(db, R, O, centro, en("14:31"));
      assert.deepEqual([despues.porLlegar.length, despues.profesionales.find(p => p.id === caro)!.atencion?.desde.toISOString()], [0, en("14:30").toISOString()]);
      await assert.rejects(terminarAtencion(db, R, O, turno.reservaId, en("14:50")), /todavía no empezó en la agenda/);
      await terminarAtencion(db, R, O, turno.reservaId, en("15:40"));
      const r = await db.reserva.findUniqueOrThrow({ where: { id: turno.reservaId } });
      assert.deepEqual([r.iniciadaEn?.toISOString(), r.terminadaEn?.toISOString()], [en("14:30").toISOString(), en("15:40").toISOString()]);
    });

    await t.test("por cobrar: atenciones terminadas sin venta; la venta las saca de la lista", async () => {
      const antes = (await tableroSede(db, R, O, centro, en("16:00"))).porCobrar;
      assert.equal(antes.length, 4);
      assert.equal(antes[0]!.reservaId, primera, "la más vieja primero");
      assert.deepEqual(antes[0]!.servicios, ["Manos · Ana"]);
      const item = await db.reservaItem.findFirstOrThrow({ where: { reservaId: primera } });
      await registrarVenta(db, R, O, { sedeId: centro, reservaId: primera, productos: [], claveIdempotencia: randomUUID(),
        servicios: [{ servicioId: manos, profesionalId: ana, reservaItemId: item.id }], cobros: [{ medio: "TARJETA_CREDITO", monto: "20000" }] });
      assert.deepEqual((await tableroSede(db, R, O, centro, en("16:00"))).porCobrar.map(p => p.reservaId), antes.slice(1).map(p => p.reservaId));
    });

    await t.test("salida: cierra la presencia; después se puede volver a marcar la entrada", async () => {
      assert.equal((await fila(caro, en("16:00"))).presencia, null, "Caro nunca marcó la entrada");
      const ana16 = await fila(ana, en("16:00"));
      await assert.rejects(registrarSalida(db, R, O, ana16.presencia!.id, en("16:00")), /clienta en atención/, "sigue con la clienta de pies de las 12:31");
      await terminarAtencion(db, R, O, ana16.atencion!.reservaId, en("16:00"));
      await registrarSalida(db, R, O, ana16.presencia!.id, en("16:05"));
      await assert.rejects(registrarSalida(db, R, O, ana16.presencia!.id, en("16:06")), /ya está marcada/);
      assert.equal((await fila(ana, en("16:06"))).presencia, null);
      await registrarEntrada(db, R, O, { sedeId: centro, profesionalId: ana }, en("17:00"));
      assert.equal(await db.presenciaProfesional.count({ where: { profesionalId: ana } }), 2, "turno mañana y turno tarde");
    });

    await t.test("lista de espera (etapa 3): se anota, se va o se atiende; el despacho la cierra en la misma transacción", async () => {
      await assert.rejects(agregarEspera(db, R, O, { sedeId: centro, nombre: " ", servicioIds: [manos] }, en("17:05")), /nombre/);
      await assert.rejects(agregarEspera(db, R, O, { sedeId: centro, nombre: "Sofía", servicioIds: [] }, en("17:05")), /entre 1 y 3/);
      await assert.rejects(agregarEspera(db, R, O, { sedeId: centro, nombre: "Sofía", servicioIds: [manos], profesionalId: dora }, en("17:05")), /no trabaja en esta sede/);
      await assert.rejects(agregarEspera(db, a.profesional.id, O, { sedeId: centro, nombre: "Sofía", servicioIds: [manos] }, en("17:05")), AccesoDenegado);
      const ayer = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Olvidada", servicioIds: [manos] }, new Date(en("17:05").getTime() - 86_400_000));
      const sofia = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Sofía", telefono: "1166667777", servicioIds: [manos, pies], profesionalId: caro }, en("17:05"));
      const vera = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Vera", servicioIds: [manos] }, en("17:06"));
      const lista = (await tableroSede(db, R, O, centro, en("17:08"))).esperas;
      assert.deepEqual(lista.map(e => [e.nombre, e.servicioIds.length, e.profesionalId]), [["Sofía", 2, caro], ["Vera", 1, null]], "por orden de llegada; la de ayer no se muestra");
      assert.ok(!lista.some(e => e.id === ayer.id));

      await esperaSeFue(db, R, O, vera.id, en("17:09"));
      await assert.rejects(esperaSeFue(db, R, O, vera.id, en("17:09")), /ya no está/);
      const r = await atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: manos, profesionalId: caro }], esperaId: sofia.id }, en("17:10"));
      const cerrada = await db.esperaRecepcion.findUniqueOrThrow({ where: { id: sofia.id } });
      assert.deepEqual([cerrada.estado, cerrada.reservaId, cerrada.cerradaEn?.toISOString()], ["ATENDIDA", r.reservaId, en("17:10").toISOString()]);
      // Otra recepcionista la quiere atender también: no se crea el segundo turno.
      const antes = await db.reserva.count({ where: { organizacionId: O } });
      await assert.rejects(atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: manos, profesionalId: bea }], esperaId: sofia.id }, en("17:10")), /ya no está en la lista de espera/);
      assert.equal(await db.reserva.count({ where: { organizacionId: O } }), antes);
      assert.deepEqual((await tableroSede(db, R, O, centro, en("17:11"))).esperas, []);
      await terminarAtencion(db, R, O, r.reservaId, en("17:50"));
    });

    await t.test("doc 49: la misma clienta anotada dos veces avisa, se puede anotar igual y la copia se cierra como duplicada", async () => {
      const nico = await agregarEspera(db, R, O, { sedeId: centro, nombre: "nicolas", servicioIds: [manos] }, en("18:00"));
      // El caso real: la segunda vez con el nombre completo, acentos distintos y el mismo servicio.
      const repetida = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Nicolás Alfaro", servicioIds: [manos, pies] }, en("18:10")).then(() => null, e => e);
      assert.ok(repetida instanceof EsperaRepetida && repetida instanceof DatosInvalidos);
      assert.equal(repetida.espera.id, nico.id);
      assert.match(repetida.message, /«nicolas» ya está en la lista de espera \(anotada hace 10 min\)/);
      assert.equal(await db.esperaRecepcion.count({ where: { organizacionId: O, estado: "ESPERANDO", llegada: { gte: en("18:00") } } }), 1, "no se anotó la copia");
      // Mismo primer nombre pero otro servicio: no avisa.
      const otroServicio = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Nicolás", servicioIds: [pies] }, en("18:11"));
      // Mismo teléfono con otro nombre: avisa. Confirmando que es otra persona, se anota igual.
      const conTel = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Pato", telefono: "11 6666-1234", servicioIds: [pies] }, en("18:12"));
      await assert.rejects(agregarEspera(db, R, O, { sedeId: centro, nombre: "Patricia", telefono: "+54 9 11 6666-1234", servicioIds: [manos] }, en("18:13")), EsperaRepetida);
      const igual = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Nicolás Alfaro", servicioIds: [manos], igual: true }, en("18:14"));

      // La copia se quita como duplicada: no es «se fue» y sale del tablero.
      await esperaDuplicada(db, R, O, igual.id, en("18:15"));
      await assert.rejects(esperaDuplicada(db, R, O, igual.id, en("18:15")), /ya no está/);
      await assert.rejects(esperaDuplicada(db, a.profesional.id, O, nico.id, en("18:15")), AccesoDenegado);
      assert.equal((await db.esperaRecepcion.findUniqueOrThrow({ where: { id: igual.id } })).estado, "DUPLICADA");
      assert.ok(!(await tableroSede(db, R, O, centro, en("18:16"))).esperas.some(e => e.id === igual.id));
      for (const e of [nico, otroServicio, conTel]) await esperaSeFue(db, R, O, e.id, en("18:20"));
    });

    await t.test("doc 49: quién parece la misma persona", () => {
      const e = (nombre: string, extra: Partial<{ telefono: string; clienteId: string; servicioIds: string[] }> = {}) => ({ nombre, telefono: extra.telefono ?? null, clienteId: extra.clienteId ?? null, servicioIds: extra.servicioIds ?? ["s1"] });
      assert.equal(pareceLaMisma(e("nicolas"), e("NICOLÁS  Alfaro")), true);
      assert.equal(pareceLaMisma(e("nicolas"), e("Nicolás", { servicioIds: ["s2"] })), false, "otro servicio");
      assert.equal(pareceLaMisma(e("Ana"), e("Analía")), false, "primer nombre distinto");
      assert.equal(pareceLaMisma(e("Ana", { clienteId: "c1" }), e("Ana", { clienteId: "c2" })), false, "fichas distintas deciden");
      assert.equal(pareceLaMisma(e("Ana", { clienteId: "c1" }), e("Anita", { clienteId: "c1" })), true);
      assert.equal(pareceLaMisma(e("Pato", { telefono: "1166661234" }), e("Patricia", { telefono: "+54 9 11 6666-1234", servicioIds: ["s9"] })), true, "mismo teléfono");
      assert.equal(pareceLaMisma(e("Pato", { telefono: "123" }), e("Patricia", { telefono: "123" })), false, "teléfono demasiado corto");
    });

    await t.test("a la vez (etapa 2): manos y pies con dos profesionales; «Terminó» por profesional", async () => {
      const r = await atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: manos, profesionalId: ana }, { servicioId: pies, profesionalId: bea, conAnterior: true }] }, en("18:00"));
      assert.deepEqual(r.items.map(i => [i.profesionalId, i.inicio.toISOString()]), [[ana, en("18:00").toISOString()], [bea, en("18:00").toISOString()]]);
      await assert.rejects(atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: manos, profesionalId: caro }, { servicioId: manos, profesionalId: caro, conAnterior: true }] }, en("18:01")), ocupada, "una profesional no hace dos cosas a la vez");
      const antes = await tableroSede(db, R, O, centro, en("18:20"));
      assert.deepEqual([ana, bea].map(id => antes.profesionales.find(p => p.id === id)!.atencion?.reservaId), [r.reservaId, r.reservaId]);

      // Bea termina los pies: queda libre (y el sillón también), Ana sigue con las manos.
      await terminarAtencion(db, R, O, r.reservaId, en("18:30"), { profesionalId: bea });
      const medio = await tableroSede(db, R, O, centro, en("18:31"));
      assert.deepEqual([ana, bea].map(id => medio.profesionales.find(p => p.id === id)!.atencion?.reservaId ?? null), [r.reservaId, null]);
      assert.equal((await db.reserva.findUniqueOrThrow({ where: { id: r.reservaId } })).estado, "CONFIRMADA", "todavía no está por cobrar");
      assert.ok(!medio.porCobrar.some(p => p.reservaId === r.reservaId));
      await assert.rejects(terminarAtencion(db, R, O, r.reservaId, en("18:32"), { profesionalId: bea }), /no tiene servicios pendientes/);
      const otra = await atenderAhora(db, R, O, { sedeId: centro, clienteId: lucia, items: [{ servicioId: pies, profesionalId: bea }] }, en("18:31"));

      // Ana termina: el turno pasa a atendido y queda por cobrar.
      await terminarAtencion(db, R, O, r.reservaId, en("18:50"), { profesionalId: ana });
      const fin = await db.reserva.findUniqueOrThrow({ where: { id: r.reservaId }, include: { items: { orderBy: { posicion: "asc" } } } });
      assert.deepEqual([fin.estado, fin.terminadaEn?.toISOString(), ...fin.items.map(i => i.terminadoEn?.toISOString())], ["ATENDIDA", en("18:50").toISOString(), en("18:50").toISOString(), en("18:30").toISOString()]);
      assert.ok((await tableroSede(db, R, O, centro, en("18:51"))).porCobrar.some(p => p.reservaId === r.reservaId));
      await terminarAtencion(db, R, O, otra.reservaId, en("19:20"));
    });

    await t.test("a la vez: el portal solo lo ofrece para pares del catálogo y reprogramar lo conserva", async () => {
      const items = [{ servicioId: manos }, { servicioId: pies, conAnterior: true }];
      // Sin el par configurado, el portal no puede pedirlo.
      await assert.rejects(disponibilidadPublica(db, centro, FECHA, items, en("08:00")), /no se pueden reservar a la vez/);
      // Solo el master configura los pares; el par no tiene orden y uno consigo mismo se ignora.
      await assert.rejects(guardarSimultaneos(db, R, O, pies, [manos]), AccesoDenegado);
      await guardarSimultaneos(db, M, O, pies, [manos, pies]);
      const delCatalogo = async (id: string) => (await listarCatalogo(db, M, O)).categorias.flatMap(c => c.servicios).find(s => s.id === id)?.simultaneos;
      assert.deepEqual(await delCatalogo(manos), [pies]);
      assert.deepEqual((await serviciosPublicos(db, centro)).find(s => s.id === manos)?.simultaneos, [pies], "el portal ve el par");
      // Con el par, los horarios tienen a dos profesionales distintas empezando juntas.
      const turnos = await disponibilidadPublica(db, centro, FECHA, items, en("08:00"));
      assert.ok(turnos.length > 0);
      assert.ok(turnos.every(t => t.items[0]!.inicio === t.items[1]!.inicio && t.items[0]!.profesionalId !== t.items[1]!.profesionalId));
      await assert.rejects(disponibilidadPublica(db, centro, FECHA, [{ servicioId: manos, conAnterior: true }], en("08:00")), /primer servicio/);
      await guardarSimultaneos(db, M, O, manos, []);
      assert.deepEqual(await delCatalogo(pies), [], "se quita desde cualquiera de los dos");
      const turno = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items: [{ servicioId: manos }, { servicioId: pies, conAnterior: true }], inicio: en("20:00") }, en("08:00"));
      assert.equal(new Set(turno.items.map(i => i.profesionalId)).size, 2, "«cualquiera» elige dos profesionales distintas");
      const nueva = await reprogramarReserva(db, R, O, turno.reservaId, { fecha: FECHA, inicio: en("20:30") }, en("08:00"));
      assert.deepEqual(nueva.items.map(i => i.inicio.toISOString()), [en("20:30").toISOString(), en("20:30").toISOString()]);
    });

    await t.test("universos (doc 31): el tablero se separa cuando la sede ofrece servicios de los dos", async () => {
      // Con un solo universo en la sede no hay nada que separar, aunque se pida uno.
      const solo = await tableroSede(db, R, O, centro, en("12:00"), { universo: "TRATAMIENTOS" });
      assert.deepEqual([solo.universo, solo.universos], [null, []]);

      const masajes = (await crearCategoria(db, M, O, "Masajes", 5, "TRATAMIENTOS"))!;
      const masaje = (await guardarServicio(db, M, O, { ...base, categoriaId: masajes.id, nombre: "Masaje", duracionMinutos: 60, recursos: [] }))!.id;
      await guardarServicioSede(db, M, O, centro, masaje, { habilitado: true, precio: "30000", duracionMinutos: null, sena: null, reservableOnline: true });
      const eva = (await crearProfesional(db, M, O, centro, { nombre: "Eva" })).id; // solo masajes
      const fina = (await crearProfesional(db, M, O, centro, { nombre: "Fina" })).id; // todavía sin servicios
      await guardarHabilidades(db, M, O, eva, { skillIds: [], servicioIds: [masaje] });
      await guardarHabilidades(db, M, O, bea, { skillIds: [], servicioIds: [manos, pies, masaje] }); // Bea hace de los dos
      await guardarHorarioProfesional(db, M, O, eva, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
      await registrarEntrada(db, R, O, { sedeId: centro, profesionalId: eva }, en("12:00"));
      const turno = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId: lucia, items: [{ servicioId: masaje, profesionalId: eva }], inicio: en("21:00") }, en("08:00"));
      const nora = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Nora", servicioIds: [manos] }, en("12:00"));

      // Sin pedir un universo (la agenda, los reportes) sigue viniendo todo junto.
      const todo = await tableroSede(db, R, O, centro, en("12:00"));
      assert.equal(todo.universo, null);
      assert.ok([ana, bea, caro, eva, fina].every(id => todo.profesionales.some(p => p.id === id)));
      assert.ok(!todo.porLlegar.some(r => r.reservaId === turno.reservaId), "a nueve horas: fuera de la ventana de dos horas");

      const mp = await tableroSede(db, R, O, centro, en("12:00"), { universo: "MANOS_PIES" });
      const tr = await tableroSede(db, R, O, centro, en("12:00"), { universo: "TRATAMIENTOS" });
      assert.deepEqual([mp.universo, tr.universo], ["MANOS_PIES", "TRATAMIENTOS"]);
      assert.deepEqual([mp.servicios.map(s => s.nombre), tr.servicios.map(s => s.nombre)], [["Manos", "Pies"], ["Masaje"]]);
      // Cada profesional va al universo de lo que hace; la que todavía no tiene servicios aparece en los dos.
      const esta = (x: typeof mp, id: string) => x.profesionales.some(p => p.id === id);
      assert.deepEqual([ana, bea, caro, eva, fina].map(id => [esta(mp, id), esta(tr, id)]), [[true, false], [true, true], [true, false], [false, true], [true, true]]);
      assert.deepEqual([mp, tr].map(x => x.profesionales.find(p => p.id === bea)!.servicioIds), [[manos, pies], [masaje]], "solo los servicios de ese universo");
      // Tratamientos trabaja con turno previo: ve todos los turnos que quedan hoy. Manos y pies, solo los suyos.
      assert.deepEqual(tr.porLlegar.map(r => r.reservaId), [turno.reservaId]);
      assert.ok(!mp.porLlegar.some(r => r.reservaId === turno.reservaId));
      // La espera es del universo de lo primero que pidió.
      assert.deepEqual([mp.esperas.map(e => e.nombre), tr.esperas], [["Nora"], []]);
      // La caja es una sola: lo que falta cobrar se ve igual en los dos.
      assert.ok(mp.porCobrar.length > 0);
      assert.deepEqual(mp.porCobrar.map(r => r.reservaId), tr.porCobrar.map(r => r.reservaId));
      // El resumen de las pestañas es el mismo desde cualquiera de las dos.
      assert.deepEqual(mp.universos, tr.universos);
      const [resumenMp, resumenTr] = tr.universos;
      assert.deepEqual([resumenMp!.universo, resumenMp!.esperas, resumenTr!.universo, resumenTr!.esperas, resumenTr!.porLlegar], ["MANOS_PIES", 1, "TRATAMIENTOS", 0, 1]);
      assert.ok(resumenTr!.libres >= 1, "Eva está en el local y libre");
      await esperaSeFue(db, R, O, nora.id, en("12:01"));

      // Doc 52: la que pide manos y un masaje se ve en las dos pestañas (cada una sienta lo suyo); solo masaje, en Tratamientos.
      const olga = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Olga", servicioIds: [manos, masaje] }, en("12:02"));
      const paz = await agregarEspera(db, R, O, { sedeId: centro, nombre: "Paz", servicioIds: [masaje] }, en("12:02"));
      const [mp2, tr2] = await Promise.all((["MANOS_PIES", "TRATAMIENTOS"] as const).map(u => tableroSede(db, R, O, centro, en("12:03"), { universo: u })));
      assert.deepEqual([mp2!.esperas.map(e => e.nombre), tr2!.esperas.map(e => e.nombre)], [["Olga"], ["Olga", "Paz"]]);
      assert.deepEqual(mp2!.universos.map(x => x.esperas), [1, 2]);
      for (const e of [olga, paz]) await esperaSeFue(db, R, O, e.id, en("12:04"));

      // Llega la clienta con turno y a su profesional no le marcaron la entrada: igual cuenta como atendiendo.
      await registrarSalida(db, R, O, (await fila(eva, en("20:30"))).presencia!.id, en("20:30"));
      await marcarLlegada(db, R, O, turno.reservaId, en("20:45"));
      const llego = await tableroSede(db, R, O, centro, en("20:50"), { universo: "TRATAMIENTOS" });
      const evaAhora = llego.profesionales.find(p => p.id === eva)!;
      assert.deepEqual([evaAhora.presencia, evaAhora.atencion?.reservaId, llego.porLlegar.length], [null, turno.reservaId, 0]);
      assert.equal(llego.universos.find(x => x.universo === "TRATAMIENTOS")!.atendiendo, resumenTr!.atendiendo + 1);
      await terminarAtencion(db, R, O, turno.reservaId, en("21:40"));
    });
  } finally {
    await db.$disconnect();
    await db2.$disconnect();
  }
});

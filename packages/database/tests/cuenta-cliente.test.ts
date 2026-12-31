import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { llaveroDesde } from "@nailnet/domain/secretos";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarAlergias, crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion, configurarCancelacionOnline } from "../src/configuracion.ts";
import { CodigoInvalido, POLITICA_CUENTA, actualizarPerfilCliente, cancelarTurnoCliente, cerrarSesionCliente, perfilCliente, sesionCliente, solicitarCodigoCliente, turnosCliente, verificarCodigoCliente } from "../src/cuenta-cliente.ts";
import { TIPO_EMAIL, procesarEmail, type TransporteEmail } from "../src/emails.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { LimiteExcedido, crearReservaPublica } from "../src/publico.ts";
import { agendaSede, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13";
const en = (hhmm: string, fecha = FECHA) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(fecha, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");
const llavero = llaveroDesde(`v1:${randomBytes(32).toString("base64")}`, "v1");
const horas = (n: number) => n * 3_600_000;
const clave = () => `k${crypto.randomUUID().replace(/-/g, "")}`;

type Enviado = Parameters<TransporteEmail["enviar"]>[0];
const transporte = () => {
  const enviados: Enviado[] = [];
  return { nombre: "resend" as const, enviados, async enviar(m: Enviado) { enviados.push(m); return { id: `re_${crypto.randomUUID()}` }; } };
};

test("cuenta de cliente en el portal (doc 33)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id;
    const slug = `cuenta-${O.slice(0, 8)}`;
    await db.organizacion.update({ where: { id: O }, data: { slug, nombre: "Sicurella" } });
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat.id, nombre: "Semipermanente", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "PORCENTAJE", valor: "30" }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    const ana = (await crearProfesional(db, M, O, a.centro.id, { nombre: "Ana", apellido: "Pérez" })).id;
    const carla = (await crearProfesional(db, M, O, a.norte.id, { nombre: "Carla" })).id;
    for (const [sede, pro] of [[a.centro.id, ana], [a.norte.id, carla]] as const) {
      await guardarServicioSede(db, M, O, sede, semi, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });
      await guardarHorarioSede(db, M, O, sede, semanaDesdeTextos({ 2: "09:00-20:00" }));
      await guardarHabilidades(db, M, O, pro, { skillIds: [], servicioIds: [semi] });
      await guardarHorarioProfesional(db, M, O, pro, sede, semanaDesdeTextos({ 2: "09:00-18:00" }));
    }
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60, horizonteReservaDias: 30, anticipacionMinimaMinutos: 0 });

    const email = `lucia-${O}@example.invalid`;
    /** Pide un código y lo canjea: devuelve el token de sesión. */
    async function entrar(direccion = email, cuando = ahora) {
      const { codigo } = await solicitarCodigoCliente(db, { slug, email: direccion }, cuando);
      return (await verificarCodigoCliente(db, { slug, email: direccion, codigo }, cuando)).token;
    }

    await t.test("código por email: cifrado en la cola, mismo trato exista o no la ficha", async () => {
      const nueva = `nueva-${O}@example.invalid`;
      const s = await solicitarCodigoCliente(db, { slug, email: ` ${nueva.toUpperCase()} `, ip: "198.51.100.20", llavero }, ahora);
      assert.equal(s.email, nueva, "email normalizado");
      assert.match(s.codigo, /^\d{6}$/);
      const c = await db.codigoAccesoCliente.findFirstOrThrow({ where: { organizacionId: O, email: nueva } });
      const job = await db.job.findUniqueOrThrow({ where: { clave: `${TIPO_EMAIL.codigoCliente}:${c.id}` } });
      assert.ok(!JSON.stringify(job.payload).includes(`"${s.codigo}"`), "el código no queda en claro en la cola");
      const tr = transporte();
      // El código vence 10 minutos después de `ahora` (2099): para el worker de hoy sigue vigente.
      await procesarEmail(db, tr, job, { ahora: new Date(), llavero: () => llavero });
      assert.equal(tr.enviados[0]!.para, nueva);
      assert.ok(tr.enviados[0]!.asunto.startsWith(`${s.codigo} es tu código`));
      assert.ok(tr.enviados[0]!.texto.includes(s.codigo));
      await assert.rejects(solicitarCodigoCliente(db, { slug: "no-existe", email: nueva }, ahora), AccesoDenegado);
      await assert.rejects(solicitarCodigoCliente(db, { slug, email: "sin-arroba" }, ahora), DatosInvalidos);
    });

    await t.test("canje: código incorrecto descuenta intentos, uno nuevo anula al anterior, un solo uso", async () => {
      const dir = `canje-${O}@example.invalid`;
      const primero = await solicitarCodigoCliente(db, { slug, email: dir }, ahora);
      const segundo = await solicitarCodigoCliente(db, { slug, email: dir }, ahora);
      if (primero.codigo !== segundo.codigo) await assert.rejects(verificarCodigoCliente(db, { slug, email: dir, codigo: primero.codigo }, ahora), CodigoInvalido, "el anterior quedó anulado");
      const malo = segundo.codigo === "000000" ? "111111" : "000000";
      for (let i = 0; i < POLITICA_CUENTA.intentosPorCodigo; i++) await assert.rejects(verificarCodigoCliente(db, { slug, email: dir, codigo: malo }, ahora), CodigoInvalido);
      await assert.rejects(verificarCodigoCliente(db, { slug, email: dir, codigo: segundo.codigo }, ahora), CodigoInvalido, "agotó los intentos");

      const tercero = await solicitarCodigoCliente(db, { slug, email: dir }, ahora);
      await assert.rejects(verificarCodigoCliente(db, { slug, email: dir, codigo: tercero.codigo }, new Date(ahora.getTime() + POLITICA_CUENTA.vidaCodigoMs + 1)), CodigoInvalido, "vencido");
      await assert.rejects(solicitarCodigoCliente(db, { slug, email: dir }, ahora), LimiteExcedido, "3 por email por hora");
      const otraHora = new Date(ahora.getTime() + horas(2));
      const cuarto = await solicitarCodigoCliente(db, { slug, email: dir }, otraHora);
      // Dos canjes simultáneos del mismo código: uno solo obtiene sesión.
      const r = await Promise.allSettled([1, 2].map(() => verificarCodigoCliente(db, { slug, email: dir, codigo: cuarto.codigo }, otraHora)));
      assert.deepEqual(r.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      const token = (r.find(x => x.status === "fulfilled") as PromiseFulfilledResult<{ token: string }>).value.token;
      assert.equal((await sesionCliente(db, token, otraHora)).email, dir);
    });

    await t.test("límite por IP", async () => {
      const ip = "203.0.113.9";
      for (let i = 0; i < POLITICA_CUENTA.codigosPorIp; i++) await solicitarCodigoCliente(db, { slug, email: `ip${i}-${O}@example.invalid`, ip }, ahora);
      await assert.rejects(solicitarCodigoCliente(db, { slug, email: `ip-extra-${O}@example.invalid`, ip }, ahora), LimiteExcedido);
    });

    await t.test("sesión: vence, se cierra y no sirve en una organización inactiva", async () => {
      const token = await entrar(`sesion-${O}@example.invalid`);
      await sesionCliente(db, token, ahora);
      await assert.rejects(sesionCliente(db, token, new Date(ahora.getTime() + POLITICA_CUENTA.vidaSesionMs + 1)), AccesoDenegado);
      await assert.rejects(sesionCliente(db, "corto", ahora), AccesoDenegado);
      await db.organizacion.update({ where: { id: O }, data: { activo: false } });
      await assert.rejects(sesionCliente(db, token, ahora), AccesoDenegado);
      await db.organizacion.update({ where: { id: O }, data: { activo: true } });
      await cerrarSesionCliente(db, token, ahora);
      await assert.rejects(sesionCliente(db, token, ahora), AccesoDenegado);
    });

    await t.test("perfil: sin ficha hasta guardar; nunca expone documento; el email no cambia", async () => {
      const dir = `perfil-${O}@example.invalid`;
      const token = await entrar(dir);
      assert.deepEqual(await perfilCliente(db, token, ahora), { email: dir, nombre: null, apellido: null, telefono: null, alergias: [], alergiasDetalle: null });
      await assert.rejects(actualizarPerfilCliente(db, token, { nombre: "Pía", apellido: null, telefono: "12" }, ahora), DatosInvalidos);
      const p = await actualizarPerfilCliente(db, token, { nombre: " Pía ", apellido: "Ruiz", telefono: "11 5555-0001" }, ahora);
      assert.deepEqual(p, { email: dir, nombre: "Pía", apellido: "Ruiz", telefono: "1155550001", alergias: [], alergiasDetalle: null });
      // Alergias desde «Mis datos»: se guardan las conocidas; si no vienen, se conservan.
      const conAlergias = await actualizarPerfilCliente(db, token, { nombre: "Pía", apellido: "Ruiz", telefono: "1155550001", alergias: ["ACETONA"], alergiasDetalle: " gel UV " }, ahora);
      assert.deepEqual([conAlergias.alergias, conAlergias.alergiasDetalle], [["ACETONA"], "gel UV"]);
      const sinCampo = await actualizarPerfilCliente(db, token, { nombre: "Pía", apellido: "Ruiz", telefono: "1155550001" }, ahora);
      assert.deepEqual(sinCampo.alergias, ["ACETONA"], "un portal viejo no las borra");
      await db.cliente.update({ where: { organizacionId_email: { organizacionId: O, email: dir } }, data: { tipoDocumento: "DNI", documento: "30111222" } });
      assert.equal(JSON.stringify(await perfilCliente(db, token, ahora)).includes("30111222"), false);
    });

    // Lucía ya es clienta: la cargó recepción en Centro.
    const lucia = (await crearCliente(db, M, O, a.centro.id, { nombre: "Lucía", email, telefono: "1155551234" }))!.id;
    const tomar = (sede: string, pro: string, hhmm: string, clienteId = lucia, fecha = FECHA, cuando = ahora) =>
      tomarTurno(db, M, O, { sedeId: sede, fecha, canal: "RECEPCION", clienteId, items: [{ servicioId: semi, profesionalId: pro }], inicio: en(hhmm, fecha) }, cuando);

    await t.test("reservar con sesión actualiza nombre y teléfono; sin sesión no se pisan", async () => {
      const solicitud = (inicio: string, nombre: string) => ({ sedeId: a.centro.id, fecha: FECHA, inicio: en(inicio).toISOString(), items: [{ servicioId: semi, profesionalId: ana }], cliente: { nombre, apellido: null, email, telefono: "1199990000" }, aceptaTerminos: true as const });
      const r1 = await crearReservaPublica(db, { solicitud: solicitud("15:00", "Impostora"), claveIdempotencia: clave() }, ahora);
      assert.equal(r1.codigo, 201);
      assert.equal((await db.cliente.findUniqueOrThrow({ where: { id: lucia } })).nombre, "Lucía", "sin sesión no se toca la ficha");
      const r2 = await crearReservaPublica(db, { solicitud: solicitud("16:00", "Lucía Inés"), claveIdempotencia: clave(), emailVerificado: email.toUpperCase() }, ahora);
      assert.equal(r2.codigo, 201);
      const c = await db.cliente.findUniqueOrThrow({ where: { id: lucia } });
      assert.deepEqual([c.nombre, c.telefono], ["Lucía Inés", "1199990000"]);
    });

    await t.test("Mis turnos: todas las sedes, sin turnos ajenos, sin originales reprogramados ni retenciones vencidas", async () => {
      const token = await entrar();
      const centro = await tomar(a.centro.id, ana, "10:00");
      const norte = await tomar(a.norte.id, carla, "11:00");
      const reprogramado = await tomar(a.centro.id, ana, "12:00");
      await reprogramarReserva(db, M, O, reprogramado.reservaId, { fecha: FECHA, inicio: en("13:00") }, ahora);
      const pasado = await tomar(a.centro.id, ana, "10:00", lucia, "2099-09-29", new Date("2099-09-20T12:00:00Z"));
      const otra = (await crearCliente(db, M, O, a.centro.id, { nombre: "Otra", telefono: "1144443333" }))!.id;
      const ajeno = await tomar(a.centro.id, ana, "17:00", otra);

      const r = await turnosCliente(db, token, ahora);
      const ids = (l: { id: string }[]) => l.map(x => x.id);
      const todos = ids([...r.proximos, ...r.anteriores]);
      assert.deepEqual([r.plazoCancelacionMinutos, r.plazoCancelacionHoras], [30, 0.5]);
      assert.ok(ids(r.proximos).includes(centro.reservaId) && ids(r.proximos).includes(norte.reservaId), "incluye la otra sede");
      assert.ok(!todos.includes(reprogramado.reservaId), "el original reprogramado no aparece");
      assert.ok(!todos.includes(ajeno.reservaId));
      assert.deepEqual(r.proximos.map(t => t.items[0]!.inicio), [...r.proximos.map(t => t.items[0]!.inicio)].sort(), "próximos en orden cronológico");
      const n = r.proximos.find(t => t.id === norte.reservaId)!;
      assert.deepEqual([n.sede.slug, n.items[0]!.profesional, n.items[0]!.profesionalId, n.estado, n.puedeCancelar], ["norte", "Carla", carla, "CONFIRMADA", true]);
      assert.equal(n.cancelableHasta, new Date(en("11:00").getTime() - horas(0.5)).toISOString());
      // Un turno de hace dos semanas queda en anteriores aunque siga CONFIRMADA, y no se cancela.
      const p = r.anteriores.find(t => t.id === pasado.reservaId);
      assert.ok(p && !p.puedeCancelar);
      // Las retenciones del portal (15:00 y 16:00) vencen a los pocos minutos: una hora después ya no figuran.
      assert.ok(r.proximos.some(t => t.estado === "PENDIENTE_PAGO"));
      const despues = await turnosCliente(db, token, new Date(ahora.getTime() + horas(1)));
      assert.equal([...despues.proximos, ...despues.anteriores].some(t => t.estado === "PENDIENTE_PAGO" || t.estado === "EXPIRADA"), false);
      // Sin ficha, nada.
      assert.deepEqual((await turnosCliente(db, await entrar(`sin-ficha-${O}@example.invalid`), ahora)).proximos, []);
    });

    await t.test("cancelar: propio y dentro del plazo; avisa por email", async () => {
      const token = await entrar();
      const turno = await tomar(a.centro.id, ana, "09:00");
      const ajena = (await crearCliente(db, M, O, a.centro.id, { nombre: "Ajena", email: `ajena-${O}@example.invalid` }))!.id;
      const deOtra = await tomar(a.norte.id, carla, "09:00", ajena);
      await assert.rejects(cancelarTurnoCliente(db, token, deOtra.reservaId, ahora), AccesoDenegado);

      const tarde = new Date(en("09:00").getTime() - horas(23));
      await configurarCancelacionOnline(db, M, O, 24 * 60);
      await assert.rejects(cancelarTurnoCliente(db, token, turno.reservaId, tarde), /plazo para cancelar online/);
      await configurarCancelacionOnline(db, M, O, 120);
      assert.equal((await turnosCliente(db, token, tarde)).plazoCancelacionMinutos, 120);
      await cancelarTurnoCliente(db, token, turno.reservaId, tarde);
      const r = await db.reserva.findUniqueOrThrow({ where: { id: turno.reservaId }, include: { eventos: { orderBy: { createdAt: "desc" }, take: 1 } } });
      assert.equal(r.estado, "CANCELADA");
      assert.deepEqual([r.eventos[0]!.tipo, r.eventos[0]!.actorId, (r.eventos[0]!.detalle as { canal: string }).canal], ["CANCELADA", null, "PORTAL"]);
      assert.ok(await db.job.findUnique({ where: { clave: `${TIPO_EMAIL.cancelada}:${turno.reservaId}` } }), "email de cancelación encolado");
      await assert.rejects(cancelarTurnoCliente(db, token, turno.reservaId, tarde), /No se puede cancelar un turno cancelado/);

      await assert.rejects(configurarCancelacionOnline(db, a.recepcion.id, O, 4), AccesoDenegado, "solo master");
      await assert.rejects(configurarCancelacionOnline(db, M, O, 10_081), DatosInvalidos);
      await configurarCancelacionOnline(db, M, O, null);
    });

    await t.test("reservar exige el email verificado; preferencias en la ficha y en el turno (reunión Sicurella 2026-12-02)", async () => {
      // Otro martes (el único día con horario en este test), para no chocar con los turnos de los casos anteriores.
      const dir = `prefs-${O}@example.invalid`, dia = "2099-10-20";
      const prefs = { conversacion: "TRANQUILA" as const, alergias: ["LATEX" as const], alergiasDetalle: "esmalte rojo" };
      const solicitud = (hhmm: string, preferencias: typeof prefs | { conversacion: null; alergias: []; alergiasDetalle: null }) => ({
        sedeId: a.centro.id, fecha: dia, inicio: en(hhmm, dia).toISOString(), items: [{ servicioId: semi, profesionalId: ana }],
        cliente: { nombre: "Ema", apellido: null, email: dir, telefono: "1188880000" }, preferencias, aceptaTerminos: true as const,
      });
      const codigo = (r: { cuerpo: unknown }) => (r.cuerpo as { error?: { codigo: string } }).error?.codigo;

      // Exigido sin sesión, o con la sesión de otro email: no toma el turno ni consume la clave.
      const k = clave();
      const sin = await crearReservaPublica(db, { solicitud: solicitud("10:00", prefs), claveIdempotencia: k, exigirEmailVerificado: true }, ahora);
      assert.deepEqual([sin.codigo, codigo(sin)], [422, "EMAIL_NO_VERIFICADO"]);
      const otra = await crearReservaPublica(db, { solicitud: solicitud("10:00", prefs), claveIdempotencia: k, exigirEmailVerificado: true, emailVerificado: "otra@example.invalid" }, ahora);
      assert.deepEqual([otra.codigo, codigo(otra)], [422, "EMAIL_NO_VERIFICADO"]);
      assert.equal(await db.cliente.count({ where: { organizacionId: O, email: dir } }), 0, "sin ficha creada");

      // Verificado: la misma clave sirve, la ficha nace con sus alergias y el turno guarda la conversación.
      const ok = await crearReservaPublica(db, { solicitud: solicitud("10:00", prefs), claveIdempotencia: k, exigirEmailVerificado: true, emailVerificado: dir.toUpperCase() }, ahora);
      assert.equal(ok.codigo, 201);
      const ficha = await db.cliente.findUniqueOrThrow({ where: { organizacionId_email: { organizacionId: O, email: dir } } });
      assert.deepEqual([ficha.alergias, ficha.alergiasDetalle], [["LATEX"], "esmalte rojo"]);
      const reservaId = (ok.cuerpo as { reservaId: string }).reservaId;
      assert.equal((await db.reserva.findUniqueOrThrow({ where: { id: reservaId } })).conversacion, "TRANQUILA");

      // Sin sesión (portal sin cuenta disponible): la ficha existente no se pisa.
      const invitada = await crearReservaPublica(db, { solicitud: solicitud("12:00", { conversacion: null, alergias: [], alergiasDetalle: null }), claveIdempotencia: clave() }, ahora);
      assert.equal(invitada.codigo, 201);
      assert.deepEqual((await db.cliente.findUniqueOrThrow({ where: { id: ficha.id } })).alergias, ["LATEX"]);

      // Quien atiende ve los avisos en la agenda.
      const agenda = await agendaSede(db, M, O, { sedeId: a.centro.id, desde: dia, dias: 1 }, ahora);
      assert.deepEqual(agenda.items.find(i => i.reservaId === reservaId)?.avisos, ["Alergias: Látex; esmalte rojo", "Prefiere disfrutarlo en silencio"]);

      // Recepción edita las alergias de la ficha; claves desconocidas se rechazan.
      await actualizarAlergias(db, M, O, ficha.id, { alergias: ["FRAGANCIAS", "LATEX"], detalle: "" });
      const editada = await db.cliente.findUniqueOrThrow({ where: { id: ficha.id } });
      assert.deepEqual([editada.alergias, editada.alergiasDetalle], [["LATEX", "FRAGANCIAS"], null]);
      await assert.rejects(actualizarAlergias(db, M, O, ficha.id, { alergias: ["INVENTADA"], detalle: null }), DatosInvalidos);
      await assert.rejects(actualizarAlergias(db, a.profesional.id, O, ficha.id, { alergias: [], detalle: null }), AccesoDenegado);
    });
  } finally {
    await db.$disconnect();
  }
});

import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { textoRespuestas, validarReservaPublica } from "@nailnet/contracts/publico";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { publicarConsentimiento } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { imagenPublica } from "../src/imagenes.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { crearReservaPublica, serviciosPublicos } from "../src/publico.ts";
import { fotoReferencia, subirFotoReferencia } from "../src/referencias.ts";
import { borrarFotosReferenciaViejas } from "../src/respuestas.ts";
import { agendaSede, reprogramarReserva } from "../src/reservas.ts";
import { crearFixture } from "../prisma/fixture.ts";
import type { ReservaPublicaRespuesta } from "@nailnet/contracts/publico";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-11-17"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-11-01T12:00:00Z");
const clave = () => `k${crypto.randomUUID().replace(/-/g, "")}`;

/** JPEG de celular sintético con EXIF y GPS: no tiene que llegar a lo que se guarda. */
const fotoCelular = async () => new Uint8Array(await sharp({ create: { width: 3000, height: 4000, channels: 3, background: { r: 180, g: 140, b: 120 } } })
  .withExif({ IFD0: { Make: "Marca" }, IFD3: { GPSLatitudeRef: "S", GPSLatitude: "34/1 36/1 0/1" } }).jpeg().toBuffer());

test("preguntas del servicio al reservar (doc 40)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id;
    const cat = (await crearCategoria(db, M, O, "Tratamientos"))!;
    const base = { categoriaId: cat.id, duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, activo: true, skillIds: [], recursos: [], consentimientos: [], sena: { tipo: "NINGUNA" as const, valor: null } };
    // Desconocidas se descartan; el orden es el de la lista.
    const masaje = (await guardarServicio(db, M, O, { ...base, nombre: "Masaje", preguntas: ["PRESION", "INVENTADA"] }))!.id;
    const peinado = (await guardarServicio(db, M, O, { ...base, nombre: "Peinado", preguntas: ["FOTO_REFERENCIA", "OCASION"] }))!.id;
    for (const s of [masaje, peinado]) await guardarServicioSede(db, M, O, a.centro.id, s, { habilitado: true, precio: "40000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, a.centro.id, semanaDesdeTextos({ 2: "09:00-20:00" }));
    const ana = (await crearProfesional(db, M, O, a.centro.id, { nombre: "Ana" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [masaje, peinado] });
    await guardarHorarioProfesional(db, M, O, ana, a.centro.id, semanaDesdeTextos({ 2: "09:00-20:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60, horizonteReservaDias: 60, anticipacionMinimaMinutos: 60 });
    await publicarConsentimiento(db, M, O, { tipo: "TERMINOS", clave: "terminos", titulo: "Términos", texto: "Acepto los términos y condiciones del servicio de turnos." });
    const reservar = async (hhmm: string, items: unknown[]) => {
      const v = validarReservaPublica({ sedeId: a.centro.id, fecha: FECHA, inicio: en(hhmm).toISOString(), items, cliente: { nombre: "Ema", email: `ema-${O}@example.invalid`, telefono: "1188880000" }, aceptaTerminos: true });
      assert.ok(v.ok, v.ok ? "" : v.mensaje);
      const r = await crearReservaPublica(db, { solicitud: v.valor, claveIdempotencia: clave() }, ahora);
      assert.equal(r.codigo, 201, JSON.stringify(r.cuerpo));
      return r.cuerpo as ReservaPublicaRespuesta;
    };
    const item = (reservaId: string, posicion = 0) => db.reservaItem.findFirstOrThrow({ where: { reservaId, posicion } });

    await t.test("catálogo y portal: qué pregunta cada servicio; editar sin `preguntas` las conserva", async () => {
      assert.deepEqual((await db.servicio.findUniqueOrThrow({ where: { id: peinado } })).preguntas, ["OCASION", "FOTO_REFERENCIA"]);
      await guardarServicio(db, M, O, { ...base, nombre: "Masaje" }, masaje);
      const publicos = await serviciosPublicos(db, a.centro.id);
      assert.deepEqual(publicos.map(s => [s.nombre, s.preguntas]), [["Masaje", ["PRESION"]], ["Peinado", ["OCASION", "FOTO_REFERENCIA"]]]);
    });

    await t.test("contrato: valida y normaliza las respuestas", () => {
      const v = (respuestas: unknown) => validarReservaPublica({ sedeId: a.centro.id, fecha: FECHA, inicio: en("10:00").toISOString(), items: [{ servicioId: masaje, respuestas }], cliente: { nombre: "E", email: "e@example.invalid", telefono: "1" }, aceptaTerminos: true });
      assert.equal(v({ presion: "EXTREMA" }).ok, false);
      assert.equal(v({ ocasion: "OTRO", ocasionDetalle: "x".repeat(121) }).ok, false);
      const ok = v({ presion: null, ocasion: "EVENTO", ocasionDetalle: "no va" });
      assert.ok(ok.ok);
      assert.deepEqual(ok.valor.items[0]!.respuestas, { presion: null, ocasion: "EVENTO", ocasionDetalle: null }, "el detalle solo acompaña a «otro»");
      const vacio = v({ presion: null, ocasion: null });
      assert.ok(vacio.ok && !("respuestas" in vacio.valor.items[0]!), "sin nada elegido no viaja");
      assert.deepEqual(textoRespuestas({ presion: "FUERTE", ocasion: "OTRO", ocasionDetalle: " 15 de Sofi " }), ["Presión fuerte", "Ocasión: 15 de Sofi"]);
    });

    let peinadoReserva = "", peinadoToken = "";
    await t.test("reserva: guarda solo lo que el servicio pregunta y lo avisa en la agenda", async () => {
      const m = await reservar("10:00", [{ servicioId: masaje, respuestas: { presion: "FUERTE", ocasion: "CASAMIENTO" } }]);
      const im = await item(m.reservaId);
      assert.deepEqual([im.presion, im.ocasion], ["FUERTE", null], "un masaje no tiene ocasión");
      const p = await reservar("14:00", [{ servicioId: peinado, respuestas: { presion: "SUAVE", ocasion: "OTRO", ocasionDetalle: "Bautismo" } }]);
      const ip = await item(p.reservaId);
      assert.deepEqual([ip.presion, ip.ocasion, ip.ocasionDetalle], [null, "OTRO", "Bautismo"]);
      peinadoReserva = p.reservaId; peinadoToken = p.token;
      const agenda = await agendaSede(db, M, O, { sedeId: a.centro.id, desde: FECHA, dias: 1 }, ahora);
      assert.deepEqual(agenda.items.find(i => i.reservaId === m.reservaId)?.avisos, ["Presión fuerte"]);
      assert.deepEqual(agenda.items.find(i => i.reservaId === p.reservaId)?.avisos, ["Ocasión: Bautismo"]);
      await assert.rejects(subirFotoReferencia(db, m.token, 0, await fotoCelular(), ahora), /no pide foto/);
    });

    await t.test("foto de referencia: limpia, chica, privada y reemplazable", async () => {
      await assert.rejects(subirFotoReferencia(db, "x".repeat(43), 0, await fotoCelular(), ahora), AccesoDenegado);
      await assert.rejects(subirFotoReferencia(db, peinadoToken, 0, new TextEncoder().encode("no soy una imagen"), ahora), DatosInvalidos);
      await subirFotoReferencia(db, peinadoToken, 0, await fotoCelular(), ahora);
      const primera = (await item(peinadoReserva)).fotoReferenciaId!;
      const guardada = await db.imagen.findUniqueOrThrow({ where: { id: primera } });
      const meta = await sharp(guardada.datos).metadata();
      assert.deepEqual([meta.format, Math.max(meta.width!, meta.height!), meta.exif], ["webp", 1200, undefined], "WebP de 1200 px sin EXIF ni GPS");
      await assert.rejects(imagenPublica(db, primera), AccesoDenegado, "no se sirve en el portal");
      assert.equal((await fotoReferencia(db, a.recepcion.id, O, primera)).sha256, guardada.sha256, "recepción de la sede la ve");
      await subirFotoReferencia(db, peinadoToken, 0, await fotoCelular(), ahora);
      assert.notEqual((await item(peinadoReserva)).fotoReferenciaId, primera);
      assert.equal(await db.imagen.count({ where: { id: primera } }), 0, "la anterior se borra");
    });

    await t.test("reprogramar conserva respuestas y foto; se borran 30 días después del turno", async () => {
      const antes = await item(peinadoReserva);
      const nueva = await reprogramarReserva(db, M, O, peinadoReserva, { fecha: FECHA, inicio: en("16:00") }, ahora);
      const despues = await item(nueva.reservaId);
      assert.deepEqual([despues.ocasion, despues.ocasionDetalle, despues.fotoReferenciaId], [antes.ocasion, antes.ocasionDetalle, antes.fotoReferenciaId]);
      await assert.rejects(subirFotoReferencia(db, peinadoToken, 0, await fotoCelular(), ahora), /ya no admite cambios/, "el turno viejo quedó cancelado");

      // Directo y no por limpiarDatosPublicos: esa limpieza, con una fecha tan adelante, borraría datos de los
      // otros archivos de test, que corren en paralelo sobre la misma base.
      assert.equal(await borrarFotosReferenciaViejas(db, new Date(en("18:00").getTime() + 29 * 86_400_000)), 0, "todavía no");
      assert.equal(await borrarFotosReferenciaViejas(db, new Date(en("18:00").getTime() + 31 * 86_400_000)), 2, "el ítem viejo y el reprogramado");
      assert.equal((await item(nueva.reservaId)).fotoReferenciaId, null);
      assert.equal(await db.imagen.count({ where: { id: antes.fotoReferenciaId! } }), 0);
    });
  } finally { await db.$disconnect(); }
});

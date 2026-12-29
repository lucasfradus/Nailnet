import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { AccesoDenegado } from "@nailnet/domain";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { catalogoSede, crearCategoria, guardarImagenServicio, guardarImagenServicioSede, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { rutaImagen } from "@nailnet/contracts/publico";
import { PORTADA, anchoImagen, imagenPublica, procesarImagen, reducirImagen } from "../src/imagenes.ts";
import { imagenEnSede, imagenesPropias } from "../src/imagen-sede.ts";
import { guardarPortadaSede } from "../src/portada-sede.ts";
import { crearProfesional, guardarFotoProfesional, guardarHabilidades } from "../src/profesionales.ts";
import { profesionalesPublicos, sedesPublicas, serviciosPublicos } from "../src/publico.ts";
import { crearFixture } from "../prisma/fixture.ts";

/** JPEG sintético con EXIF (incluido un GPS) para comprobar que no llega a la imagen publicada. */
async function jpegConExif(ancho: number, alto: number) {
  return new Uint8Array(await sharp({ create: { width: ancho, height: alto, channels: 3, background: { r: 200, g: 120, b: 110 } } })
    .withExif({ IFD0: { Copyright: "Cámara de prueba", Make: "Marca" }, IFD3: { GPSLatitudeRef: "S", GPSLatitude: "34/1 36/1 0/1" } })
    .jpeg().toBuffer());
}

test("imágenes de servicios y profesionales", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const base = { categoriaId: cat.id, duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, activo: true, skillIds: [], recursos: [], consentimientos: [] };
    const semi = (await guardarServicio(db, M, O, { ...base, nombre: "Semi", descripcion: "Esmaltado que dura hasta tres semanas.", sena: { tipo: "PORCENTAJE", valor: "30" } }))!.id;
    await guardarServicioSede(db, M, O, a.centro.id, semi, { habilitado: true, precio: "18000", duracionMinutos: null, sena: null, reservableOnline: true });
    const ana = (await crearProfesional(db, M, O, a.centro.id, { nombre: "Ana", apellido: "Pérez" })).id;
    const sol = (await crearProfesional(db, M, O, a.sur.id, { nombre: "Sol" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [semi] });

    await t.test("procesamiento: WebP, tamaño acotado, retrato cuadrado y sin metadatos", async () => {
      const original = await jpegConExif(3000, 2000);
      assert.ok((await sharp(original).metadata()).exif, "el original trae EXIF");
      const servicio = await procesarImagen(original, "SERVICIO");
      const m = await sharp(servicio.datos).metadata();
      assert.deepEqual([m.format, m.width, m.height, servicio.ancho, servicio.alto], ["webp", 1200, 800, 1200, 800]);
      assert.equal(m.exif, undefined, "sin EXIF ni GPS");
      const retrato = await procesarImagen(original, "RETRATO");
      assert.deepEqual([retrato.ancho, retrato.alto], [600, 600]);
      const chica = await procesarImagen(await jpegConExif(400, 300), "SERVICIO");
      assert.deepEqual([chica.ancho, chica.alto], [400, 300], "no se agranda");
      assert.match(servicio.sha256, /^[0-9a-f]{64}$/);
    });

    await t.test("rechaza archivos que no son imágenes admitidas o son demasiado grandes", async () => {
      await assert.rejects(procesarImagen(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), "SERVICIO"), DatosInvalidos);
      await assert.rejects(procesarImagen(new TextEncoder().encode("no es una imagen"), "SERVICIO"), DatosInvalidos);
      const gif = new Uint8Array(await sharp({ create: { width: 10, height: 10, channels: 3, background: "white" } }).gif().toBuffer());
      await assert.rejects(procesarImagen(gif, "SERVICIO"), /Formato no admitido/);
      await assert.rejects(procesarImagen(new Uint8Array(8 * 1024 * 1024 + 1), "SERVICIO"), /8 MB/);
      await assert.rejects(procesarImagen(new Uint8Array(), "SERVICIO"), DatosInvalidos);
    });

    await t.test("permisos: imagen de servicio solo el master; foto según alcance del profesional", async () => {
      const jpg = await jpegConExif(800, 600);
      await assert.rejects(guardarImagenServicio(db, a.admin.id, O, semi, jpg), AccesoDenegado);
      await assert.rejects(guardarImagenServicio(db, a.recepcion.id, O, semi, jpg), AccesoDenegado);
      await assert.rejects(guardarFotoProfesional(db, a.recepcion.id, O, ana, jpg), AccesoDenegado, "recepción no administra profesionales");
      await assert.rejects(guardarFotoProfesional(db, a.admin.id, O, sol, jpg), AccesoDenegado, "Sol trabaja en una sede fuera del alcance del admin");
      const otra = await crearFixture(db);
      await assert.rejects(guardarImagenServicio(db, otra.master.id, otra.org.id, semi, jpg), AccesoDenegado, "otra organización");
      await guardarFotoProfesional(db, a.admin.id, O, ana, jpg);
      assert.equal(await db.imagen.count({ where: { organizacionId: O } }), 1);
    });

    await t.test("reemplazar y quitar borran la imagen anterior; solo se sirve lo que está en uso", async () => {
      await guardarImagenServicio(db, M, O, semi, await jpegConExif(800, 600));
      const primera = (await db.servicio.findUniqueOrThrow({ where: { id: semi } })).imagenId!;
      assert.equal((await imagenPublica(db, primera)).mime, "image/webp");
      await guardarImagenServicio(db, M, O, semi, await jpegConExif(900, 600));
      const segunda = (await db.servicio.findUniqueOrThrow({ where: { id: semi } })).imagenId!;
      assert.notEqual(primera, segunda);
      assert.equal(await db.imagen.count({ where: { id: primera } }), 0, "la anterior se borró");
      await assert.rejects(imagenPublica(db, primera), AccesoDenegado);
      await assert.rejects(imagenPublica(db, "no-es-uuid"), AccesoDenegado);
      // Una imagen huérfana (p. ej. de un error a mitad de camino) no se publica.
      const huerfana = await db.imagen.create({ data: { organizacionId: O, mime: "image/webp", ancho: 1, alto: 1, datos: new Uint8Array([1]), sha256: "0".repeat(64) } });
      await assert.rejects(imagenPublica(db, huerfana.id), AccesoDenegado);
      await guardarImagenServicio(db, M, O, semi, null);
      assert.equal((await db.servicio.findUniqueOrThrow({ where: { id: semi } })).imagenId, null);
      assert.equal(await db.imagen.count({ where: { id: segunda } }), 0);
      await guardarImagenServicio(db, M, O, semi, await jpegConExif(800, 600));
    });

    await t.test("contrato público con descripción, imagen y foto; organización inactiva no sirve imágenes", async () => {
      const [s] = await serviciosPublicos(db, a.centro.id);
      const imagenId = (await db.servicio.findUniqueOrThrow({ where: { id: semi } })).imagenId!;
      assert.deepEqual([s!.descripcion, s!.imagenUrl], ["Esmaltado que dura hasta tres semanas.", rutaImagen(imagenId)]);
      const [p] = await profesionalesPublicos(db, a.centro.id, semi);
      assert.match(p!.fotoUrl!, /^\/api\/public\/v1\/imagenes\/[0-9a-f-]{36}$/);
      await db.organizacion.update({ where: { id: O }, data: { activo: false } });
      await assert.rejects(imagenPublica(db, imagenId), AccesoDenegado);
      await db.organizacion.update({ where: { id: O }, data: { activo: true } });
    });

    await t.test("imagen propia de la sede (D23): solo cambia lo que ve esa sede", async () => {
      const jpg = await jpegConExif(800, 600);
      const general = (await db.servicio.findUniqueOrThrow({ where: { id: semi } })).imagenId!;
      const enSede = async (sedeId: string, servicioId = semi) => (await db.servicioSede.findUnique({ where: { servicioId_sedeId: { servicioId, sedeId } } }));
      const publica = async (sedeId: string) => (await serviciosPublicos(db, sedeId)).find(x => x.id === semi)!.imagenUrl;
      await guardarServicioSede(db, M, O, a.sur.id, semi, { habilitado: true, precio: "20000", duracionMinutos: null, sena: null, reservableOnline: true });

      await assert.rejects(guardarImagenServicioSede(db, a.recepcion.id, O, a.centro.id, semi, jpg), AccesoDenegado, "recepción no");
      await assert.rejects(guardarImagenServicioSede(db, a.admin.id, O, a.sur.id, semi, jpg), AccesoDenegado, "el admin de Centro no toca Sur");
      const otra = await crearFixture(db);
      await assert.rejects(guardarImagenServicioSede(db, otra.master.id, otra.org.id, otra.centro.id, semi, jpg), AccesoDenegado, "servicio de otra organización");

      await guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, semi, jpg);
      const propia = (await enSede(a.centro.id))!.imagenId!;
      assert.notEqual(propia, general);
      assert.equal((await db.servicio.findUniqueOrThrow({ where: { id: semi } })).imagenId, general, "la general no cambia");
      assert.deepEqual([await publica(a.centro.id), await publica(a.sur.id)], [rutaImagen(propia), rutaImagen(general)]);
      assert.equal((await imagenPublica(db, propia)).mime, "image/webp", "se sirve aunque solo la use una sede");
      const propias = await imagenesPropias(db, [{ sedeId: a.centro.id, servicioId: semi }, { sedeId: a.sur.id, servicioId: semi }]);
      assert.deepEqual([imagenEnSede(propias, a.centro.id, { id: semi, imagenId: general }), imagenEnSede(propias, a.sur.id, { id: semi, imagenId: general })], [propia, general]);
      const cat = await catalogoSede(db, a.admin.id, O, a.centro.id);
      const fila = cat.servicios.find(x => x.id === semi)!;
      assert.deepEqual([cat.puedeEditarImagen, fila.imagenId, fila.imagenSedeId, fila.imagenServicioId], [true, propia, propia, general]);
      assert.equal((await catalogoSede(db, a.recepcion.id, O, a.centro.id)).puedeEditarImagen, false);

      // Reemplazar borra la anterior; quitar vuelve a la general y no toca las condiciones de la sede.
      await guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, semi, await jpegConExif(900, 600));
      assert.equal(await db.imagen.count({ where: { id: propia } }), 0, "la anterior se borró");
      const segunda = (await enSede(a.centro.id))!.imagenId!;
      await guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, semi, null);
      const ss = (await enSede(a.centro.id))!;
      assert.deepEqual([ss.imagenId, ss.habilitado, ss.precio?.toFixed(0)], [null, true, "18000"]);
      assert.equal(await db.imagen.count({ where: { id: segunda } }), 0);
      assert.equal(await publica(a.centro.id), rutaImagen(general));
      await guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, semi, null); // quitar sin imagen: no hace nada

      // Una imagen que usa una sede no se borra al cambiar la general.
      await guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, semi, jpg);
      const deCentro = (await enSede(a.centro.id))!.imagenId!;
      await guardarImagenServicio(db, M, O, semi, await jpegConExif(700, 600));
      assert.equal(await db.imagen.count({ where: { id: deCentro } }), 1);
      await guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, semi, null);

      // Sin condiciones previas en la sede, la fila nace no habilitada (no se ofrece por tener imagen).
      const nuevo = (await guardarServicio(db, M, O, { ...base, nombre: "Esculpidas", sena: { tipo: "PORCENTAJE", valor: "30" } }))!.id;
      await guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, nuevo, jpg);
      assert.equal((await enSede(a.centro.id, nuevo))!.habilitado, false);

      // Un servicio propio de la sede no usa imagen de sede: la suya ya es solo de esa sede.
      const propio = (await guardarServicio(db, a.admin.id, O, { ...base, nombre: "Kapping Centro", sena: { tipo: "PORCENTAJE", valor: "30" }, sedeId: a.centro.id }))!.id;
      await assert.rejects(guardarImagenServicioSede(db, a.admin.id, O, a.centro.id, propio, jpg), DatosInvalidos);
    });

    await t.test("portada de la sede: permisos, reemplazo, contrato y vuelta a la general", async () => {
      const slug = `portada-${O}`;
      await db.organizacion.update({ where: { id: O }, data: { slug } });
      const url = async (sedeId: string) => (await sedesPublicas(db, slug)).find(s => s.id === sedeId)!.portadaUrl;
      const actual = async (sedeId: string) => (await db.sede.findUniqueOrThrow({ where: { id: sedeId } })).portadaId;
      const jpg = await jpegConExif(2400, 1200);
      await assert.rejects(guardarPortadaSede(db, a.recepcion.id, O, a.centro.id, jpg), AccesoDenegado, "recepción no");
      await assert.rejects(guardarPortadaSede(db, a.admin.id, O, a.sur.id, jpg), AccesoDenegado, "el admin de Centro no toca Sur");
      const otra = await crearFixture(db);
      await assert.rejects(guardarPortadaSede(db, otra.master.id, otra.org.id, a.centro.id, jpg), AccesoDenegado, "otra organización");
      assert.equal(await url(a.centro.id), null);

      await guardarPortadaSede(db, a.admin.id, O, a.centro.id, jpg);
      const primera = (await actual(a.centro.id))!;
      assert.equal(await url(a.centro.id), rutaImagen(primera));
      assert.equal(await url(a.sur.id), null, "las otras sedes siguen con la general");
      assert.equal((await sharp((await imagenPublica(db, primera)).datos).metadata()).width, 1600);

      await assert.rejects(guardarPortadaSede(db, a.admin.id, O, a.centro.id, new TextEncoder().encode("no es una imagen")), DatosInvalidos);
      assert.equal(await actual(a.centro.id), primera, "un archivo inválido no cambia nada");

      await guardarPortadaSede(db, a.admin.id, O, a.centro.id, await jpegConExif(1800, 900));
      const segunda = (await actual(a.centro.id))!;
      await assert.rejects(imagenPublica(db, primera), AccesoDenegado, "la anterior se borró");
      await guardarPortadaSede(db, a.admin.id, O, a.centro.id, null);
      assert.equal(await url(a.centro.id), null);
      assert.equal(await db.imagen.count({ where: { id: { in: [primera, segunda] } } }), 0);
      await guardarPortadaSede(db, a.admin.id, O, a.centro.id, null); // quitar sin portada: no hace nada
      const eventos = await db.auditLog.findMany({ where: { organizacionId: O, accion: { startsWith: "sede.portada" } }, orderBy: { createdAt: "asc" }, select: { accion: true } });
      assert.deepEqual(eventos.map(e => e.accion), ["sede.portada", "sede.portada", "sede.portada.quitar"]);
    });
  } finally {
    await db.$disconnect();
  }
});

test("portada: apaisada, hasta 1600 px, sin metadatos y liviana", async () => {
  const medidas = async (ancho: number, alto: number) => { const p = await procesarImagen(await jpegConExif(ancho, alto), "PORTADA"); return [p.ancho, p.alto]; };
  assert.deepEqual(await medidas(4000, 2000), [1600, 800], "se achica sin recortar");
  assert.deepEqual(await medidas(3000, 4000), [1600, 1200], "una vertical se recorta a 4:3");
  assert.deepEqual(await medidas(800, 400), [800, 400], "una chica no se agranda");

  // Foto de celular guardada de costado: la orientación sale del EXIF, y se mide ya girada.
  const girada = new Uint8Array(await sharp({ create: { width: 2000, height: 4000, channels: 3, background: "teal" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
  const derecha = await procesarImagen(girada, "PORTADA");
  assert.deepEqual([derecha.ancho, derecha.alto], [1600, 800]);
  const meta = await sharp((await procesarImagen(await jpegConExif(2000, 1000), "PORTADA")).datos).metadata();
  assert.deepEqual([meta.format, meta.exif], ["webp", undefined]);

  // Mucho detalle: a calidad 78 se pasa del peso objetivo, y la compresión baja sola hasta entrar.
  const detalle = await sharp({ create: { width: 1600, height: 800, channels: 3, background: "gray", noise: { type: "gaussian", mean: 128, sigma: 22 } } }).png().toBuffer();
  const fija = await sharp(detalle).webp({ quality: PORTADA.calidades[0], effort: 5 }).toBuffer();
  const liviana = await procesarImagen(new Uint8Array(detalle), "PORTADA");
  assert.ok(fija.byteLength > PORTADA.pesoObjetivo, `la prueba necesita una foto pesada (${fija.byteLength})`);
  assert.ok(liviana.datos.byteLength < fija.byteLength, `${liviana.datos.byteLength} < ${fija.byteLength}`);
});

test("versiones reducidas para miniaturas y tarjetas", async () => {
  assert.equal(anchoImagen("96"), 96);
  assert.equal(anchoImagen("640"), 640);
  assert.equal(anchoImagen("1080"), 1080);
  for (const v of [null, "", "100", "1200", "96px", "-1"]) assert.equal(anchoImagen(v), null, `«${v}» no es un ancho admitido`);

  const original = await procesarImagen(await jpegConExif(2000, 1000), "SERVICIO");
  const chica = await reducirImagen("prueba-reducida", original.datos, 96);
  const meta = await sharp(chica).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.width, 96);
  assert.equal(meta.height, 48);
  assert.ok(chica.byteLength < original.datos.byteLength, "la reducida pesa menos que la original");
  assert.equal(meta.exif, undefined, "sin metadatos");
  assert.strictEqual(await reducirImagen("prueba-reducida", original.datos, 96), chica, "la segunda vez sale del caché");

  // Nunca se agranda: un retrato de 600 px pedido a 640 queda en 600.
  const retrato = await procesarImagen(await jpegConExif(900, 900), "RETRATO");
  assert.equal((await sharp(await reducirImagen("prueba-retrato", retrato.datos, 640)).metadata()).width, 600);
});

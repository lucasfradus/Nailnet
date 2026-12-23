import { createHash } from "node:crypto";
import sharp from "sharp";
import { AccesoDenegado } from "@nailnet/domain";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos } from "./access.ts";

type Tx = Prisma.TransactionClient;

/** Límites de subida. Lo que se guarda siempre es la versión procesada, mucho más chica. */
export const LIMITES_IMAGEN = { bytesEntrada: 8 * 1024 * 1024, pixelesEntrada: 50_000_000 } as const;
const FORMATOS_ENTRADA = new Set(["jpeg", "png", "webp", "avif"]);

/**
 * Uso de la imagen. Servicio: hasta 1200 px de lado, sin recorte (el portal encuadra). Referencia: igual que
 * servicio; es la foto que sube la clienta al reservar (doc 40), privada: solo la ve el personal.
 * DNI: hasta 1600 px, para que se lean los números (doc 56); privada, en su propia tabla.
 * Retrato: cuadrado de 600 px tomado desde arriba, donde suele estar la cara. (La estrategia «attention»
 * de sharp elige la zona más contrastada y puede quedarse con la ropa y cortar la cabeza.)
 */
export type UsoImagen = "SERVICIO" | "RETRATO" | "REFERENCIA" | "DNI";
export type ImagenProcesada = { datos: Uint8Array<ArrayBuffer>; ancho: number; alto: number; sha256: string };

/**
 * Decodifica y vuelve a codificar a WebP. Rechaza lo que no sea una imagen válida (aunque la extensión
 * diga otra cosa), corrige la orientación y descarta metadatos: EXIF puede traer ubicación GPS o datos
 * del dispositivo, y la imagen se publica.
 */
export async function procesarImagen(entrada: Uint8Array, uso: UsoImagen): Promise<ImagenProcesada> {
  if (!entrada.byteLength) throw new DatosInvalidos("Elegí una imagen");
  if (entrada.byteLength > LIMITES_IMAGEN.bytesEntrada) throw new DatosInvalidos("La imagen supera los 8 MB");
  try {
    const origen = sharp(entrada, { limitInputPixels: LIMITES_IMAGEN.pixelesEntrada, failOn: "error" });
    const { format } = await origen.metadata();
    if (!format || !FORMATOS_ENTRADA.has(format)) throw new DatosInvalidos("Formato no admitido: usá JPG, PNG, WebP o AVIF");
    const redimensionada = uso === "RETRATO"
      ? origen.rotate().resize(600, 600, { fit: "cover", position: "top" })
      : origen.rotate().resize(uso === "DNI" ? 1600 : 1200, uso === "DNI" ? 1600 : 1200, { fit: "inside", withoutEnlargement: true });
    const { data, info } = await redimensionada.webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
    const datos = new Uint8Array(data);
    return { datos, ancho: info.width, alto: info.height, sha256: createHash("sha256").update(datos).digest("hex") };
  } catch (e) {
    if (e instanceof DatosInvalidos) throw e;
    throw new DatosInvalidos("No pudimos leer la imagen. Probá con otro archivo JPG o PNG.");
  }
}

/** Guarda una imagen ya procesada. Llamar dentro de la transacción que la referencia. */
export async function insertarImagen(tx: Tx, organizacionId: string, actorId: string | null, imagen: ImagenProcesada) {
  const { id } = await tx.imagen.create({ data: { organizacionId, creadoPor: actorId, mime: "image/webp", ...imagen }, select: { id: true } });
  return id;
}

// En el módulo sin sharp: también lo usa la limpieza del worker (fotos de referencia viejas).
export { borrarImagenHuerfana } from "./imagen-sede.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Imagen para el portal: solo si está en uso por un servicio, una sede (imagen propia de un servicio) o un profesional de una organización activa.
 * Inexistente, huérfana o de una organización inactiva: AccesoDenegado (404), sin distinguir.
 */
export async function imagenPublica(db: Database, imagenId: string) {
  if (!UUID.test(imagenId)) throw new AccesoDenegado();
  const imagen = await db.imagen.findFirst({
    where: { id: imagenId, organizacion: { activo: true }, OR: [{ servicios: { some: {} } }, { serviciosSede: { some: {} } }, { profesionales: { some: {} } }] },
    select: { datos: true, mime: true, sha256: true },
  });
  if (!imagen) throw new AccesoDenegado();
  return imagen;
}

/**
 * Anchos reducidos que se pueden pedir con `?w=`: una miniatura de 36 px no tiene por qué bajar la
 * versión de 1200 px. Lista cerrada para acotar el trabajo y el caché (nadie pide un ancho arbitrario).
 */
export const ANCHOS_IMAGEN = [96, 320, 640] as const;
export type AnchoImagen = (typeof ANCHOS_IMAGEN)[number];
export const anchoImagen = (v: string | null): AnchoImagen | null => ANCHOS_IMAGEN.find(a => String(a) === v) ?? null;

// Caché chico en memoria de las versiones reducidas: unos KB cada una, acotado en cantidad. Las imágenes
// son inmutables (reemplazar crea otro id), así que una entrada nunca queda vieja.
const REDUCIDAS = new Map<string, Uint8Array<ArrayBuffer>>();
const MAX_REDUCIDAS = 300;

/** Versión de `ancho` px de lado (sin agrandar), en WebP calidad 75. */
export async function reducirImagen(imagenId: string, datos: Uint8Array, ancho: AnchoImagen): Promise<Uint8Array<ArrayBuffer>> {
  const clave = `${imagenId}:${ancho}`;
  const guardada = REDUCIDAS.get(clave);
  if (guardada) { REDUCIDAS.delete(clave); REDUCIDAS.set(clave, guardada); return guardada; } // LRU: al final
  const salida = new Uint8Array(await sharp(datos).resize(ancho, ancho, { fit: "inside", withoutEnlargement: true }).webp({ quality: 75 }).toBuffer());
  REDUCIDAS.set(clave, salida);
  if (REDUCIDAS.size > MAX_REDUCIDAS) REDUCIDAS.delete(REDUCIDAS.keys().next().value!);
  return salida;
}

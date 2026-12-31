import { AccesoDenegado, cubreSede, tienePermiso, type Asignacion, type FranquiciadoDeSede, type Permiso } from "@nailnet/domain";
import { PARAMETROS, resolverConfiguracion, validarValores, type Parametro, type ValoresConfiguracion } from "@nailnet/domain/configuracion";
import { normalizarCuit, puntoVentaValido } from "@nailnet/domain/fiscal";
import { ESQUEMAS, cifrar, descifrar, llaveroDesde, pista, validarCredencial, versionDe, type Llavero, type Proveedor } from "@nailnet/domain/secretos";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, bloquearOrganizacion, exigirIds, mapaSedes } from "./access.ts";

type Ambiente = "PRUEBA" | "PRODUCCION";
const AMBIENTES: readonly Ambiente[] = ["PRUEBA", "PRODUCCION"];
const PROVEEDORES = Object.keys(ESQUEMAS) as Proveedor[];

/** Claves desde el entorno del proceso servidor. Sin configuración, cifrar falla cerrado. */
export function llaveroEntorno(): Llavero {
  return llaveroDesde(process.env.NAILNET_CLAVES_CIFRADO, process.env.NAILNET_CLAVE_ACTIVA);
}
const contexto = (sedeId: string, proveedor: Proveedor, ambiente: Ambiente) => `${sedeId}|${proveedor}|${ambiente}`;

function permitido(actor: readonly Asignacion[], permiso: Permiso, sedeId: string, franquiciadoDe: FranquiciadoDeSede) {
  return actor.some(a => tienePermiso(a, permiso) && cubreSede(a, sedeId, franquiciadoDe));
}
async function exigirSobreSede(db: Database | Prisma.TransactionClient, actorId: string, organizacionId: string, sedeId: string, permiso: Permiso) {
  exigirIds(sedeId);
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const franquiciadoDe = await mapaSedes(db, organizacionId);
  if (!permitido(actor, permiso, sedeId, franquiciadoDe)) throw new AccesoDenegado();
  return { actor, franquiciadoDe };
}
const soloValores = (fila: Partial<ValoresConfiguracion> | null): Partial<ValoresConfiguracion> | null =>
  fila && Object.fromEntries((Object.keys(PARAMETROS) as Parametro[]).map(p => [p, fila[p] ?? null]));

/** Configuración de una sede visible para el actor, con el origen de cada valor efectivo. */
export async function obtenerConfiguracion(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  const { actor, franquiciadoDe } = await exigirSobreSede(db, actorId, organizacionId, sedeId, "sede:leer");
  const [organizacion, sede] = await Promise.all([
    db.configuracionOrganizacion.findUnique({ where: { organizacionId } }),
    db.configuracionSede.findUnique({ where: { sedeId } }),
  ]);
  return {
    organizacion: soloValores(organizacion),
    sede: soloValores(sede),
    efectiva: resolverConfiguracion(organizacion, sede),
    senaRecepcion: { sede: sede?.recepcionExigeSena ?? null, organizacion: organizacion?.recepcionExigeSena ?? null, efectiva: sede?.recepcionExigeSena ?? organizacion?.recepcionExigeSena ?? false },
    cancelacionOnline: { organizacion: organizacion?.cancelacionOnlineMinutos ?? null, efectiva: organizacion?.cancelacionOnlineMinutos ?? CANCELACION_ONLINE_MINUTOS },
    puedeEditarSede: permitido(actor, "sede:administrar", sedeId, franquiciadoDe),
    puedeEditarOrganizacion: actor.some(a => tienePermiso(a, "organizacion:configurar")),
    puedeCredenciales: permitido(actor, "sede:credenciales", sedeId, franquiciadoDe),
  };
}

/** Para el motor de reservas: sin actor, nunca expuesto a formularios. */
export async function configuracionEfectiva(db: Database | Prisma.TransactionClient, organizacionId: string, sedeId: string) {
  // Secuencial: puede correr dentro de una transacción (una sola conexión).
  const organizacion = await db.configuracionOrganizacion.findUnique({ where: { organizacionId } });
  const sede = await db.configuracionSede.findFirst({ where: { sedeId, organizacionId } });
  return { ...resolverConfiguracion(organizacion, sede), recepcionExigeSena: sede?.recepcionExigeSena ?? organizacion?.recepcionExigeSena ?? false };
}

/**
 * D6: si las reservas de recepción quedan pendientes de seña por Mercado Pago en vez de confirmarse.
 * sedeId null = valor de la organización (master). valor null = heredar.
 */
export async function configurarSenaRecepcion(db: Database, actorId: string, organizacionId: string, sedeId: string | null, valor: boolean | null) {
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    if (sedeId) {
      await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:administrar");
      await tx.configuracionSede.upsert({ where: { sedeId }, create: { organizacionId, sedeId, recepcionExigeSena: valor }, update: { recepcionExigeSena: valor } });
    } else {
      const actor = await asignacionesActor(tx, actorId, organizacionId);
      if (!actor.some(a => tienePermiso(a, "organizacion:configurar"))) throw new AccesoDenegado();
      await tx.configuracionOrganizacion.upsert({ where: { organizacionId }, create: { organizacionId, recepcionExigeSena: valor }, update: { recepcionExigeSena: valor } });
    }
    await auditar(tx, organizacionId, actorId, "configuracion.senaRecepcion", sedeId ? "Sede" : "Organizacion", sedeId ?? organizacionId, { valor });
  });
}

/** Doc 68: hasta cuántos minutos antes la clienta cancela sola, si la organización no cargó otro plazo. */
export const CANCELACION_ONLINE_MINUTOS = 30;
const MAXIMO_CANCELACION_MINUTOS = 7 * 24 * 60;

/** Plazo vigente, en minutos: vale igual para el enlace del email y para «Mis turnos». */
export async function plazoCancelacionOnline(db: Database | Prisma.TransactionClient, organizacionId: string) {
  const c = await db.configuracionOrganizacion.findUnique({ where: { organizacionId }, select: { cancelacionOnlineMinutos: true } });
  return c?.cancelacionOnlineMinutos ?? CANCELACION_ONLINE_MINUTOS;
}

/** Plazo de la organización para cancelar online, en minutos. null = por defecto. Solo master. */
export async function configurarCancelacionOnline(db: Database, actorId: string, organizacionId: string, minutos: number | null) {
  if (minutos !== null && (!Number.isInteger(minutos) || minutos < 0 || minutos > MAXIMO_CANCELACION_MINUTOS)) throw new DatosInvalidos(`El plazo de cancelación va de 0 a ${MAXIMO_CANCELACION_MINUTOS} minutos (7 días)`);
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    const actor = await asignacionesActor(tx, actorId, organizacionId);
    if (!actor.some(a => tienePermiso(a, "organizacion:configurar"))) throw new AccesoDenegado();
    await tx.configuracionOrganizacion.upsert({ where: { organizacionId }, create: { organizacionId, cancelacionOnlineMinutos: minutos }, update: { cancelacionOnlineMinutos: minutos } });
    await auditar(tx, organizacionId, actorId, "configuracion.cancelacionOnline", "Organizacion", organizacionId, { minutos });
  });
}

function valoresValidos(entrada: Partial<Record<Parametro, number | null>>) {
  const r = validarValores(entrada);
  if ("error" in r) throw new DatosInvalidos(r.error);
  return r.valores;
}

/** null en un parámetro = heredar de la organización. */
export async function actualizarConfiguracionSede(db: Database, actorId: string, organizacionId: string, sedeId: string, entrada: Partial<Record<Parametro, number | null>>) {
  const valores = valoresValidos(entrada);
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:administrar");
    await tx.configuracionSede.upsert({ where: { sedeId }, create: { organizacionId, sedeId, ...valores }, update: valores });
    await auditar(tx, organizacionId, actorId, "configuracion.sede", "Sede", sedeId, valores);
  });
}

export async function actualizarConfiguracionOrganizacion(db: Database, actorId: string, organizacionId: string, entrada: Partial<Record<Parametro, number | null>>) {
  const valores = valoresValidos(entrada);
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    const actor = await asignacionesActor(tx, actorId, organizacionId);
    if (!actor.some(a => tienePermiso(a, "organizacion:configurar"))) throw new AccesoDenegado();
    await tx.configuracionOrganizacion.upsert({ where: { organizacionId }, create: { organizacionId, ...valores }, update: valores });
    await auditar(tx, organizacionId, actorId, "configuracion.organizacion", "Organizacion", organizacionId, valores);
  });
}

function exigirTipo(proveedor: string, ambiente: string): asserts proveedor is Proveedor {
  if (!PROVEEDORES.includes(proveedor as Proveedor) || !AMBIENTES.includes(ambiente as Ambiente)) throw new DatosInvalidos("Proveedor o ambiente inválido");
}

/** Estado de credenciales de la sede: datos públicos y pista. Los secretos nunca salen de este módulo. */
export async function listarCredenciales(db: Database, actorId: string, organizacionId: string, sedeId: string, llavero?: Llavero) {
  await exigirSobreSede(db, actorId, organizacionId, sedeId, "sede:credenciales");
  const activa = (() => { try { return (llavero ?? llaveroEntorno()).activa; } catch { return null; } })();
  const filas = await db.credencialProveedor.findMany({ where: { organizacionId, sedeId }, orderBy: [{ proveedor: "asc" }, { ambiente: "asc" }] });
  return filas.map(f => ({
    proveedor: f.proveedor, ambiente: f.ambiente, publicos: f.publicos as Record<string, string>, pista: f.pista,
    actualizadaEn: f.updatedAt, tokenVenceEn: f.tokenVenceEn, requiereRecifrado: activa !== null && versionDe(f.secretoCifrado) !== activa,
  }));
}

/** Para acciones que empiezan fuera de este módulo (p. ej. ir a autorizar a Mercado Pago). Se vuelve a exigir al guardar. */
export async function exigirGestionCredenciales(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  await exigirSobreSede(db, actorId, organizacionId, sedeId, "sede:credenciales");
}

/** Alta o reemplazo completo (todos los secretos se reescriben: no hay lectura para «editar»). */
export async function guardarCredencial(db: Database, actorId: string, organizacionId: string, sedeId: string, proveedor: string, ambiente: string, entrada: Record<string, string>, llavero: Llavero = llaveroEntorno()) {
  exigirTipo(proveedor, ambiente);
  const validado = validarCredencial(proveedor, entrada);
  if ("error" in validado) throw new DatosInvalidos(validado.error);
  const secretoCifrado = cifrar(llavero, JSON.stringify(validado.secretos), contexto(sedeId, proveedor, ambiente as Ambiente));
  const principal = Object.values(validado.secretos)[0]!;
  const datos = { cuentaExterna: validado.cuentaExterna, publicos: validado.publicos, secretoCifrado, pista: pista(principal), actualizadoPor: actorId };
  try {
    await db.$transaction(async tx => {
      await bloquearOrganizacion(tx, organizacionId);
      await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:credenciales");
      await tx.credencialProveedor.upsert({
        where: { sedeId_proveedor_ambiente: { sedeId, proveedor, ambiente: ambiente as Ambiente } },
        create: { organizacionId, sedeId, proveedor, ambiente: ambiente as Ambiente, ...datos },
        update: datos,
      });
      await auditar(tx, organizacionId, actorId, "credencial.guardar", "Sede", sedeId, { proveedor, ambiente, publicos: validado.publicos });
    });
  } catch (e) {
    // Solo hay dos únicos: (sede, proveedor, ambiente) se resuelve con upsert; el otro es la cuenta externa.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new DatosInvalidos("Esa cuenta del proveedor ya está vinculada a otra sede");
    throw e;
  }
}

export async function eliminarCredencial(db: Database, actorId: string, organizacionId: string, sedeId: string, proveedor: string, ambiente: string) {
  exigirTipo(proveedor, ambiente);
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:credenciales");
    const { count } = await tx.credencialProveedor.deleteMany({ where: { organizacionId, sedeId, proveedor, ambiente: ambiente as Ambiente } });
    if (count) await auditar(tx, organizacionId, actorId, "credencial.eliminar", "Sede", sedeId, { proveedor, ambiente });
  });
}

/**
 * Solo para adaptadores de integración en servidor (worker/webhooks). No tiene actor: nunca llamarla
 * con parámetros de un formulario ni devolver su resultado al navegador.
 */
export async function leerCredencial(db: Database, sedeId: string, proveedor: Proveedor, ambiente: Ambiente, llavero: Llavero = llaveroEntorno()) {
  const fila = await db.credencialProveedor.findUnique({ where: { sedeId_proveedor_ambiente: { sedeId, proveedor, ambiente } } });
  if (!fila) return null;
  const secretos = JSON.parse(descifrar(llavero, fila.secretoCifrado, contexto(sedeId, proveedor, ambiente))) as Record<string, string>;
  return { publicos: fila.publicos as Record<string, string>, secretos };
}

// ─── Mercado Pago por OAuth ───────────────────────────────────────────────────

/** Tokens de una cuenta autorizada (los arma @nailnet/integrations/mercadopago). */
export type TokensOAuth = { accessToken: string; refreshToken: string; publicKey: string | null; cuentaId: string; expiraEn: Date };
/** Pide tokens nuevos con el refresh token. Se inyecta: las pruebas usan uno falso. */
export type RenovadorTokens = (refreshToken: string) => Promise<TokensOAuth>;
/** Los tokens de Mercado Pago duran 180 días; se renuevan cuando les quedan menos de 30. */
export const MARGEN_RENOVACION_MS = 30 * 86_400_000;

function filaOAuth(sedeId: string, ambiente: Ambiente, t: TokensOAuth, llavero: Llavero) {
  return {
    cuentaExterna: t.cuentaId,
    publicos: { cuentaId: t.cuentaId, ...(t.publicKey ? { publicKey: t.publicKey } : {}) },
    secretoCifrado: cifrar(llavero, JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken }), contexto(sedeId, "MERCADO_PAGO", ambiente)),
    pista: pista(t.accessToken), tokenVenceEn: t.expiraEn,
  };
}

/**
 * Guarda la cuenta que la sede acaba de autorizar en Mercado Pago (callback de OAuth). Vuelve a exigir
 * el permiso dentro de la transacción: entre el inicio y el regreso pudo haber cambiado.
 */
export async function vincularMercadoPago(db: Database, actorId: string, organizacionId: string, sedeId: string, ambiente: string, tokens: TokensOAuth, llavero: Llavero = llaveroEntorno()) {
  exigirTipo("MERCADO_PAGO", ambiente);
  if (!/^\d{3,20}$/.test(tokens.cuentaId)) throw new DatosInvalidos("Mercado Pago devolvió una cuenta inválida");
  const datos = { ...filaOAuth(sedeId, ambiente as Ambiente, tokens, llavero), actualizadoPor: actorId };
  try {
    await db.$transaction(async tx => {
      await bloquearOrganizacion(tx, organizacionId);
      await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:credenciales");
      await tx.credencialProveedor.upsert({
        where: { sedeId_proveedor_ambiente: { sedeId, proveedor: "MERCADO_PAGO", ambiente: ambiente as Ambiente } },
        create: { organizacionId, sedeId, proveedor: "MERCADO_PAGO", ambiente: ambiente as Ambiente, ...datos },
        update: datos,
      });
      await auditar(tx, organizacionId, actorId, "credencial.vincular", "Sede", sedeId, { proveedor: "MERCADO_PAGO", ambiente, publicos: datos.publicos });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new DatosInvalidos("Esa cuenta de Mercado Pago ya está vinculada a otra sede");
    throw e;
  }
}

/** Si la sede tiene una cuenta de Mercado Pago vinculada en el ambiente, sin descifrar nada (webhook). */
export async function tieneCuentaMercadoPago(db: Database, sedeId: string, ambiente: Ambiente) {
  return (await db.credencialProveedor.count({ where: { sedeId, proveedor: "MERCADO_PAGO", ambiente } })) > 0;
}

type Vigente = { accessToken: string; cuentaId: string | null };
const porVencer = (venceEn: Date | null, ahora: Date) => venceEn !== null && venceEn.getTime() - ahora.getTime() < MARGEN_RENOVACION_MS;

/**
 * Renueva bajo lock de la fila: el refresh token es de un solo uso y lo pueden intentar a la vez el
 * worker, el webhook y el portal. Quien llega segundo encuentra la fila ya renovada y no llama a la API.
 */
async function renovarCredencial(db: Database, id: string, renovar: RenovadorTokens, ahora: Date, llavero: Llavero): Promise<Vigente | null> {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS ok FROM "CredencialProveedor" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const f = await tx.credencialProveedor.findUnique({ where: { id } });
    if (!f) return null;
    const ambiente = f.ambiente as Ambiente;
    const s = JSON.parse(descifrar(llavero, f.secretoCifrado, contexto(f.sedeId, "MERCADO_PAGO", ambiente))) as Record<string, string>;
    const cuentaId = (f.publicos as Record<string, string>).cuentaId ?? null;
    if (!porVencer(f.tokenVenceEn, ahora) || !s.refreshToken) return { accessToken: s.accessToken!, cuentaId };
    const t = await renovar(s.refreshToken);
    // Nunca reemplazar la cuenta receptora de la sede en silencio.
    if (cuentaId && t.cuentaId !== cuentaId) throw new Error("La renovación devolvió otra cuenta de Mercado Pago");
    await tx.credencialProveedor.update({ where: { id }, data: filaOAuth(f.sedeId, ambiente, t, llavero) });
    return { accessToken: t.accessToken, cuentaId: t.cuentaId };
  }, { timeout: 30_000 });
}

/**
 * Access token vigente de la cuenta de Mercado Pago de la sede, renovado si está por vencer. Mismas
 * reglas que leerCredencial: solo servidor, nunca con datos de un formulario. Si la renovación falla
 * pero el token todavía sirve, se usa igual: un problema de renovación no frena un cobro.
 */
export async function tokenMercadoPago(db: Database, sedeId: string, ambiente: Ambiente, renovar: RenovadorTokens | null, ahora = new Date(), llavero: Llavero = llaveroEntorno()): Promise<Vigente | null> {
  const fila = await db.credencialProveedor.findUnique({ where: { sedeId_proveedor_ambiente: { sedeId, proveedor: "MERCADO_PAGO", ambiente } } });
  if (!fila) return null;
  const actual = (): Vigente => ({ accessToken: (JSON.parse(descifrar(llavero, fila.secretoCifrado, contexto(sedeId, "MERCADO_PAGO", ambiente))) as Record<string, string>).accessToken!, cuentaId: (fila.publicos as Record<string, string>).cuentaId ?? null });
  if (!renovar || !porVencer(fila.tokenVenceEn, ahora)) return actual();
  try {
    return await renovarCredencial(db, fila.id, renovar, ahora, llavero);
  } catch (e) {
    if (fila.tokenVenceEn! > ahora) { console.error("No se pudo renovar el token de Mercado Pago", e instanceof Error ? e.message : e); return actual(); }
    throw e;
  }
}

/** Tarea del worker: renueva las cuentas que entran en el margen, aunque no se esté cobrando nada. */
export async function renovarTokensPorVencer(db: Database, renovar: RenovadorTokens, ahora = new Date(), llavero: Llavero = llaveroEntorno()) {
  const filas = await db.credencialProveedor.findMany({ where: { proveedor: "MERCADO_PAGO", tokenVenceEn: { lt: new Date(ahora.getTime() + MARGEN_RENOVACION_MS) } }, select: { id: true } });
  let renovadas = 0, fallidas = 0;
  for (const { id } of filas) {
    try { await renovarCredencial(db, id, renovar, ahora, llavero); renovadas++; }
    catch (e) { fallidas++; console.error("No se pudo renovar el token de Mercado Pago", id, e instanceof Error ? e.message : e); }
  }
  return { renovadas, fallidas };
}

/**
 * Rotación: reescribe con la versión activa todo lo cifrado con versiones anteriores. Idempotente.
 * `organizacionId` la acota a una organización (los tests comparten la base con otros llaveros).
 */
export async function recifrarCredenciales(db: Database, llavero: Llavero = llaveroEntorno(), organizacionId?: string) {
  const filas = await db.credencialProveedor.findMany({ where: { organizacionId, NOT: { secretoCifrado: { startsWith: `gcm.${llavero.activa}.` } } } });
  for (const f of filas) {
    const ctx = contexto(f.sedeId, f.proveedor, f.ambiente);
    const nuevo = cifrar(llavero, descifrar(llavero, f.secretoCifrado, ctx), ctx);
    // Condicional: si alguien la reemplazó mientras tanto, no se pisa el valor nuevo.
    await db.credencialProveedor.updateMany({ where: { id: f.id, secretoCifrado: f.secretoCifrado }, data: { secretoCifrado: nuevo } });
  }
  return filas.length;
}

// ─── Identidad fiscal (D8) ────────────────────────────────────────────────────

/**
 * Emisor y punto de venta de la sede por ambiente. `emisores` son los CUIT que el actor puede
 * reutilizar: los que ya usan sedes que administra (todos, para el master). No se listan los de otros franquiciados.
 */
export async function configuracionFiscal(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  const { actor, franquiciadoDe } = await exigirSobreSede(db, actorId, organizacionId, sedeId, "sede:leer");
  const puedeEditar = permitido(actor, "sede:credenciales", sedeId, franquiciadoDe);
  const filas = await db.configuracionFiscalSede.findMany({ where: { organizacionId, sedeId }, include: { emisorFiscal: { select: { cuit: true, razonSocial: true } } } });
  let emisores: { cuit: string; razonSocial: string }[] = [];
  if (puedeEditar) {
    const organizacional = actor.some(a => tienePermiso(a, "sede:credenciales") && a.alcance === "ORGANIZACION");
    const sedes = (await db.sede.findMany({ where: { organizacionId }, select: { id: true } })).map(s => s.id).filter(id => permitido(actor, "sede:credenciales", id, franquiciadoDe));
    emisores = await db.emisorFiscal.findMany({
      where: { organizacionId, ...(organizacional ? {} : { configuraciones: { some: { sedeId: { in: sedes } } } }) },
      select: { cuit: true, razonSocial: true }, orderBy: { razonSocial: "asc" },
    });
  }
  const porAmbiente = Object.fromEntries(AMBIENTES.map(a => {
    const f = filas.find(x => x.ambiente === a);
    return [a, f ? { cuit: f.emisorFiscal.cuit, razonSocial: f.emisorFiscal.razonSocial, puntoVenta: f.puntoVenta } : null];
  })) as Record<Ambiente, { cuit: string; razonSocial: string; puntoVenta: number } | null>;
  return { puedeEditar, porAmbiente, emisores };
}

/**
 * Asigna emisor y punto de venta a la sede en un ambiente. El emisor se busca por CUIT dentro de la
 * organización y se crea si no existe. Su razón social es compartida por todas las sedes que lo usan:
 * vacía = conservar la registrada; solo el master puede cambiarla y para el resto una distinta es un error.
 */
export async function guardarConfiguracionFiscal(db: Database, actorId: string, organizacionId: string, sedeId: string, ambiente: string, entrada: { cuit: string; razonSocial: string; puntoVenta: number }) {
  if (!AMBIENTES.includes(ambiente as Ambiente)) throw new DatosInvalidos("Ambiente inválido");
  const cuit = normalizarCuit(entrada.cuit);
  if (!cuit) throw new DatosInvalidos("CUIT inválido");
  const pedida = entrada.razonSocial.normalize("NFC").trim().replace(/\s+/g, " ");
  if (pedida.length > 200) throw new DatosInvalidos("Razón social inválida");
  if (!puntoVentaValido(entrada.puntoVenta)) throw new DatosInvalidos("El punto de venta es un número entre 1 y 99999");
  try {
    await db.$transaction(async tx => {
      await bloquearOrganizacion(tx, organizacionId);
      const { actor } = await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:credenciales");
      let emisor = await tx.emisorFiscal.findUnique({ where: { organizacionId_cuit: { organizacionId, cuit } } });
      const razonSocial = pedida || emisor?.razonSocial;
      if (!razonSocial) throw new DatosInvalidos("Indicá la razón social del CUIT");
      if (!emisor) {
        emisor = await tx.emisorFiscal.create({ data: { organizacionId, cuit, razonSocial } });
        await auditar(tx, organizacionId, actorId, "fiscal.emisor.crear", "EmisorFiscal", emisor.id, { cuit, razonSocial });
      } else if (emisor.razonSocial !== razonSocial) {
        if (!actor.some(a => tienePermiso(a, "organizacion:configurar"))) throw new DatosInvalidos(`Ese CUIT ya está registrado como «${emisor.razonSocial}»`);
        await tx.emisorFiscal.update({ where: { id: emisor.id }, data: { razonSocial } });
        await auditar(tx, organizacionId, actorId, "fiscal.emisor.renombrar", "EmisorFiscal", emisor.id, { razonSocial });
      }
      const datos = { emisorFiscalId: emisor.id, puntoVenta: entrada.puntoVenta };
      await tx.configuracionFiscalSede.upsert({
        where: { organizacionId_sedeId_ambiente: { organizacionId, sedeId, ambiente: ambiente as Ambiente } },
        create: { organizacionId, sedeId, ambiente: ambiente as Ambiente, ...datos }, update: datos,
      });
      await auditar(tx, organizacionId, actorId, "fiscal.sede.guardar", "Sede", sedeId, { ambiente, cuit, puntoVenta: entrada.puntoVenta });
    });
  } catch (e) {
    // El único conflicto posible es (emisor, ambiente, punto de venta): el emisor se resuelve bajo el lock.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new DatosInvalidos("Ese punto de venta ya lo usa otra sede con el mismo CUIT");
    throw e;
  }
}

export async function eliminarConfiguracionFiscal(db: Database, actorId: string, organizacionId: string, sedeId: string, ambiente: string) {
  if (!AMBIENTES.includes(ambiente as Ambiente)) throw new DatosInvalidos("Ambiente inválido");
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:credenciales");
    const { count } = await tx.configuracionFiscalSede.deleteMany({ where: { organizacionId, sedeId, ambiente: ambiente as Ambiente } });
    if (count) await auditar(tx, organizacionId, actorId, "fiscal.sede.eliminar", "Sede", sedeId, { ambiente });
  });
}

// ─── Facturación automática (doc 36) ──────────────────────────────────────────

/**
 * Enciende o apaga la factura automática de los cobros por Mercado Pago de la sede. Con el mismo permiso que las
 * credenciales y los datos fiscales. Apagarla no impide facturar a mano.
 */
export async function guardarFacturaAutomatica(db: Database, actorId: string, organizacionId: string, sedeId: string, activa: boolean) {
  await db.$transaction(async tx => {
    await exigirSobreSede(tx, actorId, organizacionId, sedeId, "sede:credenciales");
    await tx.configuracionSede.upsert({ where: { sedeId }, create: { organizacionId, sedeId, facturaAutomaticaMp: activa }, update: { facturaAutomaticaMp: activa } });
    await auditar(tx, organizacionId, actorId, "configuracion.facturaAutomatica", "Sede", sedeId, { activa });
  });
}

/** Credencial de Facturante tal como la necesita el cliente (doc 36). */
export type CredencialPrueba = { ambiente: Ambiente; usuario: string; password: string; companyId: number; subsidiaryId: number };

/**
 * Prueba la cuenta de Facturante de la sede: autentica y lee su punto de venta (`probar` lo hace el cliente de
 * integraciones). Devuelve los libros que puede emitir, para ver si incluye Factura C. Nunca devuelve secretos.
 */
export async function probarCredencialFacturante(db: Database, actorId: string, organizacionId: string, sedeId: string, ambiente: string, probar: (credencial: CredencialPrueba, posId: number) => Promise<{ libros: string[] }>) {
  if (!AMBIENTES.includes(ambiente as Ambiente)) throw new DatosInvalidos("Ambiente inválido");
  await exigirSobreSede(db, actorId, organizacionId, sedeId, "sede:credenciales");
  const c = await leerCredencial(db, sedeId, "FACTURANTE", ambiente as Ambiente);
  if (!c) throw new DatosInvalidos("La sede no tiene credencial de Facturante en ese ambiente");
  const posId = Number(c.publicos.posId);
  if (!Number.isInteger(posId) || posId <= 0) throw new DatosInvalidos("Falta el ID del punto de venta en Facturante: volvé a cargar la credencial");
  return probar({ ambiente: ambiente as Ambiente, usuario: c.secretos.usuario ?? "", password: c.secretos.password ?? "", companyId: Number(c.publicos.companyId), subsidiaryId: Number(c.publicos.subsidiaryId) }, posId);
}

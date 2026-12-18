import { createHash, randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { generarToken, hashToken } from "@nailnet/domain/credenciales";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { asignacionesActor, auditar, exigirIds } from "./access.ts";
import { DemasiadosIntentos } from "./auth.ts";

// Conector MCP (D24, doc 38): el backoffice es servidor de autorización OAuth 2.1. Solo Claude y ChatGPT
// pueden registrarse (redirect URIs fijas), PKCE S256 es obligatorio y los tokens son opacos: se guarda el
// SHA-256, nunca el valor. Cada request al MCP relee token, usuario y membresía, sin caché.

const MINUTO = 60_000;
export const POLITICA_OAUTH = {
  codigoMs: 60_000,
  accesoMs: 60 * MINUTO,
  renovacionMs: 30 * 24 * 60 * MINUTO,
  ventanaTokenMs: 15 * MINUTO,
  maxFallosTokenPorIp: 30,
  maxFallosTokenPorCliente: 20,
  ventanaRegistroMs: 60 * MINUTO,
  maxRegistrosPorIp: 10,
  maxRegistros: 200,
} as const;

/** Redirect URIs de Claude (claude.ai, app de escritorio y celular). */
export const REDIRECTS_CLAUDE: readonly string[] = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];
/**
 * Redirect URI fija de ChatGPT. La usa porque el servidor declara RFC 9207 (`iss` en cada respuesta de
 * autorización); si no, usaría una por conector: `https://chatgpt.com/connector/oauth/{callback_id}`.
 */
export const REDIRECT_CHATGPT = "https://chatgpt.com/connector_platform_oauth_redirect";
const REDIRECT_CHATGPT_POR_CONECTOR = /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/;
const MAX_REDIRECTS = 4;

/**
 * Las únicas redirect URIs aceptadas: así ningún otro cliente puede pedir tokens. Son todas de Claude o de
 * ChatGPT, que entregan el código solo a la sesión que inició la conexión; PKCE ata el canje a ella.
 */
export function redirectPermitida(uri: unknown): uri is string {
  return typeof uri === "string" && (REDIRECTS_CLAUDE.includes(uri) || uri === REDIRECT_CHATGPT || REDIRECT_CHATGPT_POR_CONECTOR.test(uri));
}

/**
 * Qué asistente pide acceso, según adónde vuelve el código. Para los textos de /conectar sirve esto y no
 * client_name, que lo elige quien registra el cliente.
 */
export const asistenteDeRedirect = (uri: string) => REDIRECTS_CLAUDE.includes(uri) ? "Claude" : "ChatGPT";

/** Nombre del cliente cuando no manda client_name: sale de sus redirect URIs. */
const nombrePorDefecto = (uris: string[]) => uris.every(u => REDIRECTS_CLAUDE.includes(u)) ? "Claude" : uris.some(u => REDIRECTS_CLAUDE.includes(u)) ? "Asistente" : "ChatGPT";

type CodigoError = "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type" | "invalid_redirect_uri" | "invalid_client_metadata";
/** Error con el código de RFC 6749 / 7591 que viaja al cliente. El mensaje no revela por qué falló un canje. */
export class ErrorOAuth extends Error {
  constructor(readonly codigo: CodigoError, mensaje: string) { super(mensaje); this.name = "ErrorOAuth"; }
}

const FORMATO_TOKEN = /^[A-Za-z0-9_-]{43}$/;
// RFC 7636: el challenge S256 es base64url de 32 bytes; el verifier, 43 a 128 caracteres no reservados.
const FORMATO_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const FORMATO_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function bloquear(tx: Prisma.TransactionClient, clave: string) {
  await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${clave}, 0))) AS l`;
}

// ── Registro dinámico (RFC 7591) ─────────────────────────────────────────────

export type ClienteRegistrado = {
  client_id: string; client_name: string; redirect_uris: string[]; client_id_issued_at: number;
  grant_types: string[]; response_types: string[]; token_endpoint_auth_method: "none";
};

/**
 * Registra un cliente público. Cada intento cuenta para el límite (por IP y global), sea válido o no: el
 * endpoint es anónimo y no debe servir para llenar la base.
 */
export async function registrarCliente(db: Database, entrada: { metadatos: unknown; ip?: string | null }): Promise<ClienteRegistrado> {
  const ip = entrada.ip?.slice(0, 64) || null;
  const m = (entrada.metadatos && typeof entrada.metadatos === "object" ? entrada.metadatos : {}) as Record<string, unknown>;
  const resultado = await db.$transaction(async (tx): Promise<ClienteRegistrado | Error> => {
    await bloquear(tx, "oauth-registro");
    const desde = new Date(Date.now() - POLITICA_OAUTH.ventanaRegistroMs);
    const total = await tx.intentoAcceso.count({ where: { tipo: "OAUTH_REGISTRO", createdAt: { gte: desde } } });
    const porIp = ip ? await tx.intentoAcceso.count({ where: { tipo: "OAUTH_REGISTRO", ip, createdAt: { gte: desde } } }) : 0;
    if (total >= POLITICA_OAUTH.maxRegistros || porIp >= POLITICA_OAUTH.maxRegistrosPorIp) return new DemasiadosIntentos();

    const uris = m.redirect_uris;
    const valido = Array.isArray(uris) && uris.length > 0 && uris.length <= MAX_REDIRECTS && uris.every(redirectPermitida);
    await tx.intentoAcceso.create({ data: { tipo: "OAUTH_REGISTRO", email: "", ip, exitoso: valido } });
    if (!valido) return new ErrorOAuth("invalid_redirect_uri", "Solo se aceptan las redirect URIs de Claude y de ChatGPT");
    const nombre = typeof m.client_name === "string" ? m.client_name.normalize("NFC").trim().replace(/\s+/g, " ").slice(0, 120) : "";
    const cliente = await tx.clienteOAuth.create({ data: { nombre: nombre || nombrePorDefecto(uris), redirectUris: [...new Set(uris as string[])] } });
    return {
      client_id: cliente.id, client_name: cliente.nombre, redirect_uris: cliente.redirectUris,
      client_id_issued_at: Math.floor(cliente.createdAt.getTime() / 1000),
      // Siempre cliente público: aunque pida otro método, no se emite secreto (RFC 7591 §3.2.1).
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
    };
  });
  // El intento se confirma antes de lanzar el error; si no, el rollback borraría el registro.
  if (resultado instanceof Error) throw resultado;
  return resultado;
}

// ── Autorización (/conectar) ─────────────────────────────────────────────────

export type SolicitudAutorizacion = { cliente: { id: string; nombre: string }; redirectUri: string; codeChallenge: string; state: string | null };
export type RevisionSolicitud =
  | { ok: true; solicitud: SolicitudAutorizacion }
  // Sin cliente o redirect URI válidos no se redirige a ningún lado (RFC 6749 §4.1.2.1): se muestra el error.
  | { ok: false; error: string; redirigir?: undefined }
  | { ok: false; error: string; redirigir: string };

/**
 * Valida los parámetros de la pantalla de autorización. No mira la sesión: eso lo hace la pantalla.
 * emisor es el `issuer` de la metadata: viaja como `iss` en los errores que vuelven al cliente (RFC 9207).
 */
export async function revisarSolicitud(db: Database, p: Record<string, string | undefined>, emisor: string): Promise<RevisionSolicitud> {
  const clientId = p.client_id ?? "";
  const cliente = UUID.test(clientId) ? await db.clienteOAuth.findUnique({ where: { id: clientId }, select: { id: true, nombre: true, redirectUris: true } }) : null;
  if (!cliente) return { ok: false, error: "La aplicación que pide acceso no está registrada." };
  const redirectUri = p.redirect_uri ?? (cliente.redirectUris.length === 1 ? cliente.redirectUris[0]! : "");
  if (!cliente.redirectUris.includes(redirectUri) || !redirectPermitida(redirectUri)) return { ok: false, error: "La dirección de regreso no es válida." };
  const state = p.state?.slice(0, 500) || null;
  const volver = (error: string, descripcion: string) => ({ ok: false as const, error: descripcion, redirigir: respuestaAutorizacion(redirectUri, { error, error_description: descripcion, state, iss: emisor }) });
  if (p.response_type !== "code") return volver("unsupported_response_type", "Solo se admite response_type=code");
  if (p.code_challenge_method !== "S256" || !FORMATO_CHALLENGE.test(p.code_challenge ?? "")) return volver("invalid_request", "PKCE S256 es obligatorio");
  return { ok: true, solicitud: { cliente: { id: cliente.id, nombre: cliente.nombre }, redirectUri, codeChallenge: p.code_challenge!, state } };
}

/** URL de regreso al cliente con el código o el error. Toda respuesta lleva `iss` (RFC 9207 §2). */
export function respuestaAutorizacion(redirectUri: string, params: Record<string, string | null | undefined>) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * Emite el código para la organización elegida. usuarioId sale de la sesión del panel; una organización
 * en la que no tiene membresía vigente da AccesoDenegado.
 */
export async function emitirCodigo(db: Database, entrada: { usuarioId: string; organizacionId: string; solicitud: SolicitudAutorizacion }) {
  const { usuarioId, organizacionId, solicitud } = entrada;
  exigirIds(usuarioId, organizacionId);
  return db.$transaction(async tx => {
    await asignacionesActor(tx, usuarioId, organizacionId);
    const { token, hash } = generarToken();
    const ahora = new Date();
    await tx.codigoOAuth.create({ data: {
      codigoHash: hash, usuarioId, organizacionId, clienteId: solicitud.cliente.id, codeChallenge: solicitud.codeChallenge,
      redirectUri: solicitud.redirectUri, createdAt: ahora, expiraEn: new Date(ahora.getTime() + POLITICA_OAUTH.codigoMs),
    } });
    await auditar(tx, organizacionId, usuarioId, "mcp.conectar", "ClienteOAuth", solicitud.cliente.id, { cliente: solicitud.cliente.nombre });
    return token;
  });
}

// ── Token (/oauth/token) ─────────────────────────────────────────────────────

export type RespuestaToken = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string };
type Titular = { usuarioId: string; organizacionId: string; clienteId: string };

async function emitirPar(tx: Prisma.TransactionClient, t: Titular, familia: string, ahora: Date): Promise<RespuestaToken> {
  const acceso = generarToken();
  const renovacion = generarToken();
  await tx.tokenOAuth.createMany({ data: [
    { ...t, familia, tipo: "ACCESO", tokenHash: acceso.hash, createdAt: ahora, expiraEn: new Date(ahora.getTime() + POLITICA_OAUTH.accesoMs) },
    { ...t, familia, tipo: "RENOVACION", tokenHash: renovacion.hash, createdAt: ahora, expiraEn: new Date(ahora.getTime() + POLITICA_OAUTH.renovacionMs) },
  ] });
  return { access_token: acceso.token, token_type: "Bearer", expires_in: POLITICA_OAUTH.accesoMs / 1000, refresh_token: renovacion.token };
}

type Cliente = Database | Prisma.TransactionClient;

async function revocarFamilia(tx: Cliente, familia: string, ahora: Date) {
  return (await tx.tokenOAuth.updateMany({ where: { familia, revocadoEn: null }, data: { revocadoEn: ahora } })).count;
}

async function vigente(tx: Cliente, usuarioId: string, organizacionId: string) {
  try { await asignacionesActor(tx, usuarioId, organizacionId); return true; }
  catch (e) { if (e instanceof AccesoDenegado) return false; throw e; }
}

const sinDetalle = () => new ErrorOAuth("invalid_grant", "El código o el token no es válido");

/**
 * Corre un canje con límite de intentos fallidos por IP y por cliente. Los efectos de un canje fallido
 * (código consumido, familia revocada) se confirman junto con el intento.
 */
async function conLimite(db: Database, entrada: { clientId: string; ip?: string | null }, fn: (tx: Prisma.TransactionClient, ahora: Date) => Promise<RespuestaToken | ErrorOAuth>) {
  const ip = entrada.ip?.slice(0, 64) || null;
  const clientId = entrada.clientId.slice(0, 64);
  const resultado = await db.$transaction(async (tx): Promise<RespuestaToken | Error> => {
    await bloquear(tx, `oauth-token:${ip ?? clientId}`);
    const ahora = new Date();
    const desde = new Date(ahora.getTime() - POLITICA_OAUTH.ventanaTokenMs);
    // email guarda el client_id: es la clave del límite, como el email en el login.
    const porCliente = await tx.intentoAcceso.count({ where: { tipo: "OAUTH_TOKEN", email: clientId, exitoso: false, createdAt: { gte: desde } } });
    const porIp = ip ? await tx.intentoAcceso.count({ where: { tipo: "OAUTH_TOKEN", ip, exitoso: false, createdAt: { gte: desde } } }) : 0;
    if (porCliente >= POLITICA_OAUTH.maxFallosTokenPorCliente || porIp >= POLITICA_OAUTH.maxFallosTokenPorIp) return new DemasiadosIntentos();
    const r = UUID.test(clientId) ? await fn(tx, ahora) : new ErrorOAuth("invalid_client", "Cliente desconocido");
    if (r instanceof ErrorOAuth) await tx.intentoAcceso.create({ data: { tipo: "OAUTH_TOKEN", email: clientId, ip, exitoso: false } });
    return r;
  }, { timeout: 15_000 });
  if (resultado instanceof Error) throw resultado;
  return resultado;
}

/** grant_type=authorization_code. El código se consume aunque el canje falle: es de un solo uso. */
export async function canjearCodigo(db: Database, entrada: { clientId: string; code: string; codeVerifier: string; redirectUri?: string; ip?: string | null }) {
  return conLimite(db, entrada, async (tx, ahora) => {
    if (!FORMATO_TOKEN.test(entrada.code)) return sinDetalle();
    const codigo = await tx.codigoOAuth.findUnique({ where: { codigoHash: hashToken(entrada.code) } });
    if (!codigo || codigo.clienteId !== entrada.clientId) return sinDetalle();
    if (codigo.usadoEn) {
      // RFC 6749 §4.1.2: un código presentado dos veces revoca lo que se emitió con él.
      if (codigo.familia) await revocarFamilia(tx, codigo.familia, ahora);
      return sinDetalle();
    }
    if ((await tx.codigoOAuth.updateMany({ where: { id: codigo.id, usadoEn: null }, data: { usadoEn: ahora } })).count !== 1) return sinDetalle();
    if (codigo.expiraEn <= ahora) return sinDetalle();
    if (entrada.redirectUri !== undefined && entrada.redirectUri !== codigo.redirectUri) return sinDetalle();
    if (!FORMATO_VERIFIER.test(entrada.codeVerifier) || createHash("sha256").update(entrada.codeVerifier, "ascii").digest("base64url") !== codigo.codeChallenge) return sinDetalle();
    if (!await vigente(tx, codigo.usuarioId, codigo.organizacionId)) return sinDetalle();
    const familia = randomUUID();
    await tx.codigoOAuth.update({ where: { id: codigo.id }, data: { familia } });
    return emitirPar(tx, { usuarioId: codigo.usuarioId, organizacionId: codigo.organizacionId, clienteId: codigo.clienteId }, familia, ahora);
  });
}

/**
 * grant_type=refresh_token, con rotación: cada renovación se usa una vez y devuelve un par nuevo de la
 * misma familia. Presentar una ya usada revoca toda la familia (alguien copió el token).
 */
export async function renovarToken(db: Database, entrada: { clientId: string; refreshToken: string; ip?: string | null }) {
  return conLimite(db, entrada, async (tx, ahora) => {
    if (!FORMATO_TOKEN.test(entrada.refreshToken)) return sinDetalle();
    const t = await tx.tokenOAuth.findUnique({ where: { tokenHash: hashToken(entrada.refreshToken) } });
    if (!t || t.tipo !== "RENOVACION" || t.clienteId !== entrada.clientId || t.revocadoEn) return sinDetalle();
    if (t.usadoEn || (await tx.tokenOAuth.updateMany({ where: { id: t.id, usadoEn: null, revocadoEn: null }, data: { usadoEn: ahora } })).count !== 1) {
      await revocarFamilia(tx, t.familia, ahora);
      return sinDetalle();
    }
    if (t.expiraEn <= ahora) return sinDetalle();
    if (!await vigente(tx, t.usuarioId, t.organizacionId)) {
      await revocarFamilia(tx, t.familia, ahora);
      return sinDetalle();
    }
    return emitirPar(tx, { usuarioId: t.usuarioId, organizacionId: t.organizacionId, clienteId: t.clienteId }, t.familia, ahora);
  });
}

// ── Revocación (RFC 7009) ────────────────────────────────────────────────────

/**
 * Revoca la conexión entera a la que pertenece el token (acceso o renovación). Un token desconocido o de
 * otro cliente no hace nada: el endpoint responde igual en todos los casos.
 */
export async function revocarToken(db: Database, entrada: { token: string; clientId?: string }) {
  if (!FORMATO_TOKEN.test(entrada.token)) return;
  await db.$transaction(async tx => {
    const t = await tx.tokenOAuth.findUnique({ where: { tokenHash: hashToken(entrada.token) }, select: { familia: true, clienteId: true, usuarioId: true, organizacionId: true } });
    if (!t || (entrada.clientId !== undefined && entrada.clientId !== t.clienteId)) return;
    if (await revocarFamilia(tx, t.familia, new Date())) await auditar(tx, t.organizacionId, t.usuarioId, "mcp.desconectar", "ClienteOAuth", t.clienteId, { familia: t.familia });
  });
}

// ── Validación en /api/mcp ───────────────────────────────────────────────────

export type AccesoMcp = { usuarioId: string; organizacionId: string; clienteId: string; familia: string };

/**
 * Relee token, usuario y membresía en cada request: revocar la conexión, desactivar al usuario o quitarle
 * la membresía corta en la siguiente llamada. Si la membresía ya no vale, la conexión queda revocada.
 */
export async function validarTokenAcceso(db: Database, token: string | null | undefined): Promise<AccesoMcp | null> {
  if (!token || !FORMATO_TOKEN.test(token)) return null;
  const ahora = new Date();
  const t = await db.tokenOAuth.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!t || t.tipo !== "ACCESO" || t.revocadoEn || t.expiraEn <= ahora) return null;
  if (!await vigente(db, t.usuarioId, t.organizacionId)) {
    await revocarFamilia(db, t.familia, ahora);
    return null;
  }
  // Una escritura por minuto como mucho: alcanza para mostrar el último uso en «Mi cuenta».
  if (!t.ultimoUso || ahora.getTime() - t.ultimoUso.getTime() > MINUTO) await db.tokenOAuth.update({ where: { id: t.id }, data: { ultimoUso: ahora } });
  return { usuarioId: t.usuarioId, organizacionId: t.organizacionId, clienteId: t.clienteId, familia: t.familia };
}

// ── «Mi cuenta» ──────────────────────────────────────────────────────────────

/** Conexiones vivas del usuario: una por familia con renovación vigente. */
export async function conexionesClaude(db: Database, usuarioId: string) {
  exigirIds(usuarioId);
  const vivas = await db.tokenOAuth.findMany({
    where: { usuarioId, tipo: "RENOVACION", usadoEn: null, revocadoEn: null, expiraEn: { gt: new Date() } },
    select: { familia: true, cliente: { select: { nombre: true } }, organizacion: { select: { nombre: true } } },
  });
  if (!vivas.length) return [];
  const resumen = await db.tokenOAuth.groupBy({ by: ["familia"], where: { familia: { in: vivas.map(v => v.familia) } }, _min: { createdAt: true }, _max: { ultimoUso: true } });
  const porFamilia = new Map(resumen.map(r => [r.familia, r]));
  return vivas.map(v => ({
    familia: v.familia, cliente: v.cliente.nombre, organizacion: v.organizacion.nombre,
    desde: porFamilia.get(v.familia)?._min.createdAt ?? null, ultimoUso: porFamilia.get(v.familia)?._max.ultimoUso ?? null,
  })).sort((a, b) => (b.desde?.getTime() ?? 0) - (a.desde?.getTime() ?? 0));
}

/** Corta una conexión propia. familia sale del formulario, pero solo se revocan tokens del usuario de la sesión. */
export async function revocarConexion(db: Database, usuarioId: string, familia: string) {
  exigirIds(usuarioId, familia);
  return db.$transaction(async tx => {
    const t = await tx.tokenOAuth.findFirst({ where: { usuarioId, familia }, select: { organizacionId: true, clienteId: true } });
    if (!t) return 0;
    const ahora = new Date();
    const n = (await tx.tokenOAuth.updateMany({ where: { usuarioId, familia, revocadoEn: null }, data: { revocadoEn: ahora } })).count;
    if (n) await auditar(tx, t.organizacionId, usuarioId, "mcp.desconectar", "ClienteOAuth", t.clienteId, { familia });
    return n;
  });
}


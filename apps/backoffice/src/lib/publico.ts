import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { ConfiguracionIncompleta } from "@nailnet/database/disponibilidad";
import { CodigoInvalido } from "@nailnet/database/cuenta-cliente";
import { ConflictoIdempotencia, LimiteExcedido } from "@nailnet/database/publico";
import { TurnoNoDisponible } from "@nailnet/database/reservas";
import type { ErrorPublico } from "@nailnet/contracts/publico";
import { ipDesdeCabeceras, origen as normalizarOrigen } from "./red";

// CORS acotado al portal. CORS no autoriza nada: cada operación valida igual en el servidor.
// Acepta el origen completo o solo el dominio (referencia de Railway a RAILWAY_PUBLIC_DOMAIN del portal).
const ORIGEN_PORTAL = normalizarOrigen(process.env.PORTAL_ORIGIN) ?? (process.env.NODE_ENV === "production" ? null : "http://localhost:5173");

export function cabeceras(request: Request, extra: Record<string, string> = {}): HeadersInit {
  const origen = request.headers.get("origin");
  return {
    "Cache-Control": "no-store",
    "Vary": "Origin",
    ...(origen && origen === ORIGEN_PORTAL ? {
      "Access-Control-Allow-Origin": origen,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      // sentry-trace y baggage: el portal une su traza con la del backoffice (doc 47).
      "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key, Authorization, sentry-trace, baggage",
      "Access-Control-Max-Age": "600",
    } : {}),
    ...extra,
  };
}
/** Origen del portal para los retornos desde Mercado Pago. Sin portal configurado no hay a dónde volver. */
export function urlPortal() {
  if (!ORIGEN_PORTAL) throw new Error("Falta PORTAL_ORIGIN");
  return ORIGEN_PORTAL;
}
/** Origen del portal si el pedido viene de ahí; null si no. */
export const portalDe = (request: Request) => (ORIGEN_PORTAL && request.headers.get("origin") === ORIGEN_PORTAL ? ORIGEN_PORTAL : null);
export const opciones = (request: Request) => new NextResponse(null, { status: 204, headers: cabeceras(request) });
export const json = (request: Request, cuerpo: unknown, status = 200, extra: Record<string, string> = {}) => NextResponse.json(cuerpo, { status, headers: cabeceras(request, extra) });

const error = (request: Request, status: number, codigo: ErrorPublico["error"]["codigo"], mensaje: string, extra: Record<string, string> = {}) => json(request, { error: { codigo, mensaje } } satisfies ErrorPublico, status, extra);

/** Traduce errores de dominio a códigos HTTP del contrato. Nunca filtra detalles internos. */
export function responderError(request: Request, e: unknown) {
  if (e instanceof AccesoDenegado) return error(request, 404, "NO_ENCONTRADO", "No encontrado");
  if (e instanceof TurnoNoDisponible) return error(request, 409, "NO_DISPONIBLE", e.message);
  if (e instanceof ConflictoIdempotencia) return error(request, 409, "CONFLICTO_IDEMPOTENCIA", e.message);
  if (e instanceof DatosInvalidos || e instanceof ConfiguracionIncompleta || e instanceof CodigoInvalido) return error(request, 422, "INVALIDO", e.message);
  if (e instanceof LimiteExcedido) return error(request, 429, "LIMITE", e.message, { "Retry-After": "600" });
  Sentry.captureException(e);
  console.error("Error en API pública", e instanceof Error ? e.message : e);
  return error(request, 500, "INTERNO", "Error interno. Probá de nuevo en unos minutos.");
}
export const invalido = (request: Request, mensaje: string) => error(request, 422, "INVALIDO", mensaje);

/** Token de `Authorization: Bearer` (invitado o sesión de cliente). Nunca va en la URL (logs, Referer). */
export const bearer = (request: Request) => request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;

/** IP del cliente según la configuración del proxy (ver red.ts). */
export const ipDe = (request: Request) => ipDesdeCabeceras(request.headers);

/** Lee JSON con tope de tamaño: el portal nunca necesita más de unos pocos KB. */
export async function leerJson(request: Request, maximo = 10_000): Promise<unknown> {
  const texto = await request.text();
  if (texto.length > maximo) throw new DatosInvalidos("Solicitud demasiado grande");
  try { return JSON.parse(texto); } catch { throw new DatosInvalidos("JSON inválido"); }
}

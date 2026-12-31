import { useEffect, useState } from "react";
import type { AccesoClienteDisponible, CompraGiftCardEstado, CompraGiftCardRespuesta, CompraGiftCardSolicitud, ErrorPublico, PackPublico, PerfilCliente, PerfilClienteSolicitud, SesionClienteRespuesta, TurnosCliente, ProfesionalPublico, ReservaPublicaEstado, ReservaPublicaRespuesta, ReservaPublicaSolicitud, SedePublica, ServicioPublico, TerminoPublico, TurnoACancelar, TurnoPublico } from "@nailnet/contracts/publico";

// Origen completo o solo el dominio (la referencia de Railway a RAILWAY_PUBLIC_DOMAIN no trae esquema).
const crudo = (import.meta.env.VITE_API_URL ?? "http://localhost:3000").trim().replace(/\/+$/, "");
export const ORIGEN_API = /^https?:\/\//.test(crudo) ? crudo : `https://${crudo}`;
const BASE = `${ORIGEN_API}/api/public/v1`;
/** Las imágenes llegan como rutas relativas al origen de la API. */
/** `ancho` pide una versión reducida (96, 320, 640 o 1080 px): ninguna foto del portal se muestra a 1200 px. 1080 es solo para la portada. */
export const urlImagen = (ruta: string | null, ancho?: 96 | 320 | 640 | 1080) => (ruta ? `${ORIGEN_API}${ruta}${ancho ? `?w=${ancho}` : ""}` : null);
export const ORGANIZACION = import.meta.env.VITE_ORGANIZACION ?? "demo";

/** Error del contrato público, o "RED" si no hubo respuesta (en ese caso reintentar es seguro). */
export class ErrorApi extends Error {
  constructor(readonly status: number, readonly codigo: ErrorPublico["error"]["codigo"] | "RED", mensaje: string) { super(mensaje); this.name = "ErrorApi"; }
}

async function pedir<T>(ruta: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  let respuesta: Response;
  try {
    respuesta = await fetch(`${BASE}${ruta}`, { ...init, signal, headers: { Accept: "application/json", ...init.headers } });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ErrorApi(0, "RED", "No pudimos conectarnos. Revisá tu conexión y probá de nuevo.");
  }
  const cuerpo: unknown = await respuesta.json().catch(() => null);
  if (!respuesta.ok) {
    const error = (cuerpo as ErrorPublico | null)?.error;
    throw new ErrorApi(respuesta.status, error?.codigo ?? "INTERNO", error?.mensaje ?? "Error inesperado. Probá de nuevo en unos minutos.");
  }
  return cuerpo as T;
}

const segmento = encodeURIComponent;
const autorizacion = (token: string) => ({ Authorization: `Bearer ${token}` });
export const api = {
  sedes: (signal?: AbortSignal) => pedir<{ sedes: SedePublica[] }>(`/organizaciones/${segmento(ORGANIZACION)}/sedes`, {}, signal).then(r => r.sedes),
  terminos: (signal?: AbortSignal) => pedir<{ terminos: TerminoPublico[] }>(`/organizaciones/${segmento(ORGANIZACION)}/terminos`, {}, signal).then(r => r.terminos),
  servicios: (sedeId: string, signal?: AbortSignal) => pedir<{ servicios: ServicioPublico[] }>(`/sedes/${segmento(sedeId)}/servicios`, {}, signal).then(r => r.servicios),
  /** Packs para empezar online (doc 69). Si no se pueden traer, se reserva igual que siempre. */
  packs: (sedeId: string, signal?: AbortSignal) => pedir<{ packs: PackPublico[] }>(`/sedes/${segmento(sedeId)}/packs`, {}, signal).then(r => r.packs ?? [], (): PackPublico[] => []),
  profesionales: (sedeId: string, servicioId: string, signal?: AbortSignal) =>
    pedir<{ profesionales: ProfesionalPublico[] }>(`/sedes/${segmento(sedeId)}/profesionales?${new URLSearchParams({ servicioId })}`, {}, signal).then(r => r.profesionales),
  /** Varios servicios en orden; `conAnterior` marca el que empieza junto con el anterior (`aLaVez=<posición>`). */
  disponibilidad: (sedeId: string, fecha: string, items: { servicioId: string; profesionalId: string | null; conAnterior?: boolean }[], signal?: AbortSignal) => {
    const q = new URLSearchParams({ fecha });
    items.forEach((i, n) => { q.append("servicio", i.servicioId); q.append("profesional", i.profesionalId ?? ""); if (i.conAnterior) q.append("aLaVez", String(n)); });
    return pedir<{ turnos: TurnoPublico[] }>(`/sedes/${segmento(sedeId)}/disponibilidad?${q}`, {}, signal).then(r => r.turnos);
  },
  /** Foto de referencia de un servicio del turno (doc 40), con el token que devolvió la reserva. */
  subirFoto: (token: string, posicion: number, foto: Blob) =>
    pedir<{ ok: true }>(`/reservas/actual/items/${posicion}/foto`, { method: "POST", headers: { ...autorizacion(token), "Content-Type": foto.type || "image/jpeg" }, body: foto }),
  /** Con `sesion` (cuenta de cliente, doc 33) el backend actualiza los datos de su ficha. */
  reservar: (solicitud: ReservaPublicaSolicitud, claveIdempotencia: string, sesion?: string | null) =>
    pedir<ReservaPublicaRespuesta>("/reservas", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": claveIdempotencia, ...(sesion ? autorizacion(sesion) : {}) }, body: JSON.stringify(solicitud) }),
  // Cuenta de cliente (doc 33). La sesión va en Authorization, como el token de invitado.
  acceso: (signal?: AbortSignal) => pedir<AccesoClienteDisponible>(`/organizaciones/${segmento(ORGANIZACION)}/acceso`, {}, signal),
  pedirCodigo: (email: string) => pedir<{ ok: true }>(`/organizaciones/${segmento(ORGANIZACION)}/acceso/codigo`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) }),
  entrar: (email: string, codigo: string) => pedir<SesionClienteRespuesta>(`/organizaciones/${segmento(ORGANIZACION)}/acceso/sesion`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, codigo }) }),
  perfil: (sesion: string, signal?: AbortSignal) => pedir<PerfilCliente>("/cuenta", { headers: autorizacion(sesion) }, signal),
  guardarPerfil: (sesion: string, datos: PerfilClienteSolicitud) => pedir<PerfilCliente>("/cuenta", { method: "POST", headers: { ...autorizacion(sesion), "Content-Type": "application/json" }, body: JSON.stringify(datos) }),
  turnos: (sesion: string, signal?: AbortSignal) => pedir<TurnosCliente>("/cuenta/turnos", { headers: autorizacion(sesion) }, signal),
  cancelarTurno: (sesion: string, reservaId: string) => pedir<{ ok: true }>(`/cuenta/turnos/${segmento(reservaId)}/cancelar`, { method: "POST", headers: autorizacion(sesion) }),
  /** El turno del enlace «Cancelar turno» del email (doc 68): verlo no cambia nada. */
  turnoACancelar: (enlace: string, signal?: AbortSignal) => pedir<TurnoACancelar>("/turnos/cancelacion", { headers: autorizacion(enlace) }, signal),
  cancelarConEnlace: (enlace: string) => pedir<TurnoACancelar>("/turnos/cancelacion", { method: "POST", headers: autorizacion(enlace) }),
  salir: (sesion: string) => pedir<{ ok: true }>("/cuenta/salir", { method: "POST", headers: autorizacion(sesion) }),
  /** El token va en Authorization, nunca en la URL (logs, Referer). */
  reservaActual: (token: string, signal?: AbortSignal) => pedir<ReservaPublicaEstado>("/reservas/actual", { headers: { Authorization: `Bearer ${token}` } }, signal),
  /** Link de Mercado Pago para pagar la seña (R04). */
  pagarSena: (token: string) => pedir<{ url: string }>("/reservas/actual/pago", { method: "POST", headers: { Authorization: `Bearer ${token}` } }),
  /** Al volver de Mercado Pago: pide al backend que consulte el pago. No confirma nada por sí mismo. */
  // Gift card comprada online (doc 35, etapa 2). El token de la compra va en Authorization, nunca en la URL.
  comprarGiftCard: (sedeId: string, solicitud: CompraGiftCardSolicitud) =>
    pedir<CompraGiftCardRespuesta>(`/sedes/${segmento(sedeId)}/gift-cards`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(solicitud) }),
  compraGiftCard: (token: string, signal?: AbortSignal) => pedir<CompraGiftCardEstado>("/gift-cards/compras/actual", { headers: autorizacion(token) }, signal),
  verificarCompraGiftCard: (token: string, pagoId: string) =>
    pedir<{ ok: true }>("/gift-cards/compras/actual/verificar", { method: "POST", headers: { ...autorizacion(token), "Content-Type": "application/json" }, body: JSON.stringify({ pagoId }) }),
  verificarPago: (token: string, pagoId: string) => pedir<{ ok: true }>("/reservas/actual/pago/verificar", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ pagoId }) }),
};

export type Carga<T> = { datos?: T; error?: ErrorApi; cargando: boolean; recargar: () => void };

/**
 * Carga con cancelación: si cambian las dependencias, la respuesta anterior se descarta. Mientras
 * recarga conserva los datos previos (`cargando` indica que pueden estar desactualizados).
 */
export function useCarga<T>(cargar: (signal: AbortSignal) => Promise<T>, deps: unknown[]): Carga<T> {
  const [estado, setEstado] = useState<Omit<Carga<T>, "recargar">>({ cargando: true });
  const [vuelta, setVuelta] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    setEstado(e => ({ datos: e.datos, cargando: true }));
    cargar(control.signal).then(
      datos => setEstado({ datos, cargando: false }),
      (e: unknown) => { if (!control.signal.aborted) setEstado({ error: e instanceof ErrorApi ? e : new ErrorApi(0, "INTERNO", "Error inesperado. Probá de nuevo."), cargando: false }); },
    );
    return () => control.abort();
    // Las dependencias las define quien llama; `cargar` cambia en cada render.
  }, [...deps, vuelta]);
  return { ...estado, recargar: () => setVuelta(v => v + 1) };
}

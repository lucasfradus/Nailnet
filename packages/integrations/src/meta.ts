import { createHash } from "node:crypto";

/**
 * API de Conversiones de Meta (doc 46, etapa 2). Una llamada HTTP por evento, sin SDK. El email y el teléfono salen
 * de acá solo como SHA-256, ya normalizados como pide Meta. `fetch` se inyecta para las pruebas.
 *
 * - ErrorMetaTransitorio: red, tiempo agotado, 429, 5xx, límites de uso y token vencido o sin permiso (se arregla
 *   cargando otro, sin perder los eventos). Reintentar.
 * - ErrorMeta: el evento está mal armado. Reintentar no cambia nada.
 */
const API = "https://graph.facebook.com/v27.0";
const TIEMPO_LIMITE_MS = 10_000;
/** Límites de uso (4, 17, 32, 613), fallas de Meta (1, 2) y token o permisos (10, 102, 190, 200). */
const CODIGOS_TRANSITORIOS = new Set([1, 2, 4, 10, 17, 32, 102, 190, 200, 613]);

export class ErrorMeta extends Error {
  constructor(readonly status: number, mensaje: string) { super(mensaje); this.name = "ErrorMeta"; }
}
export class ErrorMetaTransitorio extends Error {
  constructor(mensaje: string) { super(mensaje); this.name = "ErrorMetaTransitorio"; }
}

export type EventoSaliente = {
  nombre: string; eventoId: string; fecha: Date; lugar: "web" | "local";
  email: string | null; telefono: string | null;
  fbp: string | null; fbc: string | null; userAgent: string | null; paginaUrl: string | null;
  valor: number | null; categoria: string; sede: string; ordenId: string;
};

const sha = (texto: string) => createHash("sha256").update(texto, "utf8").digest("hex");

/**
 * Teléfono en formato internacional, solo dígitos (549 + área + número), o null si no se puede saber. Un número sin
 * código de país se toma como celular argentino: saca el 0 del área y el 15. Sin código de área no se adivina.
 */
export function telefonoInternacional(telefono: string): string | null {
  const limpio = telefono.replace(/[^\d+]/g, "");
  let n = limpio.replace(/\D/g, "").replace(/^00/, "");
  if (limpio.startsWith("+") && !n.startsWith("54")) return n.length >= 8 && n.length <= 15 ? n : null;
  if (n.startsWith("54") && n.length >= 12) n = n.slice(2);
  n = n.replace(/^0+/, "");
  if (n.length === 11 && n.startsWith("9")) n = n.slice(1);
  if (n.length === 12) {
    const area = n.startsWith("11") ? 2 : n.slice(3, 5) === "15" ? 3 : 4;
    if (n.slice(area, area + 2) === "15") n = n.slice(0, area) + n.slice(area + 2);
  }
  return /^(11|[23]\d)\d{8}$/.test(n) ? `549${n}` : null;
}

/** El evento como lo recibe Meta. Lo que falta no se manda. */
export function cuerpoEvento(e: EventoSaliente) {
  const telefono = e.telefono ? telefonoInternacional(e.telefono) : null;
  const web = e.lugar === "web";
  return {
    event_name: e.nombre, event_time: Math.floor(e.fecha.getTime() / 1000), event_id: e.eventoId,
    action_source: web ? "website" : "physical_store",
    ...(web && e.paginaUrl ? { event_source_url: e.paginaUrl } : {}),
    user_data: {
      ...(e.email ? { em: [sha(e.email.trim().toLowerCase())] } : {}),
      ...(telefono ? { ph: [sha(telefono)] } : {}),
      ...(e.fbp ? { fbp: e.fbp } : {}), ...(e.fbc ? { fbc: e.fbc } : {}),
      // Es el navegador con el que reservó: no describe lo que pasa en el local.
      ...(web && e.userAgent ? { client_user_agent: e.userAgent } : {}),
    },
    custom_data: { content_category: e.categoria, sede: e.sede, order_id: e.ordenId, ...(e.valor === null ? {} : { value: e.valor, currency: "ARS" }) },
  };
}

/** `codigoPrueba` (opcional): los eventos aparecen en «Probar eventos» de Meta. */
export function conversionesMeta(config: { pixelId: string; token: string; codigoPrueba?: string; fetch?: typeof fetch }) {
  if (!/^\d{5,20}$/.test(config.pixelId)) throw new Error("Id de pixel de Meta inválido: solo dígitos");
  if (!config.token) throw new Error("Falta el token de Meta");
  const fetchImpl = config.fetch ?? fetch;
  return async function enviar(evento: EventoSaliente, signal?: AbortSignal): Promise<void> {
    const datos = cuerpoEvento(evento);
    if (!datos.user_data.em && !datos.user_data.ph && !datos.user_data.fbp && !datos.user_data.fbc) throw new ErrorMeta(400, "Evento sin datos para reconocer a la clienta");
    let respuesta: Response;
    try {
      respuesta = await fetchImpl(`${API}/${config.pixelId}/events`, {
        method: "POST", body: JSON.stringify({ data: [datos], ...(config.codigoPrueba ? { test_event_code: config.codigoPrueba } : {}) }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIEMPO_LIMITE_MS)]) : AbortSignal.timeout(TIEMPO_LIMITE_MS),
        // El token va en la cabecera y no en la URL, para que no quede en logs.
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json", Accept: "application/json" },
      });
    } catch (e) {
      throw new ErrorMetaTransitorio(`Meta no respondió: ${e instanceof Error ? e.name : "error de red"}`);
    }
    const r = await respuesta.json().catch(() => null) as { events_received?: unknown; error?: { code?: unknown; message?: unknown; is_transient?: unknown } } | null;
    if (respuesta.ok) {
      if (r?.events_received !== 1) throw new ErrorMetaTransitorio("Respuesta de Meta inesperada");
      return;
    }
    const codigo = typeof r?.error?.code === "number" ? r.error.code : null;
    const detalle = typeof r?.error?.message === "string" ? r.error.message.replaceAll(config.token, "•••").slice(0, 200) : null;
    const mensaje = `Meta respondió ${respuesta.status}${codigo === null ? "" : ` (código ${codigo})`}${detalle ? `: ${detalle}` : ""}`;
    if (respuesta.status === 429 || respuesta.status >= 500 || r?.error?.is_transient === true || (codigo !== null && CODIGOS_TRANSITORIOS.has(codigo))) throw new ErrorMetaTransitorio(mensaje);
    throw new ErrorMeta(respuesta.status, mensaje);
  };
}

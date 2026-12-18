// Opciones de Sentry compartidas por el servidor y el navegador (doc 47). Sin DSN el SDK queda apagado,
// así que el desarrollo local no manda nada salvo que se cargue NEXT_PUBLIC_SENTRY_DSN a propósito.
import type { BrowserOptions, ErrorEvent } from "@sentry/nextjs";

const desarrollo = process.env.NODE_ENV === "development";

/** `NAILNET_AMBIENTE` usa nombres en castellano; en Sentry se ven con los nombres de siempre. */
export function ambienteSentry(ambiente: string | undefined) {
  if (!ambiente) return desarrollo ? "development" : "production";
  return ambiente === "produccion" ? "production" : ambiente;
}

/** Prisma escribe, después de la primera línea del mensaje, los datos de la consulta que falló: no salen. */
export function recortarMensajes(evento: ErrorEvent) {
  for (const ex of evento.exception?.values ?? []) if (ex.value) ex.value = ex.value.split("\n", 1)[0]!.slice(0, 500);
  return evento;
}

// Las fichas guardan datos de clientas (teléfono, email, alergias) y el backoffice maneja credenciales de
// Mercado Pago y Facturante: no se manda nada que el SDK junte por su cuenta sobre personas o pedidos.
// Lo que sí llega: el error, su stack, la ruta (sin query) y los tiempos de cada span.
export const opcionesComunes = {
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  enabled: Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN),
  // Todas las trazas en desarrollo para poder verlas; en staging y producción, una de cada diez.
  tracesSampleRate: desarrollo ? 1.0 : 0.1,
  beforeSend: recortarMensajes,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    databaseQueryData: false,
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
  },
} satisfies BrowserOptions;

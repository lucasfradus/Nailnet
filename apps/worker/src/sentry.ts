/**
 * Sentry del worker (doc 47). Se importa primero en index.ts. Sin `SENTRY_DSN` queda apagado (desarrollo, tests).
 *
 * Los trabajos manejan emails, pagos y facturas de clientas: no se manda nada que el SDK junte por su cuenta
 * (cuerpos, headers, parámetros de consultas a la base), y el mensaje de cada error se recorta a su primera línea,
 * porque Prisma escribe en las siguientes los datos de la consulta que falló.
 */
import * as Sentry from "@sentry/node";
import type { ErrorEvent } from "@sentry/node";

export function recortarMensajes(evento: ErrorEvent) {
  for (const ex of evento.exception?.values ?? []) if (ex.value) ex.value = ex.value.split("\n", 1)[0]!.slice(0, 500);
  return evento;
}

const ambiente = process.env.NAILNET_AMBIENTE;
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  enabled: Boolean(process.env.SENTRY_DSN),
  environment: ambiente === "produccion" ? "production" : ambiente || "development",
  release: process.env.RAILWAY_GIT_COMMIT_SHA,
  tracesSampleRate: ambiente ? 0.1 : 1.0,
  // Los console.warn/error del worker (ciclos que fallan, configuración faltante) llegan como logs.
  integrations: [Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })],
  beforeSend: recortarMensajes,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    databaseQueryData: false,
  },
});

export { Sentry };

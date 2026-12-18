/**
 * Sentry del portal (doc 47). Solo se activa si el build tiene `VITE_SENTRY_DSN`; sin él (desarrollo, tests) no
 * manda nada. El DSN es público por diseño: solo permite enviar eventos, no leerlos.
 *
 * Las clientas cargan nombre, teléfono y email: no se manda nada que el SDK junte por su cuenta sobre ellas
 * (IP, cookies, headers, cuerpos, query de la URL), y el replay se graba solo cuando hay un error, con todo el texto
 * y los campos tapados.
 */
import * as Sentry from "@sentry/react";
import { ORIGEN_API } from "./api";

export function iniciarSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || (import.meta.env.DEV ? "development" : "production"),
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({ maskAllText: true, maskAllInputs: true, blockAllMedia: true }),
    ],
    // Todas las trazas en desarrollo; en staging y producción, una de cada diez.
    tracesSampleRate: import.meta.env.DEV ? 1.0 : 0.1,
    // Une la traza del portal con la del backoffice. Solo hacia la API propia: nunca a Mercado Pago ni a Meta.
    tracePropagationTargets: [ORIGEN_API],
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
  });
}

/** Para `createRoot`: React 19 avisa acá los errores de render, atrapados o no. */
export const erroresDeReact = {
  onUncaughtError: Sentry.reactErrorHandler(),
  onCaughtError: Sentry.reactErrorHandler(),
  onRecoverableError: Sentry.reactErrorHandler(),
};

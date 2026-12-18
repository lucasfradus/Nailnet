import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ambienteSentry, opcionesComunes } = await import("./lib/sentry");
  Sentry.init({
    ...opcionesComunes,
    environment: ambienteSentry(process.env.NAILNET_AMBIENTE),
    // Los `console.warn/error` del servidor llegan como logs, junto al error y la traza del pedido.
    integrations: [Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })],
  });
}

// Errores de Server Components, Server Actions y route handlers que no se atrapan en el código.
export const onRequestError = Sentry.captureRequestError;

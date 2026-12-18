import * as Sentry from "@sentry/nextjs";
import { ambienteSentry, opcionesComunes } from "./lib/sentry";

Sentry.init({
  ...opcionesComunes,
  // next.config.ts copia NAILNET_AMBIENTE a esta variable durante el build.
  environment: ambienteSentry(process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT),
  // Session Replay solo cuando hay un error, y con todo el texto, los campos y las imágenes tapados
  // (los defaults del SDK, explícitos acá para que nadie los apague sin querer).
  integrations: [Sentry.replayIntegration({ maskAllText: true, maskAllInputs: true, blockAllMedia: true })],
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1.0,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

# Monitoreo con Sentry · 2026-12-18

Pedido de Lucas del 2026-12-18: sumar Sentry para monitorear la app. Las tres apps reportan errores, trazas y logs a la organización **`nailnet`** de Sentry (https://nailnet.sentry.io), separada de la de Clicnet. No hay migraciones ni pantallas nuevas.

## Proyectos

| App | Proyecto de Sentry | SDK | Variable del DSN |
|---|---|---|---|
| backoffice (Next.js) | `nailnet-backoffice` | `@sentry/nextjs` | `NEXT_PUBLIC_SENTRY_DSN` |
| booking (portal, React + Vite) | `nailnet-booking` | `@sentry/react` + `@sentry/vite-plugin` | `VITE_SENTRY_DSN` |
| worker (Node) | `nailnet-worker` | `@sentry/node` | `SENTRY_DSN` |

- Staging y producción comparten proyecto y se separan por **ambiente** (`staging` / `production`). En Sentry se filtra por ambiente arriba de cada pantalla.
- El **release** es el commit que despliega Railway (`RAILWAY_GIT_COMMIT_SHA`). Así cada error dice con qué deploy apareció.
- Los DSN están escritos en `.railway/railway.ts`. No son secretos: solo sirven para *enviar* eventos, no para leerlos.
- **Sin DSN el SDK queda apagado.** En desarrollo local no se manda nada salvo que se cargue la variable a propósito.

## Qué se captura

- **Errores no atrapados** en las tres apps:
  - backoffice: Server Components, Server Actions y route handlers (`onRequestError` en `instrumentation.ts`), errores de render en el navegador (`(panel)/error.tsx`, `global-error.tsx`);
  - portal: errores de render de React 19 (`createRoot` con `reactErrorHandler`) y errores sueltos del navegador;
  - worker: excepciones y promesas rechazadas sin manejar.
- **Errores atrapados que antes solo iban a la consola**:
  - backoffice: el 500 de la API pública (`responderError`), los webhooks de Mercado Pago y Resend, y la vinculación OAuth de Mercado Pago;
  - worker: una vuelta de un ciclo que falla (etiqueta `ciclo`) y un trabajo que queda **FALLIDO** después de agotar los intentos (etiqueta `job.tipo`, con `jobId` e `intentos`). Los reintentos no se reportan: suelen ser un proveedor caído un rato, y quedan en los logs.
- **Logs**: los `console.warn` y `console.error` del backoffice y del worker llegan a Sentry → Logs, unidos al error y a la traza del pedido.
- **Trazas**: una de cada diez en staging y producción (todas en desarrollo). La traza del portal sigue en el backoffice: la API pública acepta los headers `sentry-trace` y `baggage` en CORS. El portal solo los manda a su propia API, nunca a Mercado Pago ni a Meta.
- **Session Replay** (backoffice y portal): **solo cuando hay un error**, con todo el texto, los campos y las imágenes tapados. Nunca se graban sesiones sin error.

## Privacidad

Las fichas guardan teléfono, email y alergias de las clientas, y el backoffice maneja credenciales de Mercado Pago y Facturante. Por eso las tres apps apagan todo lo que el SDK junta por su cuenta (`dataCollection`):

- usuario e IP, cookies, headers y cuerpos de pedidos y respuestas, y la query de las URLs;
- los parámetros de las consultas a la base;
- en el backoffice, también el contenido de las llamadas al conector MCP.

El mensaje de cada error del servidor se recorta a su primera línea (`recortarMensajes`), porque Prisma escribe en las siguientes los datos de la consulta que falló. Lo que sí llega: el tipo y mensaje del error, el stack, la ruta (sin query), los tiempos de cada paso y el navegador o el runtime.

Si alguna vez hace falta saber qué usuaria del backoffice vio un error, hay que agregarlo con `Sentry.setUser({ id })`, solo el id. Nunca el email.

## Stacks legibles en producción

- **backoffice y portal**: los source maps se suben a Sentry en el build si está **`SENTRY_AUTH_TOKEN`**, y se borran del build antes de servirlo, así que nunca quedan publicados. Sin el token el build funciona igual, pero los errores del navegador muestran código minificado.
- **worker**: esbuild genera `dist/index.js.map` y Node arranca con `--enable-source-maps`, así que el stack ya llega con los archivos y líneas de `src/`. No hace falta subir nada.

**Pendiente:** crear el token y cargarlo en Railway, una sola vez por ambiente.

1. En Sentry: *Settings → Developer Settings → Organization Tokens → Create New Token* (scope de releases y source maps, que es el predeterminado).
2. En Railway: variable `SENTRY_AUTH_TOKEN` del servicio **backoffice**, en `staging` y en `production`. El portal la toma por referencia (`${{backoffice.SENTRY_AUTH_TOKEN}}`).
3. Redesplegar backoffice y portal.

El token es un **secreto**: nunca en el repo.

## Verificación hecha

- El 2026-12-18 se levantaron las tres apps en local con su DSN y se tiró un error de prueba en cada una, con un trigger temporal que ya se borró. Llegaron los tres, con el archivo y la línea en el stack:
  - `NAILNET-BACKOFFICE-1`: `Error: Sentry test error backoffice …`, desde un route handler;
  - `NAILNET-BOOKING-1`: `Error: Sentry test error booking …`, desde el navegador;
  - `NAILNET-WORKER-1`: `Error: Sentry test error worker …`, una promesa sin manejar.
- El preflight de CORS de la API pública con `sentry-trace, baggage` responde 204 y los permite.
- Pasan `npm run lint`, `npm run typecheck` y el build de las tres apps. El bundle del portal pasa a pesar 304 KB (94 KB gzip), sobre todo por Session Replay.

## Pendiente

- Cargar `SENTRY_AUTH_TOKEN` (ver arriba) y confirmar en Sentry que un error de staging llega con el stack legible.
- Alertas: Sentry manda por email los issues nuevos de cada proyecto (es el predeterminado). Si se quieren reglas más finas (por ejemplo, solo producción), se arman en *Alerts*.
- Opcional: conectar el repo de GitHub en Sentry para ver en cada error el commit sospechoso.

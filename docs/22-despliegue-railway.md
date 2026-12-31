# Despliegue en Railway · 2026-10-06

Completa F04 (staging). La infraestructura está descrita en `.railway/railway.ts` (Infrastructure as Code de Railway). El formato anterior, `railway.json`, quedó deprecado, los servicios nuevos ya no pueden usarlo y deja de leerse el 2026-12-01.

## Servicios

| Servicio | Build | Start | Healthcheck | Dominio público |
|---|---|---|---|---|
| `backoffice` | `npm run db:generate && npm run build -w @nailnet/backoffice` | `npm run start -w @nailnet/backoffice` | `/api/health` | Sí (administración y API pública) |
| `booking` | `npm run build -w @nailnet/booking` | `npm run start -w @nailnet/booking` (`servidor.mjs`) | `/` | Sí (portal) |
| `worker` | `npm run db:generate && npm run build -w @nailnet/worker` | `npm run start -w @nailnet/worker` | `/health` | No |
| `Postgres` | Plantilla de Railway (PostgreSQL 18, igual que en local) | — | — | No |

- **Fuente:** las tres apps se construyen desde `lucasfradus/Nailnet` con Railpack. Node sale de `.nvmrc`.
  - `staging` despliega desde `main`: cada PR mergeado llega solo.
  - `production` despliega desde la rama `production`. Desde 2026-12-15 se adelanta sola: cuando el CI de un push a `main` pasa, el workflow `.github/workflows/publicar.yml` la lleva a ese commit (fast-forward). Si el CI falla, no se publica.
  - Si el workflow falla al empujar, alguien commiteó directo en `production` y hay que revisarlo. Para publicar a mano (o si se desactiva el workflow): `git push origin origin/main:production`.
- **Watch paths:**
  - Cada app se redespliega solo si cambian sus archivos, los paquetes que usa o las dependencias.
  - Un cambio en el portal no redespliega el worker.
  - Un cambio en `packages/` redespliega backoffice y worker; el portal solo depende de `packages/contracts`.
- **Migraciones:** son el pre-deploy del backoffice. Si fallan, el deploy no sale y la versión anterior sigue atendiendo.
  - En `staging` también se carga la demo (idempotente).
  - Solo el backoffice migra. El worker puede arrancar unos segundos antes que la migración; si le falta una tabla, el error queda en el log y reintenta en la vuelta siguiente.
- **Portal:** `apps/booking/servidor.mjs` sirve `dist/` sin dependencias. Hace fallback a `index.html` (SPA), cachea un año `assets/` (archivos con hash), no cachea `index.html`, aplica cabeceras de seguridad y bloquea rutas fuera de `dist/`.
- **Puertos:** las apps escuchan en `PORT`, que Railway inyecta. El backoffice ya no fija el 3000 en `start`. El worker recibe `HOST=0.0.0.0` para que el healthcheck lo alcance; en local sigue en 127.0.0.1.

## Ambientes

El comportamiento depende del **nombre** del ambiente de Railway:

| Ambiente | `NAILNET_AMBIENTE` | Pre-deploy | `VITE_ORGANIZACION` |
|---|---|---|---|
| `staging` | `staging` | Migraciones + seed demo (`ALLOW_DEMO_SEED=true`) | `demo` |
| cualquier otro, incluido `production` | `produccion` | Solo migraciones | Se carga a mano (slug real: `sicurella`) |

Railway crea por defecto un ambiente llamado `production`. Si el primer ambiente va a ser de pruebas, conviene crear uno llamado `staging`. Si no, queda tratado como producción real: sin datos demo, que es lo seguro.

Con `NAILNET_AMBIENTE=produccion`, Mercado Pago usa las credenciales reales (`ambientePagos()`): las sedes vinculadas en staging tienen que volver a vincularse con su cuenta real. El worker envía emails reales si tiene `RESEND_API_KEY`; en staging, `EMAIL_SIMULADO=true` los simula aunque la clave esté.

El seed demo exige `ALLOW_DEMO_SEED=true`. Si `NODE_ENV=production` (como en un build real), exige además `NAILNET_AMBIENTE=staging`. Con `NAILNET_AMBIENTE=produccion` no corre nunca. Las cinco combinaciones se probaron.

## Variables

Las que no figuran las pone Railway (`PORT`, `RAILWAY_PUBLIC_DOMAIN`, etc.).

### backoffice

| Variable | Valor | Notas |
|---|---|---|
| `DATABASE_URL` | Referencia a `Postgres.DATABASE_URL` | Red privada |
| `NAILNET_AMBIENTE` | `staging` / `produccion` | Lo fija el IaC según el ambiente |
| `FACTURANTE_URL_PRUEBA` | URL | Backoffice (el worker la toma por referencia). En staging vale `https://sync.facturante.com` desde el 2026-12-04, porque la cuenta de testing de Facturante rechaza todo: **staging emite comprobantes reales** con la sede que tenga cuenta de Facturante (doc 36). Vacía = `synctest.facturante.com` |
| `NAILNET_CLAVES_CIFRADO` | `v1:<clave>` | **Secreto: cargarlo a mano en Railway, nunca en el repo.** Generar con `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Una clave distinta por ambiente. Si se pierde, no se pueden leer las credenciales de proveedores guardadas (doc 11) |
| `NAILNET_CLAVE_ACTIVA` | `v1` | Cargar a mano junto con la anterior |
| `PORTAL_ORIGIN` | `${{booking.RAILWAY_PUBLIC_DOMAIN}}` | Único origen con CORS. Acepta el dominio sin `https://` |
| `TRUST_PROXY` | `true` | Detrás del edge de Railway |
| `CLIENTE_IP_HEADER` | `x-real-ip` | Ver «IP del cliente» |
| `ALLOW_DEMO_SEED` | `true` | Solo en `staging` |
| `DEMO_PASSWORD_MASTER` | secreto, 12+ caracteres | Solo en `staging`, opcional. El seed se la pone al master demo (`master-00000000-0000-4000-8000-000000000001@example.invalid`) para entrar sin email, por ejemplo para conectar Claude (doc 38). Cambiar la variable y redesplegar cambia la contraseña |
| `BACKOFFICE_URL` | (opcional) | Para enlaces de invitación y la redirect URI de Mercado Pago. Si falta, se usa el dominio público del propio servicio |
| `MP_APP_ID`, `MP_CLIENT_SECRET` | Aplicación de Mercado Pago | **Secretos: cargar a mano.** Vinculación de cuentas por OAuth y renovación de tokens (doc 23) |
| `MP_WEBHOOK_SECRET` | Clave de notificaciones de la aplicación | **Secreto: cargar a mano.** Firma del webhook |
| `RESEND_WEBHOOK_SECRET` | `whsec_…` del webhook de Resend | **Secreto: cargar a mano.** Eventos de entrega de emails (doc 24) |
| `RECUPERACION_POR_EMAIL` | `true` | Ofrece «Recuperar acceso». Activar recién con Resend configurado en el worker y el dominio verificado (doc 24) |
| `CUENTA_CLIENTE_POR_EMAIL` | `true` | Ofrece «Entrar» en el portal (cuenta de cliente, doc 33). Activar con el mismo criterio que la anterior: si no salen emails, nadie recibe el código |
| `NEXT_PUBLIC_SENTRY_DSN` | DSN de `nailnet-backoffice` | Lo fija el IaC. Público por diseño. Sin él no se reporta nada a Sentry (doc 47) |
| `SENTRY_AUTH_TOKEN` | Token de organización de Sentry | **Secreto: cargar a mano.** Sube los source maps en el build del backoffice y del portal. Sin él, el build anda igual pero los stacks del navegador quedan minificados (doc 47) |

### booking

| Variable | Valor | Notas |
|---|---|---|
| `VITE_API_URL` | `${{backoffice.RAILWAY_PUBLIC_DOMAIN}}` | Se incrusta en el build: si cambia el dominio del backoffice, redesplegar el portal |
| `VITE_ORGANIZACION` | `demo` en staging | Slug público de la organización |
| `VITE_META_PIXEL_ID` | Id del pixel (solo dígitos), solo en producción | Pixel de Meta (doc 46). Sin la variable no se carga. Al cambiarla, redesplegar el portal |
| `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT` | DSN de `nailnet-booking`; `staging` / `production` | Los fija el IaC. Sentry del portal (doc 47) |
| `SENTRY_AUTH_TOKEN` | `${{backoffice.SENTRY_AUTH_TOKEN}}` | Referencia: sube los source maps del portal en el build. Se borran de `dist/` antes de servirlo |

Las variables `VITE_` terminan en el bundle público: nunca poner secretos.

### worker

| Variable | Valor |
|---|---|
| `DATABASE_URL` | Referencia a `Postgres.DATABASE_URL` |
| `HOST` | `0.0.0.0` |
| `WORKER_INTERVALO_SEGUNDOS`, `WORKER_JOBS_SEGUNDOS` | Opcionales (30 y 5) |
| `NAILNET_CLAVES_CIFRADO`, `NAILNET_CLAVE_ACTIVA` | Referencias a las del backoffice (`${{backoffice.…}}`). Para consultar pagos con las credenciales de cada sede (R04) |
| `MP_APP_ID`, `MP_CLIENT_SECRET` | Referencias a las del backoffice. Renovación de los tokens OAuth de las sedes |
| `RESEND_API_KEY` | **Secreto: cargar a mano.** API key de Resend (solo envío). Sin ella, staging simula los emails y producción los deja en cola (doc 24). El llavero de arriba también descifra los enlaces de recuperación |
| `RESEND_FROM` | Remitente con dominio verificado en Resend, p. ej. `Sicurella <turnos@sicurella.com.ar>`. Obligatoria con la API key |
| `RESEND_REPLY_TO` | Opcional. Adónde llegan las respuestas del cliente; útil mientras el remitente es de un subdominio de Clic (doc 24) |
| `PORTAL_ORIGIN` | `${{backoffice.PORTAL_ORIGIN}}`. Para el botón «Cancelar turno» de los emails. Sin ella salen sin el botón (doc 68) |
| `META_PIXEL_ID`, `META_ACCESS_TOKEN` | Solo en producción. Conversiones de Meta (doc 46). **El token es secreto: cargarlo a mano.** Sin las dos no se manda nada |
| `META_TEST_EVENT_CODE` | Opcional, solo para probar: los eventos aparecen en «Probar eventos» de Meta |
| `EMAIL_SIMULADO` | `true` solo en `staging` (lo fija el IaC): emails simulados mientras no haya API key |
| `NAILNET_AMBIENTE` | `staging` / `produccion` (lo fija el IaC). El worker la usa para el ambiente de Sentry |
| `SENTRY_DSN` | DSN de `nailnet-worker` (lo fija el IaC). Errores de ciclos y trabajos FALLIDOS (doc 47) |

## IP del cliente

Los límites de intentos (login, recuperación, reservas del portal) dependen de la IP del cliente.

- **El problema:** con `TRUST_PROXY=true`, el código tomaba el primer valor de `X-Forwarded-For`. Railway lo conserva tal como lo manda el cliente, así que cualquiera podía inventar una IP distinta en cada intento y esquivar los límites.
- **El arreglo:** Railway informa la IP real en `X-Real-IP`, y `CLIENTE_IP_HEADER` elige qué cabecera leer.
- **Validación:** un valor que no tiene forma de IP se descarta.
- La lógica está en `@nailnet/domain/red`, con pruebas.

## Primer despliegue

1. **Crear el proyecto** en Railway (o usar el que ya está), con un ambiente `staging`. Agregar Postgres y los tres servicios desde el repo de GitHub.
2. **Generar el dominio público** de `backoffice` y de `booking` (Settings → Networking). Los dominios generados no se manejan desde el IaC.
3. **Cargar los secretos** del backoffice: `NAILNET_CLAVES_CIFRADO` y `NAILNET_CLAVE_ACTIVA`; para cobrar con Mercado Pago, también `MP_APP_ID`, `MP_CLIENT_SECRET` y `MP_WEBHOOK_SECRET`, y registrar `https://<dominio del backoffice>/api/mercadopago/callback` como redirect URI en la aplicación de Mercado Pago.
4. **Aplicar la configuración.** Opciones:
   - **Con el CLI:**
     - Requiere Railway CLI ≥ 5.42.1; en esta máquina hay 5.26.2, así que hay que actualizarlo.
     - Correr `railway link` y elegir el proyecto y el ambiente `staging`.
     - Correr `railway config plan` y revisar el plan.
     - **El IaC borra lo que no está en el archivo**: si el proyecto tiene servicios con otro nombre, el plan los muestra como borrados. Renombrarlos o ajustar el archivo antes de aplicar.
     - Correr `railway config apply`.
   - **Desde el dashboard:** copiar build, start, pre-deploy, healthcheck, watch paths y variables de las tablas de arriba.
5. **Primer usuario.** En producción no hay recuperación por email hasta P03, y el seed no crea contraseñas.
   - En `staging`, asignar una contraseña a un usuario demo desde la consola del servicio backoffice (`railway ssh`): `NAILNET_PASSWORD='<frase de 12+>' npm run usuario:password -w @nailnet/database -- master-00000000-0000-4000-8000-000000000001@example.invalid`.
   - Para producción falta un comando para crear la organización y el primer usuario real (pendiente).
6. **Verificar:**
   - `https://<backoffice>/api/health` y `/login`;
   - el portal: elegir sede, servicio y horario;
   - los logs del worker: «Worker …: tareas cada 30 s» y la limpieza horaria;
   - en el canvas, el worker sano.

## Antes de mergear a main

Cada merge a `main` despliega. El checklist está en `.github/pull_request_template.md` y aparece en cada PR:

- **CI en verde.**
- **Migraciones:** si hay, que corran sobre datos reales sin perder información.
- **Variables:** las nuevas, en el IaC y en este doc; los secretos, cargados a mano.
- **Manual de uso actualizado** si cambia algo que ve el equipo: versión nueva, «Novedades» y capturas. El conector de Claude responde con el manual (doc 38), así que un manual atrasado son respuestas equivocadas.
- **Docs técnicos y decisiones** al día.

## Pendiente y riesgos

- **Dependencias de desarrollo:** el pre-deploy usa `prisma` (migraciones) y, en staging, `tsx` (seed). Railpack no las borra por defecto. Si se activa la poda (`RAILPACK_PRUNE_DEPS`), las migraciones fallan.
- **Producción real:** dominio propio (`reservas.sicurella.com.ar`, por ejemplo), bootstrap de la organización y el primer usuario, backups ensayados (Q03) y alertas sobre `/ready` del worker.
- **Emails (P03):** implementados (doc 24). Falta verificar el dominio en Resend y cargar `RESEND_API_KEY`, `RESEND_FROM` y `RESEND_WEBHOOK_SECRET`. Hasta entonces la recuperación de contraseña en producción la gestiona un administrador. Las variables nuevas están en el IaC con `preserve()` y no se aplicaron: revisar `railway config plan` antes de aplicar.
- **Aplicar desde CI:** el action `railwayapp/config` puede planificar en cada PR y aplicar al mergear. Requiere un token de proyecto (`RAILWAY_TOKEN`) y queda para cuando el IaC esté probado contra el proyecto real.

## Producción desplegada

El 2026-12-14 el ambiente que era `staging` pasó a ser **producción** de Sicurella, con su base y sus dominios:
- se conservó la base tal cual: el catálogo real y los movimientos de prueba;
- el backup previo se llama `pre-pase-a-produccion-2026-12-14`.

Proyecto `Nailnet`, ambiente `production`, desplegado desde la rama `production`.

- Backoffice: https://app-sicurella.up.railway.app (conector de Claude: `/api/mcp`)
- Portal: https://booking-sicurella.up.railway.app
- La organización pasó del slug `demo` a `sicurella`, igual que `VITE_ORGANIZACION`.
- Variables: `NAILNET_AMBIENTE=produccion` y `ALLOW_DEMO_SEED=false`. El pre-deploy solo migra.
- Antes los dominios fueron `backoffice-staging-d26b` y `booking-staging-d764` (`.up.railway.app`).

**Si cambia el dominio del backoffice**, hay que agregar la nueva redirect URI (`https://<dominio>/api/mercadopago/callback`) en la aplicación Nailnet de Mercado Pago (Configuración de la aplicación → Configuración avanzada). Si no, la vinculación OAuth falla con «Lo sentimos, la aplicación no puede conectarse a tu cuenta». Pasó el 2026-12-09.

## Staging

Ambiente `staging` nuevo, creado duplicando producción. Tiene Postgres propio con el seed demo, clave de cifrado propia y `EMAIL_SIMULADO=true`. Despliega desde `main`.

- Backoffice: https://backoffice-staging-f21a16e0.up.railway.app
- Portal: https://booking-staging-6a7a0412.up.railway.app
- Al duplicar heredó todas las variables de producción. Por eso se cambiaron:
  - la rama, a `main`;
  - el pre-deploy, que ahora hace migraciones y seed;
  - `NAILNET_AMBIENTE=staging`, `ALLOW_DEMO_SEED=true` y `VITE_ORGANIZACION=demo`.
- En el worker se dejó `RESEND_API_KEY` vacía y `EMAIL_SIMULADO=true`: con la API key, el worker manda emails reales aunque `EMAIL_SIMULADO` esté en `true`.
- Pendiente:
  - cargar una `NAILNET_CLAVES_CIFRADO` propia (hoy comparte la de producción);
  - registrar la redirect URI de Mercado Pago de este dominio.

Verificado el 2026-10-12 (cuando era staging):
- `/api/health` responde `ok`, y `/login` y el portal dan 200;
- `GET /api/public/v1/organizaciones/demo/terminos` devuelve los términos del seed demo;
- `..%2f` en el portal da 404;
- el worker completa la limpieza cada hora, sin fallidos;
- los cuatro servicios están online, sin deploys fallidos en la última semana.

## Verificación hecha

- **IaC:** `.railway/railway.ts` se evaluó con el SDK (`railway@3.13.0`) para `staging` y `production`: tres servicios y Postgres 18, con las diferencias esperadas de pre-deploy y variables. Después se aplicó al ambiente `staging` (ver arriba).
- **Portal (`servidor.mjs`) con el build real:**
  - `/` y rutas de la SPA → `index.html` con `no-cache`;
  - `assets/` → caché inmutable;
  - archivo inexistente → 404;
  - `..%2f` y `%2e%2e` → 404 (no sale de `dist/`);
  - URL mal codificada → 400;
  - `POST` → 405;
  - cabeceras de seguridad presentes.
- **Pruebas:**
  - `npm run test:domain`: 40 tests, con los nuevos de IP del cliente y origen.
  - `npm run test:database`: 121.
- `npm run check` y smoke.

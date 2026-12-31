/**
 * Infraestructura en Railway (IaC). Una sola definición para todo el proyecto: un recurso que no figura
 * acá se BORRA al aplicar. Antes de aplicar a un proyecto armado a mano, correr `railway config pull`
 * en otra copia y comparar con `railway config plan`. Ver docs/22-despliegue-railway.md.
 *
 * Ambientes: el que se llama `staging` lleva datos demo; cualquier otro nombre (incluido `production`,
 * el que Railway crea por defecto) se trata como producción real: solo migraciones, nunca el seed.
 */
import { defineRailway, github, group, postgres, preserve, project, service } from "railway/iac";

const REPO = "lucasfradus/Nailnet";
// Cambios en estos archivos afectan a todas las apps (dependencias, paquetes compartidos, versión de Node).
const COMUNES = ["/package.json", "/package-lock.json", "/.nvmrc", "/.npmrc"];

export default defineRailway((ctx) => {
  const staging = ctx.isEnvironment("staging");
  const ambiente = staging ? "staging" : "produccion";
  // Sentry (doc 47): un proyecto por app en la organización `nailnet`; staging y producción se separan por ambiente.
  // Los DSN son públicos por diseño (solo sirven para enviar eventos). El token, que sube los source maps en el
  // build, sí es secreto: se carga a mano en Railway y preserve() lo mantiene.
  const SENTRY_DSN = {
    backoffice: "https://5c9ede2704fcb961a4fdb527494f0b0c@o4512623094136832.ingest.us.sentry.io/4512623110651904",
    booking: "https://9963e4cf14163e8d466e342631276b02@o4512623094136832.ingest.us.sentry.io/4512623110848512",
    worker: "https://5a31c227d1105c2f6e3c04eede370b23@o4512623094136832.ingest.us.sentry.io/4512623111110656",
  };
  // Staging sigue a `main`; producción despliega desde `production`, que el workflow `publicar.yml` adelanta a main cuando pasa el CI
  // cuando se quiere publicar. Así mergear un PR no llega directo a Sicurella.
  const fuente = github(REPO, { branch: staging ? "main" : "production" });
  const db = postgres("Postgres");

  // Las URLs cruzadas usan la sintaxis de referencias de Railway: backoffice y portal se apuntan entre sí
  // y el DSL no admite referencias circulares entre objetos. Las apps aceptan el dominio sin esquema.
  const dominio = (servicio: string) => `\${{${servicio}.RAILWAY_PUBLIC_DOMAIN}}`;

  const backoffice = service("backoffice", {
    source: fuente,
    build: {
      buildCommand: "npm run db:generate && npm run build -w @nailnet/backoffice",
      watchPatterns: [...COMUNES, "/apps/backoffice/**", "/packages/**", "/brand/**", "/docs/manual/**"],
    },
    start: "npm run start -w @nailnet/backoffice",
    // Una sola app migra (y en staging carga la demo, idempotente) antes de cada deploy; si falla, no se publica.
    preDeploy: staging ? "npm run db:migrate && npm run db:seed" : "npm run db:migrate",
    healthcheck: "/api/health",
    env: {
      DATABASE_URL: db.env.DATABASE_URL,
      NAILNET_AMBIENTE: ambiente,
      NEXT_PUBLIC_SENTRY_DSN: SENTRY_DSN.backoffice,
      SENTRY_AUTH_TOKEN: preserve(),
      // Llavero de cifrado de credenciales por sede (doc 11). Se genera una vez y se carga en Railway;
      // nunca en el repo. preserve() mantiene el valor que ya está cargado.
      NAILNET_CLAVES_CIFRADO: preserve(),
      NAILNET_CLAVE_ACTIVA: preserve(),
      // Aplicación de Mercado Pago de NailNet (doc 23): las sedes vinculan su cuenta por OAuth contra
      // ella y Mercado Pago firma las notificaciones con su clave. Se cargan a mano en Railway.
      MP_APP_ID: preserve(),
      MP_CLIENT_SECRET: preserve(),
      MP_WEBHOOK_SECRET: preserve(),
      // P03 (doc 24): firma del webhook de entrega de Resend, y si se ofrece «Recuperar acceso» (`true`
      // recién cuando el worker tiene RESEND_API_KEY y el dominio del remitente está verificado).
      RESEND_WEBHOOK_SECRET: preserve(),
      RECUPERACION_POR_EMAIL: preserve(),
      CUENTA_CLIENTE_POR_EMAIL: preserve(),
      // Facturante (doc 36): URL del ambiente PRUEBA. En staging apunta a sync.facturante.com porque la cuenta
      // de testing de Facturante no responde; ahí se emiten comprobantes REALES. Vacía = synctest.
      FACTURANTE_URL_PRUEBA: preserve(),
      PORTAL_ORIGIN: dominio("booking"),
      // Railway pone la IP real del cliente en X-Real-IP; X-Forwarded-For la puede inventar el cliente.
      TRUST_PROXY: "true",
      CLIENTE_IP_HEADER: "x-real-ip",
      ...(staging ? { ALLOW_DEMO_SEED: "true" } : {}),
    },
  });

  const booking = service("booking", {
    source: fuente,
    build: {
      buildCommand: "npm run build -w @nailnet/booking",
      watchPatterns: [...COMUNES, "/apps/booking/**", "/packages/contracts/**", "/brand/**"],
    },
    start: "npm run start -w @nailnet/booking",
    healthcheck: "/",
    env: {
      // Variables públicas: Vite las incrusta en el bundle durante el build. Nunca secretos.
      VITE_API_URL: dominio("backoffice"),
      VITE_ORGANIZACION: staging ? "demo" : preserve(),
      // Pixel de Meta (doc 46): cargado a mano, solo en producción.
      VITE_META_PIXEL_ID: preserve(),
      VITE_SENTRY_DSN: SENTRY_DSN.booking,
      VITE_SENTRY_ENVIRONMENT: staging ? "staging" : "production",
      // Mismo token que el backoffice, por referencia.
      SENTRY_AUTH_TOKEN: "${{backoffice.SENTRY_AUTH_TOKEN}}",
    },
  });

  const worker = service("worker", {
    source: fuente,
    build: {
      buildCommand: "npm run db:generate && npm run build -w @nailnet/worker",
      watchPatterns: [...COMUNES, "/apps/worker/**", "/packages/**"],
    },
    start: "npm run start -w @nailnet/worker",
    // /health es liveness; /ready (estado de la cola) queda para alertas, no para cortar deploys.
    healthcheck: "/health",
    env: {
      DATABASE_URL: db.env.DATABASE_URL,
      // Railway llega al healthcheck por la red del contenedor; localmente el default sigue siendo 127.0.0.1.
      HOST: "0.0.0.0",
      // R04: el worker consulta pagos con las credenciales de cada sede. Mismo llavero que el
      // backoffice, por referencia: se carga una sola vez y nunca se copia.
      NAILNET_CLAVES_CIFRADO: "${{backoffice.NAILNET_CLAVES_CIFRADO}}",
      NAILNET_CLAVE_ACTIVA: "${{backoffice.NAILNET_CLAVE_ACTIVA}}",
      // Renovación de los tokens OAuth de las sedes.
      MP_APP_ID: "${{backoffice.MP_APP_ID}}",
      MP_CLIENT_SECRET: "${{backoffice.MP_CLIENT_SECRET}}",
      // Facturante: misma URL que el backoffice (el worker es el que emite).
      FACTURANTE_URL_PRUEBA: "${{backoffice.FACTURANTE_URL_PRUEBA}}",
      // P03 (doc 24): emails transaccionales. Se cargan a mano; sin API key, staging simula los envíos
      // y producción los deja pendientes en la cola hasta configurarla.
      RESEND_API_KEY: preserve(),
      RESEND_FROM: preserve(),
      RESEND_REPLY_TO: preserve(),
      // Botón «Cancelar turno» de los emails (doc 68): el mismo portal que conoce el backoffice.
      PORTAL_ORIGIN: "${{backoffice.PORTAL_ORIGIN}}",
      // Conversiones de Meta (doc 46): solo en producción. El token es secreto.
      META_PIXEL_ID: preserve(),
      META_ACCESS_TOKEN: preserve(),
      META_TEST_EVENT_CODE: preserve(),
      ...(staging ? { EMAIL_SIMULADO: "true" } : {}),
      NAILNET_AMBIENTE: ambiente,
      SENTRY_DSN: SENTRY_DSN.worker,
    },
  });

  return project("Nailnet", {
    resources: [...group("Apps", [backoffice, booking, worker]), db],
  });
});

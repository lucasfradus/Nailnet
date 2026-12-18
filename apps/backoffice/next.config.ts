import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
const config: NextConfig = {
  // El navegador no ve NAILNET_AMBIENTE: se copia en el build para que Sentry separe staging de producción.
  env: { NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.NAILNET_AMBIENTE ?? "" },
  transpilePackages: ["@nailnet/contracts", "@nailnet/database", "@nailnet/domain", "@nailnet/integrations"],
  serverExternalPackages: ["@prisma/adapter-pg", "pg"],
  poweredByHeader: false,
  // Fotos de servicios y profesionales (8 MB de imagen más el resto del formulario).
  experimental: { serverActions: { bodySizeLimit: "9mb" } },
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "same-origin" },
    ] }];
  },
};
// Sube los source maps a Sentry solo cuando el build tiene SENTRY_AUTH_TOKEN (Railway); sin él, el build sigue
// igual y los stacks del navegador quedan minificados. El release es el commit que despliega Railway.
export default withSentryConfig(config, {
  org: "nailnet",
  project: "nailnet-backoffice",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  release: { name: process.env.RAILWAY_GIT_COMMIT_SHA },
  widenClientFileUpload: true,
  silent: !process.env.CI && !process.env.RAILWAY_ENVIRONMENT_NAME,
  telemetry: false,
});

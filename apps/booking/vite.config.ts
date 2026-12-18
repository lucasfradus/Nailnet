import { sentryVitePlugin } from "@sentry/vite-plugin";
import { defineConfig } from "vite";

// Source maps para Sentry (doc 47): solo si el build tiene SENTRY_AUTH_TOKEN (Railway). Se suben y se borran de
// dist/ antes de servirlo, así nunca quedan publicados. Sin token, el build es el de siempre, sin mapas.
const token = process.env.SENTRY_AUTH_TOKEN;

export default defineConfig({
  build: { sourcemap: token ? "hidden" : false },
  plugins: token ? [sentryVitePlugin({
    org: "nailnet",
    project: "nailnet-booking",
    authToken: token,
    release: { name: process.env.RAILWAY_GIT_COMMIT_SHA },
    sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] },
    telemetry: false,
  })] : [],
});

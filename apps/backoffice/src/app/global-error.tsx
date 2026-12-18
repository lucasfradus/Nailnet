"use client";
import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

// Último recurso: un error que rompe el layout raíz. Reemplaza toda la página, así que trae su propio <html>.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { Sentry.captureException(error); }, [error]);
  return <html lang="es"><body>
    <section className="panel">
      <h1>Algo salió mal</h1>
      <p className="intro">Ya nos llegó el aviso del error.{error.digest ? ` Código: ${error.digest}.` : ""}</p>
      <p><button onClick={reset}>Reintentar</button></p>
    </section>
  </body></html>;
}

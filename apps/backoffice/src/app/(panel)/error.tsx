"use client";
import * as Sentry from "@sentry/nextjs";
import Link from "next/link";
import { useEffect } from "react";

// Errores de servidor no muestran detalles internos; Next solo expone el digest para correlacionar logs.
export default function ErrorPanel({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // Con digest, el error vino del servidor y ya lo reportó onRequestError (instrumentation.ts).
  useEffect(() => { if (!error.digest) Sentry.captureException(error); }, [error]);
  return <section className="panel">
    <h1>No pudimos completar la operación</h1>
    <p className="intro">Puede que no tengas permiso sobre lo que pediste o que haya cambiado mientras tanto.{error.digest ? ` Código: ${error.digest}.` : ""}</p>
    <p className="en-linea"><button onClick={reset}>Reintentar</button><Link href="/">Volver al inicio</Link></p>
  </section>;
}

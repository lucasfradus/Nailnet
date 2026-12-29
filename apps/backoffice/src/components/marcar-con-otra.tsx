"use client";
import { useState, useTransition } from "react";
import { accionVieneConOtra } from "@/app/(panel)/agenda/acciones-sumar";

/** «Viene con otra persona» en el menú de un turno (doc 63): un toque la marca o la quita. */
export function MarcarConOtra({ reservaId, marcado }: { reservaId: string; marcado: boolean }) {
  const [error, setError] = useState<string>();
  const [pendiente, iniciar] = useTransition();
  return <>
    <button role="menuitemcheckbox" type="button" aria-checked={marcado} disabled={pendiente}
      onClick={() => iniciar(async () => setError((await accionVieneConOtra(reservaId, !marcado))?.error))}>{marcado ? "✓ " : ""}Viene con otra persona</button>
    {error && <p className="menu-turno-error" role="alert">{error}</p>}
  </>;
}

"use client";
import { useRef, useState } from "react";

/** La dirección del conector en un campo de solo lectura, con botón para copiarla. */
export function CopiarDireccion({ valor }: { valor: string }) {
  const campo = useRef<HTMLInputElement>(null);
  const [estado, setEstado] = useState<"" | "copiada" | "manual">("");
  const avisar = (e: typeof estado) => { setEstado(e); setTimeout(() => setEstado(""), 3000); };
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(valor);
      avisar("copiada");
    } catch {
      // Sin permiso de portapapeles: se selecciona el texto y se prueba la copia clásica; si tampoco anda, Ctrl+C.
      campo.current?.select();
      avisar(document.execCommand("copy") ? "copiada" : "manual");
    }
  };
  return <div className="en-linea asistente-direccion">
    <input ref={campo} readOnly value={valor} aria-label="Dirección del conector" onFocus={e => e.currentTarget.select()} />
    <button type="button" className="secundario" onClick={copiar}>{estado === "copiada" ? "Copiada" : "Copiar"}</button>
    <span className="ayuda" role="status">{estado === "manual" ? "Quedó seleccionada: copiala con Ctrl+C." : ""}</span>
  </div>;
}

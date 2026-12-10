"use client";
import { useState } from "react";

/**
 * Lee un importe como lo escribe recepción: «15000», «15.000», «15.000,50», «15000.5» o «$ 15.000».
 * Devuelve «15000.50» (lo que espera el servidor) o null si no se entiende.
 */
export function normalizarImporte(texto: string): string | null {
  let t = texto.replace(/[\s$]/g, "");
  if (!t) return null;
  if (t.includes(".") && t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (t.includes(",")) t = /^\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, "") : t.replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ""); // puntos de miles
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(t)) return null;
  const [entero, dec = ""] = t.split(".");
  return `${BigInt(entero!)}.${dec.padEnd(2, "0")}`;
}
const aCentavos = (s: string) => { const [e, d] = s.split("."); return BigInt(e!) * 100n + BigInt((d ?? "").padEnd(2, "0").slice(0, 2)); };
const pesos = (c: bigint) => { const a = c < 0n ? -c : c; return `$ ${(a / 100n).toLocaleString("es-AR")}${a % 100n ? `,${(a % 100n).toString().padStart(2, "0")}` : ""}`; };

/**
 * Conteo del cierre: muestra mientras se escribe si sobra o falta efectivo respecto de lo esperado. Las
 * dos cosas pasan (un vuelto mal dado, una propina que quedó en la caja) y el cierre se acepta igual; lo
 * único que se pide es explicar la diferencia en las observaciones.
 */
export function CamposCierre({ esperado }: { esperado: string }) {
  const [texto, setTexto] = useState("");
  const normal = normalizarImporte(texto);
  const diferencia = normal === null ? null : aCentavos(normal) - aCentavos(esperado);
  const hay = diferencia !== null && diferencia !== 0n;

  return <>
    <input type="hidden" name="contado" value={normal ?? ""} />
    <label>Efectivo contado ($)
      <input value={texto} onChange={e => setTexto(e.target.value)} required inputMode="decimal" autoComplete="off" placeholder="Ej.: 15.000 o 15.000,50"
        aria-invalid={texto !== "" && normal === null} />
    </label>
    {texto !== "" && normal === null && <p className="alerta error">No se entiende ese importe. Escribilo como 15000, 15.000 o 15.000,50.</p>}
    {diferencia !== null && <p className={`alerta ${hay ? "aviso" : "ok"}`} role="status">
      {!hay ? "Coincide con lo esperado." : `${diferencia < 0n ? "Faltan" : "Sobran"} ${pesos(diferencia)} respecto de lo esperado (${pesos(aCentavos(esperado))}). Podés cerrar igual: contá qué pasó en las observaciones.`}
    </p>}
    <label>Observaciones{hay ? " (obligatorias: explicá la diferencia)" : " (opcional)"}
      <textarea name="observaciones" rows={2} maxLength={500} required={hay} minLength={hay ? 5 : undefined}
        placeholder={hay ? (diferencia! < 0n ? "Ej.: vuelto mal dado a una clienta" : "Ej.: propina que quedó en la caja") : ""} />
    </label>
  </>;
}

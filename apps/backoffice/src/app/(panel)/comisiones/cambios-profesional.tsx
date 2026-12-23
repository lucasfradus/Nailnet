import Link from "next/link";
import type { OrigenCambio, cambiosProfesionalSede } from "@nailnet/database/correcciones-profesional";
import { fechaCorta } from "./vista";

const ORIGEN: Record<OrigenCambio, { etiqueta: string; clase: string }> = {
  AL_COBRAR: { etiqueta: "Al cobrar", clase: "estado-pendiente" },
  QUITADO_Y_AGREGADO: { etiqueta: "Quitado y agregado", clase: "estado-anulada" },
  CORRECCION: { etiqueta: "Corregido después", clase: "estado-completada" },
};
const A_LA_VISTA = 10;

/** Doc 57: cada servicio de la sede que cambió de persona en el período, quién lo cambió y por qué. */
export function CambiosProfesional({ c }: { c: Awaited<ReturnType<typeof cambiosProfesionalSede>> }) {
  const fila = (x: (typeof c.cambios)[number], n: number) => <article key={n} className="fila comision-servicio">
    <div>
      <h2><Link href={`/ventas/${x.ventaId}`}>{x.servicio}</Link>: de {x.de || "—"} a {x.a || "—"}</h2>
      <p>{fechaCorta(x.fecha)} · lo cambió {x.por}{x.ventaAnulada ? " · la venta se anuló" : ""}</p>
      <p className="ayuda">{x.motivo ?? "Sin motivo: se quitó el servicio del turno y se agregó a nombre de otra persona"}</p>
    </div>
    <div className="comision-importe"><span className={`tag ${ORIGEN[x.origen].clase}`}>{ORIGEN[x.origen].etiqueta}</span></div>
  </article>;
  return <>
    <h2 className="subtitulo" id="cambios">Cambios de quién hizo el servicio</h2>
    {!c.cambios.length ? <p className="intro">Ningún servicio cambió de persona en el período.</p> : <>
      <p className="intro">{c.porPersona.map(p => `${p.nombre}: ${[p.alCobrar ? `${p.alCobrar} al cobrar` : "", p.correcciones ? `${p.correcciones} ${p.correcciones === 1 ? "corrección" : "correcciones"}` : ""].filter(Boolean).join(" y ")}`).join(" · ")}</p>
      <div className="tabla">{c.cambios.slice(0, A_LA_VISTA).map(fila)}</div>
      {c.cambios.length > A_LA_VISTA && <details className="desplegable"><summary>Ver los otros {c.cambios.length - A_LA_VISTA}</summary><div className="tabla">{c.cambios.slice(A_LA_VISTA).map(fila)}</div></details>}
    </>}
    <p className="ayuda pie-tabla">Por la fecha del cambio. Para corregir un servicio ya cobrado, abrí la venta y tocá «Corregir quién lo hizo».</p>
  </>;
}

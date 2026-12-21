"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { BuscadorServicio, type ServicioBuscable } from "@/components/buscador-servicio";

/** `j`: empieza a la vez que el servicio anterior (doc 49), con otra persona del staff. */
type Par = { s: string; p: string; j: boolean };

/**
 * Paso «¿Qué se hace?» de Nuevo turno: un buscador por servicio (el catálogo es largo), la profesional
 * preferida y, desde el segundo, si va a la vez que el anterior. Cada cambio se vuelca a la URL, que es donde
 * vive el estado de la pantalla: así horarios y resumen se recalculan en el servidor con lo elegido.
 */
export function ServiciosTurno({ servicios, profesionales, pares: inicial, maximo, base }: {
  servicios: ServicioBuscable[]; profesionales: { id: string; nombre: string }[]; pares: Par[]; maximo: number;
  /** Resto del estado de la pantalla (fecha, cliente…), sin servicios ni horario: cambiar el servicio invalida el horario. */
  base: string;
}) {
  const router = useRouter();
  const [pares, setPares] = useState<Par[]>(inicial);
  const [cargando, iniciar] = useTransition();
  const filas = Math.min(maximo, pares.filter(x => x.s).length + 1);

  const aplicar = (nuevos: Par[]) => {
    // El primero nunca va «a la vez» (no hay anterior): al quitar uno, el que queda primero pierde la marca.
    const limpios = nuevos.filter(x => x.s).map((x, i) => (i === 0 ? { ...x, j: false } : x));
    setPares(limpios);
    const u = new URLSearchParams(base);
    limpios.forEach(x => { u.append("s", x.s); u.append("p", x.p); u.append("j", x.j ? "1" : "0"); });
    iniciar(() => router.replace(`/agenda/nuevo?${u}`, { scroll: false }));
  };
  const cambiar = (i: number, cambio: Partial<Par>) => {
    const nuevos = Array.from({ length: Math.max(pares.length, i + 1) }, (_, n) => pares[n] ?? { s: "", p: "", j: false });
    nuevos[i] = { ...nuevos[i]!, ...cambio };
    aplicar(nuevos);
  };

  return <div className="servicios" aria-busy={cargando}>
    {Array.from({ length: filas }, (_, i) => {
      const par = pares[i] ?? { s: "", p: "", j: false };
      return <div key={i} className="servicio-fila">
        <BuscadorServicio id={`s_${i}`} servicios={servicios} valor={par.s}
          placeholder={i === 0 ? "Buscá un servicio…" : "+ Agregar otro servicio"}
          onElegir={s => cambiar(i, { s, p: s ? par.p : "", j: s ? par.j : false })} />
        <select value={par.p} onChange={e => cambiar(i, { p: e.target.value })} disabled={!par.s} aria-label={`Staff para el servicio ${i + 1}`}>
          <option value="">Cualquiera del staff</option>
          {profesionales.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </select>
        {i > 0 && par.s && <label className="check" title="Empieza junto con el servicio de arriba, con otra persona del staff">
          <input type="checkbox" checked={par.j} onChange={e => cambiar(i, { j: e.target.checked })} />A la vez que el anterior
        </label>}
      </div>;
    })}
  </div>;
}

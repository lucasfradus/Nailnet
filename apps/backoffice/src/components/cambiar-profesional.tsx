"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { accionCambiarProfesional, accionOpcionesCambio, type OpcionesCambio } from "@/app/(panel)/agenda/acciones-profesional";

/**
 * «Cambiar profesional» (doc 43): pasa un servicio reservado a otra profesional, en el mismo horario. Al abrirlo
 * pide quién lo puede tomar (primero las libres); las ocupadas se ven pero no se eligen. Cambiar el horario
 * sigue siendo «Reprogramar».
 */
export function CambiarProfesional({ itemId, servicio, alCambiar, abierto }: {
  itemId: string; servicio?: string;
  /** Agenda: se muestra ya abierto, sin el título desplegable (lo abre el menú «Más»). */
  abierto?: boolean;
  /** Doc 48: algo más que hacer después de cambiarla (en Reservas web, dar el aviso por visto). */
  alCambiar?: () => Promise<void>;
}) {
  const router = useRouter();
  const [datos, setDatos] = useState<OpcionesCambio | null>(null);
  const [elegida, setElegida] = useState("");
  const [resultado, setResultado] = useState<{ error?: string; ok?: string }>();
  const [pendiente, iniciar] = useTransition();

  const abrir = (abierto: boolean) => {
    if (!abierto || datos) return;
    iniciar(async () => {
      const r = await accionOpcionesCambio(itemId);
      setDatos(r);
      setElegida(r.opciones?.find(o => o.libre)?.id ?? "");
    });
  };
  const cambiar = (e: React.FormEvent) => {
    e.preventDefault();
    if (!elegida) return;
    iniciar(async () => {
      const r = await accionCambiarProfesional(itemId, elegida);
      setResultado(r);
      if (r?.ok) { setDatos(null); await alCambiar?.(); router.refresh(); }
    });
  };
  const libres = datos?.opciones?.filter(o => o.libre) ?? [];
  // Abierto desde el menú «Más» de la Agenda: carga las opciones al montarse.
  useEffect(() => { if (abierto) abrir(true); }, []);

  // data-pausa-refresco: mientras está abierto, el refresco automático de la pantalla espera (doc 48).
  return <details className={`cambiar-profesional${abierto ? " en-panel" : ""}`} open={abierto || undefined} data-pausa-refresco onToggle={e => abrir(e.currentTarget.open)}>
    <summary>Cambiar profesional{servicio ? ` · ${servicio}` : ""}</summary>
    {pendiente && !datos && <p className="ayuda">Buscando quién está libre…</p>}
    {datos?.error && <p className="alerta error" role="alert">{datos.error}</p>}
    {datos?.opciones && <form className="en-linea" onSubmit={cambiar}>
      <select value={elegida} onChange={e => setElegida(e.target.value)} aria-label="Nueva profesional" disabled={!libres.length}>
        {!libres.length && <option value="">Nadie más está libre a esa hora</option>}
        {datos.opciones.map(o => <option key={o.id} value={o.id} disabled={!o.libre}>{o.nombre}{o.libre ? "" : " · no está libre"}</option>)}
      </select>
      <button disabled={pendiente || !elegida}>{pendiente ? "…" : "Cambiar"}</button>
      <span className="ayuda">Hoy la hace {datos.actual}. Mismo horario; no se le avisa a la clienta.</span>
    </form>}
    {resultado?.error && <p className="alerta error" role="alert">{resultado.error}</p>}
    {resultado?.ok && <p className="alerta ok" role="status">{resultado.ok}</p>}
  </details>;
}

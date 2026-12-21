"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BuscadorServicio } from "@/components/buscador-servicio";
import { accionCambiarServicio, accionOpcionesSumar, type OpcionesSumar } from "@/app/(panel)/agenda/acciones-sumar";

/**
 * «Cambiar servicio» (doc 49): la clienta se equivocó al reservar (pidió manos y era pies). Mismo horario, otro
 * servicio; sin elegir, lo sigue haciendo la misma persona si puede. Al abrirlo pide el catálogo y el staff;
 * la validación la hace el servidor al confirmar. Cambiar el horario sigue siendo «Reprogramar».
 */
export function CambiarServicio({ reservaId, itemId, servicio, abierto }: { reservaId: string; itemId: string; servicio?: string; abierto?: boolean }) {
  const router = useRouter();
  const [datos, setDatos] = useState<OpcionesSumar | null>(null);
  const [servicioId, setServicioId] = useState("");
  const [profesionalId, setProfesionalId] = useState("");
  const [resultado, setResultado] = useState<{ error?: string; ok?: string }>();
  const [pendiente, iniciar] = useTransition();

  const abrir = (abierto: boolean) => {
    if (!abierto || datos) return;
    iniciar(async () => setDatos(await accionOpcionesSumar(reservaId)));
  };
  const cambiar = (e: React.FormEvent) => {
    e.preventDefault();
    if (!servicioId) return;
    iniciar(async () => {
      const r = await accionCambiarServicio({ itemId, servicioId, profesionalId });
      setResultado(r);
      if (r?.ok) { setDatos(null); setServicioId(""); setProfesionalId(""); router.refresh(); }
    });
  };
  // Abierto desde el menú «Más» de la Agenda: carga las opciones al montarse.
  useEffect(() => { if (abierto) abrir(true); }, []);

  // data-pausa-refresco: mientras está abierto, el refresco automático de la pantalla espera (doc 48).
  return <details className={`cambiar-profesional cambiar-servicio${abierto ? " en-panel" : ""}`} open={abierto || undefined} data-pausa-refresco onToggle={e => abrir(e.currentTarget.open)}>
    <summary>Cambiar servicio{servicio ? ` · ${servicio}` : ""}</summary>
    {pendiente && !datos && <p className="ayuda">Cargando…</p>}
    {datos?.error && <p className="alerta error" role="alert">{datos.error}</p>}
    {datos?.servicios && <form className="formulario" onSubmit={cambiar}>
      <BuscadorServicio id={`cambiar-${itemId}`} servicios={datos.servicios} valor={servicioId} placeholder="Buscá el servicio correcto…" onElegir={setServicioId} />
      <div className="en-linea">
        <select value={profesionalId} onChange={e => setProfesionalId(e.target.value)} aria-label="Staff">
          <option value="">La misma, o cualquiera libre</option>
          {datos.profesionales!.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </select>
        <button disabled={pendiente || !servicioId}>{pendiente ? "…" : "Cambiar"}</button>
      </div>
      <p className="ayuda">Mismo horario. Precio de lista del servicio nuevo; la seña no cambia y no se le avisa a la clienta.</p>
    </form>}
    {resultado?.error && <p className="alerta error" role="alert">{resultado.error}</p>}
    {resultado?.ok && <p className="alerta ok" role="status">{resultado.ok}</p>}
  </details>;
}

"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BuscadorServicio } from "@/components/buscador-servicio";
import { accionOpcionesSumar, accionSumarAReserva, type OpcionesSumar } from "@/app/(panel)/agenda/acciones-sumar";

/**
 * «+ Sumar servicio» (doc 49): agrega un servicio a un turno reservado que todavía no empezó, a continuación o
 * a la vez que uno de sus servicios, con otra persona del staff. Al abrirlo pide catálogo, staff y los
 * servicios del turno; la validación (quién está libre, si entra) la hace el servidor al confirmar. Una
 * atención ya empezada se suma desde Recepción.
 */
export function SumarServicio({ reservaId, abierto }: { reservaId: string; abierto?: boolean }) {
  const router = useRouter();
  const [datos, setDatos] = useState<OpcionesSumar | null>(null);
  const [servicioId, setServicioId] = useState("");
  const [profesionalId, setProfesionalId] = useState("");
  const [aLaVezDe, setALaVezDe] = useState("");
  const [resultado, setResultado] = useState<{ error?: string; ok?: string }>();
  const [pendiente, iniciar] = useTransition();

  const abrir = (abierto: boolean) => {
    if (!abierto || datos) return;
    iniciar(async () => setDatos(await accionOpcionesSumar(reservaId)));
  };
  const sumar = (e: React.FormEvent) => {
    e.preventDefault();
    if (!servicioId) return;
    iniciar(async () => {
      const r = await accionSumarAReserva({ reservaId, servicioId, profesionalId, aLaVezDe });
      setResultado(r);
      if (r?.ok) { setDatos(null); setServicioId(""); setProfesionalId(""); setALaVezDe(""); router.refresh(); }
    });
  };
  // Abierto desde el menú «Más» de la Agenda: carga las opciones al montarse.
  useEffect(() => { if (abierto) abrir(true); }, []);

  // data-pausa-refresco: mientras está abierto, el refresco automático de la pantalla espera (doc 48).
  return <details className={`sumar-servicio${abierto ? " en-panel" : ""}`} open={abierto || undefined} data-pausa-refresco onToggle={e => abrir(e.currentTarget.open)}>
    <summary>+ Sumar servicio</summary>
    {pendiente && !datos && <p className="ayuda">Cargando…</p>}
    {datos?.error && <p className="alerta error" role="alert">{datos.error}</p>}
    {datos?.servicios && <form className="formulario" onSubmit={sumar}>
      <BuscadorServicio id={`sumar-${reservaId}`} servicios={datos.servicios} valor={servicioId} placeholder="Buscá el servicio a sumar…" onElegir={setServicioId} />
      <div className="en-linea">
        <select value={aLaVezDe} onChange={e => setALaVezDe(e.target.value)} aria-label="Cuándo">
          <option value="">A continuación ({datos.continuacion})</option>
          {datos.items!.map(i => <option key={i.id} value={i.id}>A la vez que {i.servicio} ({i.inicio})</option>)}
        </select>
        <select value={profesionalId} onChange={e => setProfesionalId(e.target.value)} aria-label="Staff">
          <option value="">Cualquiera del staff</option>
          {datos.profesionales!.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </select>
        <button disabled={pendiente || !servicioId}>{pendiente ? "…" : "Sumar"}</button>
      </div>
      <p className="ayuda">Misma reserva y una sola comanda. Precio de lista, sin seña extra; no se le avisa a la clienta.</p>
    </form>}
    {resultado?.error && <p className="alerta error" role="alert">{resultado.error}</p>}
    {resultado?.ok && <p className="alerta ok" role="status">{resultado.ok}</p>}
  </details>;
}

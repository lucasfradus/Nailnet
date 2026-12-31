"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { accionCancelarTurno, accionQuitarServicio } from "@/app/(panel)/agenda/acciones-sumar";
import type { Estado } from "@/components/formulario";

/**
 * Formulario con motivo obligatorio y confirmación, en un desplegable (Reservas web) o abierto en el panel de la
 * Agenda. El servidor vuelve a validar todo al confirmar.
 */
function ConMotivo({ titulo, boton, confirmar, ayuda, abierto, enviar }: {
  titulo: string; boton: string; confirmar: string; ayuda: string; abierto?: boolean; enviar: (motivo: string) => Promise<Estado>;
}) {
  const router = useRouter();
  const [motivo, setMotivo] = useState("");
  const [resultado, setResultado] = useState<Estado>();
  const [pendiente, iniciar] = useTransition();
  const mandar = (e: React.FormEvent) => {
    e.preventDefault();
    if (!motivo.trim() || !window.confirm(confirmar)) return;
    iniciar(async () => {
      const r = await enviar(motivo);
      setResultado(r);
      if (r?.ok) { setMotivo(""); router.refresh(); }
    });
  };
  // data-pausa-refresco: mientras está abierto, el refresco automático de la pantalla espera (doc 48).
  return <details className={`cambiar-profesional quitar-servicio${abierto ? " en-panel" : ""}`} open={abierto || undefined} data-pausa-refresco>
    <summary>{titulo}</summary>
    <form className="formulario" onSubmit={mandar}>
      <div className="en-linea">
        <input value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Motivo" required maxLength={300} aria-label={`Motivo: ${titulo}`} />
        <button className="secundario peligro" disabled={pendiente || !motivo.trim()}>{pendiente ? "…" : boton}</button>
      </div>
      <p className="ayuda">{ayuda}</p>
    </form>
    {resultado?.error && <p className="alerta error" role="alert">{resultado.error}</p>}
    {resultado?.ok && <p className="alerta ok" role="status">{resultado.ok}</p>}
  </details>;
}

/** «Quitar servicio» (doc 54): saca un servicio de un turno que tiene varios. */
export function QuitarServicio({ itemId, servicio, abierto }: { itemId: string; servicio: string; abierto?: boolean }) {
  return <ConMotivo titulo={`Quitar ${servicio}`} boton="Quitar" abierto={abierto}
    confirmar={`¿Quitar ${servicio} del turno? Ese horario se libera en el acto.`}
    ayuda="Los otros servicios quedan en su horario. La seña pagada no cambia y no se le avisa a la clienta."
    enviar={motivo => accionQuitarServicio({ itemId, motivo })} />;
}

/** «Cancelar turno» en Reservas web (doc 54): cancela la reserva entera, como en la Agenda. */
export function CancelarTurno({ reservaId }: { reservaId: string }) {
  return <ConMotivo titulo="Cancelar turno" boton="Cancelar turno"
    confirmar="¿Cancelar el turno completo? El horario se libera en el acto."
    ayuda="Le llega el email de cancelación a la clienta. Si pagó seña, queda a su favor para la próxima visita."
    enviar={motivo => accionCancelarTurno({ reservaId, motivo })} />;
}

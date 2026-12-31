import { useState } from "react";
import { plazoCancelacion, type TurnoACancelar } from "@nailnet/contracts/publico";
import { api, ErrorApi, useCarga } from "./api";
import { dinero, fechaLarga, hora } from "./formato";
import { Paso } from "./pasos";

const mensaje = (e: unknown) => (e instanceof Error ? e.message : "No pudimos cancelar el turno. Probá de nuevo.");

/** Enlace a WhatsApp de la sede con el motivo escrito. Sin WhatsApp cargado, solo el texto. */
export function EscribirASede({ whatsapp, sede, texto }: { whatsapp: TurnoACancelar["sede"]["whatsapp"]; sede: string; texto: string }) {
  if (!whatsapp) return <p className="ayuda">Comunicate con Sicurella {sede}.</p>;
  return <a className="secundario" href={`${whatsapp.url}?text=${encodeURIComponent(texto)}`} target="_blank" rel="noreferrer">Escribir por WhatsApp</a>;
}

/** Página del enlace «Cancelar turno» del email (doc 68). Abrirla solo muestra el turno: cancela el botón. */
export function CancelarDesdeEmail({ enlace, onSalir }: { enlace: string; onSalir: () => void }) {
  const carga = useCarga(s => api.turnoACancelar(enlace, s), [enlace]);
  const [cancelado, setCancelado] = useState<TurnoACancelar | null>(null);
  const [estado, setEstado] = useState<{ enCurso?: boolean; error?: string }>({});
  const reservar = <button type="button" className="secundario" onClick={onSalir}>Reservar otro turno</button>;

  if (carga.cargando && !carga.datos) return <p className="cargando" role="status">Buscando tu turno…</p>;
  if (carga.error?.codigo === "NO_ENCONTRADO") return <Paso titulo="Este enlace ya no sirve" ayuda="El turno ya empezó o el enlace está incompleto. Si necesitás ayuda, comunicate con la sede.">{reservar}</Paso>;
  if (carga.error || !carga.datos) return <Paso titulo="Tu turno"><div className="error" role="alert"><p>{carga.error?.message}</p><button type="button" className="secundario" onClick={carga.recargar}>Reintentar</button></div></Paso>;

  const t = cancelado ?? carga.datos;
  const tz = t.sede.timezone, primero = t.items[0]!, varios = t.items.length > 1;
  const cuando = `${fechaLarga(primero.inicio, tz)} a las ${hora(primero.inicio, tz)}`;
  async function cancelar() {
    setEstado({ enCurso: true });
    try { setCancelado(await api.cancelarConEnlace(enlace)); setEstado({}); }
    catch (e) {
      setEstado({ error: mensaje(e) });
      // Pasó el plazo o recepción lo cambió mientras tanto: se vuelve a leer cómo quedó.
      if (e instanceof ErrorApi && e.codigo !== "RED") carga.recargar();
    }
  }
  const detalle = <article className="turno"><div className="turno-cuerpo">
    <strong>{t.items.map(i => i.servicio).join(" + ")}</strong>
    <span className="ticket-cuando">{fechaLarga(primero.inicio, tz)} · {hora(primero.inicio, tz)} h</span>
    {varios
      ? <ol className="secuencia">{t.items.map((i, n) => <li key={n}><strong>{hora(i.inicio, tz)}</strong> {i.servicio} con {i.profesional}</li>)}</ol>
      : <span className="turno-detalle">con {primero.profesional}</span>}
    <span className="turno-detalle">Sicurella {t.sede.nombre}{t.sede.direccion ? ` · ${t.sede.direccion}` : ""}</span>
  </div></article>;

  if (t.estado === "CANCELADA") return <Paso titulo="Tu turno está cancelado">
    {detalle}
    {t.saldoAFavor && <p className="aviso" role="status">Tu seña de {dinero(t.saldoAFavor)} quedó a tu favor en Sicurella {t.sede.nombre}: la descontamos la próxima vez que vengas.</p>}
    <button type="button" className="principal" onClick={onSalir}>Reservar otro turno</button>
  </Paso>;
  if (t.estado === "REPROGRAMADA") return <Paso titulo="Este turno se cambió" ayuda="Este enlace es del horario anterior. Para cancelar el nuevo, usá el botón del último email.">{detalle}{reservar}</Paso>;
  if (!t.puedeCancelar) return <Paso titulo="Este turno ya no se puede cancelar online"
    ayuda={t.estado === "CONFIRMADA" ? `Se puede cancelar online ${plazoCancelacion(t.plazoMinutos)}. Si no podés venir, avisanos.` : undefined}>
    {detalle}
    <EscribirASede whatsapp={t.sede.whatsapp} sede={t.sede.nombre} texto={`¡Hola! No voy a poder ir a mi turno del ${cuando}.`} />
  </Paso>;
  return <Paso titulo={varios ? "¿Cancelás la reserva?" : "¿Cancelás tu turno?"}>
    {detalle}
    <p>{varios ? `Se cancelan los ${t.items.length} servicios y los horarios quedan libres para otra persona.` : "El horario queda libre para otra persona."}{t.sena ? ` Tu seña de ${dinero(t.sena)} queda a tu favor para la próxima vez que vengas a esta sede.` : ""}</p>
    {estado.error && <p className="error" role="alert">{estado.error}</p>}
    <div className="acciones">
      <button type="button" className="peligro" onClick={cancelar} disabled={estado.enCurso}>{estado.enCurso ? "Cancelando…" : varios ? "Sí, cancelar todo" : "Sí, cancelar el turno"}</button>
      <button type="button" className="secundario" onClick={onSalir} disabled={estado.enCurso}>No, mantenerlo</button>
    </div>
  </Paso>;
}

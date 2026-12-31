import Link from "next/link";
import { LARGO_MAXIMO_NOTA, type historialCliente, type ServicioHistorial, type TurnoHistorial, type TurnoPerdido, type VisitaHistorial } from "@nailnet/database/historial-cliente";
import { Formulario } from "@/components/formulario";
import { accionNotaAtencion } from "../acciones";
import { fechaCorta, pesos } from "../ventas/comun";

const A_LA_VISTA = 5;
const SIN_CARGO = { BONIFICADO: "bonificado", GIFT_CARD: "gift card", PACK: "pack" } as const;
const PERDIDO = { AUSENTE: "No vino", CANCELADA: "Cancelado" } as const;
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** Qué se hizo la clienta, cuándo y con quién (doc 65). Sale de los turnos y las ventas; acá solo se carga la nota. */
export function Historial({ clienteId, historial: { resumen: r, visitas, perdidos }, verVentas }: { clienteId: string; historial: Awaited<ReturnType<typeof historialCliente>>; verVentas: boolean }) {
  const variasSedes = new Set([...visitas, ...perdidos].map(v => v.sede)).size > 1;
  const recientes = visitas.slice(0, A_LA_VISTA), anteriores = visitas.slice(A_LA_VISTA);
  return <>
    <h2 className="subtitulo" id="historial">Historial de servicios</h2>
    {!visitas.length ? <p>Todavía no tiene visitas registradas.</p> : <>
      <dl className="historial-resumen">
        <div><dt>Visitas</dt><dd>{r.visitas}</dd></div>
        <div><dt>Última visita</dt><dd>{fechaCorta(r.ultima!)}</dd></div>
        {r.servicio && <div><dt>Lo que más se hace</dt><dd>{r.servicio.nombre} <small>{plural(r.servicio.veces, "vez", "veces")}</small></dd></div>}
        {r.profesional && <div><dt>Con quién más se atiende</dt><dd>{r.profesional.nombre} <small>{plural(r.profesional.veces, "servicio", "servicios")}</small></dd></div>}
      </dl>
      <Visitas visitas={recientes} variasSedes={variasSedes} verVentas={verVentas} clienteId={clienteId} />
      {anteriores.length > 0 && <details><summary>Ver {plural(anteriores.length, "visita anterior", "visitas anteriores")}</summary>
        <Visitas visitas={anteriores} variasSedes={variasSedes} verVentas={verVentas} clienteId={clienteId} />
      </details>}
    </>}
    {perdidos.length > 0 && <details><summary>{[r.ausencias && plural(r.ausencias, "ausencia", "ausencias"), r.cancelaciones && plural(r.cancelaciones, "cancelación", "cancelaciones")].filter(Boolean).join(" · ")}</summary>
      <Perdidos perdidos={perdidos} variasSedes={variasSedes} />
    </details>}
  </>;
}

function Visitas({ visitas, variasSedes, verVentas, clienteId }: { visitas: VisitaHistorial[]; variasSedes: boolean; verVentas: boolean; clienteId: string }) {
  return <div className="tabla">{visitas.map(v => <article key={`${v.sedeId}-${v.fecha}`} className="fila">
    <div className="fila-cabecera"><h3>{fechaCorta(v.fecha)}</h3>{variasSedes && <span className="tag">{v.sede}</span>}</div>
    {v.turnos.map(t => <div key={t.reservaId}><div className="historial-turno">
      <ul>{t.servicios.map((s, n) => <Servicio key={n} s={s} />)}</ul>
      {t.ventaId ? verVentas && <Link href={`/ventas/${t.ventaId}`}>Ver venta</Link> : <span className="ayuda">Sin cobrar</span>}
    </div><Nota t={t} clienteId={clienteId} /></div>)}
  </article>)}</div>;
}

function Servicio({ s }: { s: ServicioHistorial }) {
  return <li><strong>{s.servicio}</strong>{s.profesional && ` con ${s.profesional}`} · {s.sinCargo ? <span className="tag">{SIN_CARGO[s.sinCargo]}</span> : <span className="historial-precio">{pesos(s.precio)}</span>}</li>;
}

function Perdidos({ perdidos, variasSedes }: { perdidos: TurnoPerdido[]; variasSedes: boolean }) {
  return <div className="tabla">{perdidos.map(p => <article key={p.reservaId} className="fila inactiva">
    <div className="fila-cabecera"><h3>{fechaCorta(p.fecha)}</h3><span className="tag">{PERDIDO[p.estado]}</span></div>
    <p>{p.servicios.join(", ")}{variasSedes && ` · ${p.sede}`}</p>
  </article>)}</div>;
}

/** La clave cambia con el texto: al guardar, el formulario se cierra y queda a la vista la nota nueva. */
function Nota({ t, clienteId }: { t: TurnoHistorial; clienteId: string }) {
  return <>
    {t.nota && <p className="historial-nota">{t.nota.texto}<small>{t.nota.autor && `${t.nota.autor} · `}{fechaCorta(t.nota.fecha)}</small></p>}
    {t.puedeAnotar && <details key={t.nota?.texto ?? ""}><summary>{t.nota ? "Editar nota" : "Agregar nota"}</summary>
      <Formulario accion={accionNotaAtencion} boton="Guardar nota" conservar>
        <input type="hidden" name="clienteId" value={clienteId} /><input type="hidden" name="reservaId" value={t.reservaId} /><input type="hidden" name="anterior" value={t.nota?.texto ?? ""} />
        <textarea name="texto" defaultValue={t.nota?.texto ?? ""} maxLength={LARGO_MAXIMO_NOTA} rows={2} aria-label="Nota de la visita" placeholder="Tono, forma, diseño…" />
        <p className="ayuda">No registrar datos de salud.{t.nota && " Para borrarla, dejala vacía."}</p>
      </Formulario>
    </details>}
  </>;
}

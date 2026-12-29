import Link from "next/link";
import type { historialCliente, ServicioHistorial, TurnoPerdido, VisitaHistorial } from "@nailnet/database/historial-cliente";
import { fechaCorta, pesos } from "../ventas/comun";

const A_LA_VISTA = 5;
const SIN_CARGO = { BONIFICADO: "bonificado", GIFT_CARD: "gift card" } as const;
const PERDIDO = { AUSENTE: "No vino", CANCELADA: "Cancelado" } as const;
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** Qué se hizo la clienta, cuándo y con quién (doc 65). Sale de los turnos y las ventas; acá no se carga nada. */
export function Historial({ historial: { resumen: r, visitas, perdidos }, verVentas }: { historial: Awaited<ReturnType<typeof historialCliente>>; verVentas: boolean }) {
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
      <Visitas visitas={recientes} variasSedes={variasSedes} verVentas={verVentas} />
      {anteriores.length > 0 && <details><summary>Ver {plural(anteriores.length, "visita anterior", "visitas anteriores")}</summary>
        <Visitas visitas={anteriores} variasSedes={variasSedes} verVentas={verVentas} />
      </details>}
    </>}
    {perdidos.length > 0 && <details><summary>{[r.ausencias && plural(r.ausencias, "ausencia", "ausencias"), r.cancelaciones && plural(r.cancelaciones, "cancelación", "cancelaciones")].filter(Boolean).join(" · ")}</summary>
      <Perdidos perdidos={perdidos} variasSedes={variasSedes} />
    </details>}
  </>;
}

function Visitas({ visitas, variasSedes, verVentas }: { visitas: VisitaHistorial[]; variasSedes: boolean; verVentas: boolean }) {
  return <div className="tabla">{visitas.map(v => <article key={`${v.sedeId}-${v.fecha}`} className="fila">
    <div className="fila-cabecera"><h3>{fechaCorta(v.fecha)}</h3>{variasSedes && <span className="tag">{v.sede}</span>}</div>
    {v.turnos.map(t => <div key={t.reservaId} className="historial-turno">
      <ul>{t.servicios.map((s, n) => <Servicio key={n} s={s} />)}</ul>
      {t.ventaId ? verVentas && <Link href={`/ventas/${t.ventaId}`}>Ver venta</Link> : <span className="ayuda">Sin cobrar</span>}
    </div>)}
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

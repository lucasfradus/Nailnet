import { randomUUID } from "node:crypto";
import Link from "next/link";
import { nombrePrenda, resumenPrendas, type TipoBaja } from "@nailnet/domain/uniformes";
import type { uniformesDePersona } from "@nailnet/database/uniformes";
import { Formulario } from "@/components/formulario";
import { ESTADO_RECIBO } from "../recibos/vista";
import { accionAnularEntrega } from "./acciones";
import { FormBaja } from "./formularios";

type Uniformes = NonNullable<Awaited<ReturnType<typeof uniformesDePersona>>>;
export const fecha = (f: string) => f.split("-").reverse().join("/");
const BAJA: Record<TipoBaja, string> = { DEVOLUCION: "devolvió, volvió al stock", DESCARTE: "devolvió, se descartó", ROTURA: "se rompió", PERDIDA: "perdió" };

/** Qué tiene hoy una persona y su historial (doc 61). Los botones salen solo donde quien mira puede operar. */
export function UniformesPersona({ u, hoy, propio = false }: { u: Uniformes; hoy: string; propio?: boolean }) {
  return <>
    <h2 className="subtitulo">{propio ? "Tenés hoy" : "Tiene hoy"}</h2>
    {u.tiene.length ? <div className="resumen indicadores">{u.tiene.map(p => <article key={nombrePrenda(p)} className="fila"><p>{nombrePrenda(p)}</p><strong>{p.cantidad}</strong></article>)}</div>
      : <p className="intro">Sin uniforme.</p>}
    {u.ultimaEntrega && <p className="ayuda">Última entrega: {fecha(u.ultimaEntrega)}.</p>}

    <h2 className="subtitulo">Historial</h2>
    <div className="tabla">
      {u.entregas.map(e => <article key={e.id} id={e.id} className={e.anulada ? "fila inactiva" : "fila"}>
        <div className="fila-cabecera">
          <h2>{!e.anterior ? "Entrega" : propio ? "Ya lo tenías" : "Ya lo tenía"} · {fecha(e.fecha)}</h2>
          {e.recibo ? <Link href={`/recibos/${e.recibo.id}`} className={`tag ${ESTADO_RECIBO[e.recibo.estado].clase}`}>Recibo: {ESTADO_RECIBO[e.recibo.estado].etiqueta.toLowerCase()}</Link>
            : e.anulada && <span className="tag estado-anulada">Anulada</span>}
        </div>
        <p>{e.sede} · {resumenPrendas(e.prendas)}{e.nota ? ` · ${e.nota}` : ""}</p>
        {e.anulada && <p className="ayuda">Anulada: {e.anulada.motivo}</p>}
        {e.prendas.some(p => p.bajas.length) && <ul className="lista-simple">{e.prendas.flatMap(p => p.bajas.map(b => <li key={b.id}>
          {fecha(b.fecha)} · {nombrePrenda(p)} × {b.cantidad}: {BAJA[b.tipo]}{b.motivo ? ` (${b.motivo})` : ""}</li>))}</ul>}
        {e.puede.darDeBaja && <details><summary>Devolución, rotura o pérdida</summary>
          {e.prendas.filter(p => p.quedan > 0).map(p => { const id = randomUUID(); return <div key={p.itemId} className="uniforme-baja">
            <h3>{nombrePrenda(p)} <small>tiene {p.quedan}</small></h3>
            <FormBaja key={id} id={id} itemId={p.itemId} nombre={nombrePrenda(p)} quedan={p.quedan} desde={e.fecha} hoy={hoy} />
          </div>; })}
        </details>}
        {e.puede.anular && <details><summary>Anular: está mal cargada</summary>
          <Formulario accion={accionAnularEntrega} boton="Anular entrega" className="en-linea" secundario confirmar={e.anterior ? "¿Anular esta carga? No se puede deshacer." : "¿Anular esta entrega? Las prendas vuelven al stock. No se puede deshacer."}>
            <input type="hidden" name="entregaId" value={e.id} />
            <input name="motivo" required minLength={3} maxLength={300} placeholder="Motivo (obligatorio)" aria-label="Motivo de la anulación" />
          </Formulario>
        </details>}
      </article>)}
      {!u.entregas.length && <p>Todavía no hay entregas.</p>}
    </div>
  </>;
}

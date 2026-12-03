import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ESTADOS_GIFT_CARD } from "@nailnet/domain/gift-cards";
import { listarGiftCards } from "@nailnet/database/gift-cards";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { PestanasVentas, pesos } from "../comun";

export const metadata: Metadata = { title: "Gift cards · Sicurella" };

/** Gift cards de la sede (doc 35): las más nuevas primero, con lo que les queda por canjear. */
export default async function GiftCards() {
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verVentas || !sede) notFound();
  const lista = await listarGiftCards(db(), sesion.usuario.id, organizacion.id, sede.id);
  const fecha = (d: Date) => d.toLocaleDateString("es-AR", { timeZone: sede.timezone });
  return <section className="panel">
    <p className="eyebrow"><Link href="/ventas">VENTAS</Link> · {sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera"><h1>Gift cards</h1><Link className="boton" href="/ventas/gift-cards/nueva">Vender gift card</Link></div>
    <PestanasVentas actual="giftcards" />
    <p className="ayuda">Regalan servicios de esta sede. Vencen a los 6 meses y cada servicio se canjea una vez, al cobrar el turno: «Gift card» en el cobro.</p>
    {!lista.length ? <p className="intro">Todavía no se vendió ninguna gift card en esta sede.</p> : <div className="tabla">{lista.map(g => {
      const pendientes = g.items.filter(i => !i.canjeadoEn).length;
      return <article key={g.id} className="fila">
        <div className="fila-cabecera">
          <h2><Link href={`/ventas/gift-cards/${g.id}`}><code>{g.codigo}</code></Link> · {g.destinatario ?? "sin destinatario"}</h2>
          <span className={`tag${g.estado === "VIGENTE" ? " estado-confirmada" : ""}`}>{ESTADOS_GIFT_CARD[g.estado]}</span>
        </div>
        <p>{g.items.map(i => i.servicio).join(" + ")} · {pesos(g.total)} · de {g.comprador}</p>
        <p className="ayuda">Emitida {fecha(g.emitidaEn)} · vence {fecha(g.venceEn)} · {pendientes ? `le quedan ${pendientes} de ${g.items.length}` : "sin servicios por canjear"}</p>
      </article>;
    })}</div>}
  </section>;
}

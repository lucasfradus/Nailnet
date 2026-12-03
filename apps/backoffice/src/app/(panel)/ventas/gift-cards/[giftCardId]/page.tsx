import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { ESTADOS_GIFT_CARD } from "@nailnet/domain/gift-cards";
import { obtenerGiftCard } from "@nailnet/database/gift-cards";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { pesos } from "../../comun";
import { Imprimir } from "./imprimir";

export const metadata: Metadata = { title: "Gift card · Sicurella" };

/** Una gift card (doc 35): el código para entregar o imprimir y el estado de cada servicio. */
export default async function GiftCard({ params, searchParams }: { params: Promise<{ giftCardId: string }>; searchParams: Promise<{ emitida?: string }> }) {
  const [{ giftCardId }, q] = await Promise.all([params, searchParams]);
  const { sesion, organizacion, sedes, puede } = await requerirOrganizacion();
  if (!puede.verVentas) notFound();
  const g = await obtenerGiftCard(db(), sesion.usuario.id, organizacion.id, giftCardId).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!g) notFound();
  const tz = sedes.find(s => s.id === g.sedeId)?.timezone ?? "America/Argentina/Buenos_Aires";
  const fecha = (d: Date) => d.toLocaleDateString("es-AR", { timeZone: tz, day: "numeric", month: "long", year: "numeric" });
  return <section className="panel">
    <p className="eyebrow no-imprimir"><Link href="/ventas/gift-cards">GIFT CARDS</Link> · {g.sede.toUpperCase()}</p>
    {q.emitida && <p className="alerta ok no-imprimir" role="status">Gift card vendida y cobrada.{g.email ? ` Le mandamos el código a ${g.email}.` : " Entregá el código impreso o dictalo: no tiene email."}</p>}
    <div className="gift-card">
      <p className="gift-card-marca">Sicurella · {g.sede}</p>
      <p className="gift-card-titulo">Gift card{g.destinatario ? ` para ${g.destinatario}` : ""}</p>
      <p className="gift-card-codigo"><code>{g.codigo}</code></p>
      <p>{g.items.map(i => i.servicio).join(" + ")}</p>
      {g.mensaje && <p className="gift-card-mensaje">«{g.mensaje}»</p>}
      <p className="ayuda">De {g.comprador} · vale solo en {g.sede} hasta el {fecha(g.venceEn)}. Cada servicio se usa una vez.</p>
    </div>
    <div className="acciones no-imprimir"><Imprimir /><Link className="boton secundario" href={`/ventas/${g.ventaId}`}>Ver la venta</Link></div>

    <h2 className="subtitulo no-imprimir">Servicios <span className={`tag${g.estado === "VIGENTE" ? " estado-confirmada" : ""}`}>{ESTADOS_GIFT_CARD[g.estado]}</span></h2>
    <div className="tabla no-imprimir">{g.items.map(i => <article key={i.id} className="fila fila-cabecera">
      <div><h2>{i.servicio}</h2><p className="ayuda">Pagado {pesos(i.precio)}</p></div>
      {i.canjeadoEn ? <span>Canjeado el {fecha(i.canjeadoEn)}{i.ventaCanje ? <> · <Link href={`/ventas/${i.ventaCanje}`}>ver cobro</Link></> : null}</span> : <span className="tag">Disponible</span>}
    </article>)}</div>
  </section>;
}

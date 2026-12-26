import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { recibosDeSede } from "@nailnet/database/recibos-staff";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { ListaRecibos } from "../../recibos/vista";

export const metadata: Metadata = { title: "Recibos de pago · Sicurella" };

/** Doc 60: los recibos de pago de la sede elegida arriba. Abre en los que faltan firmar. */
export default async function Recibos({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const todos = (await searchParams).ver === "todos";
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verComisiones || !sede) notFound();
  const r = await recibosDeSede(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, sinFirmar: !todos }).catch(e => { if (e instanceof AccesoDenegado) notFound(); throw e; });
  return <section className="panel comisiones">
    <p className="eyebrow"><Link href="/comisiones">COMISIONES</Link> · {sede.nombre.toUpperCase()}</p>
    <h1>Recibos de pago</h1>
    <nav className="pestanas" aria-label="Recibos">
      <Link href="/comisiones/recibos" aria-current={todos ? undefined : "page"}>Sin firmar ({r.sinFirmar})</Link>
      <Link href="/comisiones/recibos?ver=todos" aria-current={todos ? "page" : undefined}>Todos</Link>
    </nav>
    {r.lista.length ? <ListaRecibos recibos={r.lista} /> : <p className="intro">{todos ? "Todavía no hay recibos." : "No falta firmar ninguno."}</p>}
    <p className="ayuda pie-tabla">Cada recibo se genera solo cuando el dueño marca pagada una liquidación. Las pagadas antes de que existieran los recibos no tienen uno. Que falte una firma no frena el próximo pago.{r.lista.length === 200 ? " Se muestran los últimos 200." : ""}</p>
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ESTADOS_PACK } from "@nailnet/domain/packs";
import { packsDeSede } from "@nailnet/database/packs";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { PestanasVentas, fechaCorta, pesos } from "../comun";

export const metadata: Metadata = { title: "Packs vendidos · Sicurella" };

/** Packs vendidos en la sede (doc 69), con lo que le queda a cada clienta. */
export default async function PacksVendidos() {
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verVentas || !sede) notFound();
  const lista = await packsDeSede(db(), sesion.usuario.id, organizacion.id, sede.id);
  return <section className="panel">
    <p className="eyebrow"><Link href="/ventas">VENTAS</Link> · {sede.nombre.toUpperCase()}</p>
    <div className="fila-cabecera"><h1>Packs</h1><Link className="boton" href="/ventas/packs/nueva">Vender pack</Link></div>
    <PestanasVentas actual="packs" />
    <p className="ayuda">Son personales y se usan en esta sede. Cada sesión se carga al tomar el turno en la agenda o al cobrarlo. Qué packs se ofrecen y a qué precio se define en <Link href="/catalogo/packs">Catálogo › Packs</Link>.</p>
    {!lista.length ? <p className="intro">Todavía no se vendió ningún pack en esta sede.</p> : <div className="tabla">{lista.map(p => <article key={p.id} className={p.estado === "ANULADO" ? "fila inactiva" : "fila"}>
      <div className="fila-cabecera">
        <h2><Link href={`/clientes/${p.cliente.id}#packs`}>{p.cliente.nombre}</Link> · {p.nombre}</h2>
        <span className={`tag${p.estado === "VIGENTE" ? " estado-confirmada" : ""}`}>{ESTADOS_PACK[p.estado]}</span>
      </div>
      <p className="ayuda">{p.usadas} de {p.total} usadas · {p.disponibles} disponibles{p.reservadas ? ` · ${p.reservadas} con turno` : ""}{p.perdidas ? ` · ${p.perdidas} perdidas` : ""}{p.vencidas ? ` · ${p.vencidas} vencidas` : ""} · {pesos(p.precio)} de lista · {p.compradoEn.toLocaleDateString("es-AR", { timeZone: sede.timezone })}{p.vence ? ` · vence el ${fechaCorta(p.vence)}` : ""}</p>
    </article>)}</div>}
  </section>;
}

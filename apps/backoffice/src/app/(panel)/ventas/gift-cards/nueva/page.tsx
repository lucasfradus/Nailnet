import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import { datosVentaGiftCard } from "@nailnet/database/gift-cards";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionVenderGiftCard } from "../../acciones";
import { VenderGiftCard } from "./vender-gift-card";

export const metadata: Metadata = { title: "Vender gift card · Sicurella" };

/** Venta de una gift card en caja (doc 35): servicios, para quién, y se cobra en el acto. */
export default async function NuevaGiftCard() {
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verVentas || !sede) notFound();
  const d = await datosVentaGiftCard(db(), sesion.usuario.id, organizacion.id, sede.id);
  return <section className="panel">
    <p className="eyebrow"><Link href="/ventas/gift-cards">GIFT CARDS</Link> · {sede.nombre.toUpperCase()}</p>
    <h1>Vender gift card</h1>
    <VenderGiftCard accion={accionVenderGiftCard} sedeId={sede.id} sede={sede.nombre} clave={randomUUID()}
      servicios={d.servicios} medios={d.medios.map(m => ({ id: m.id, nombre: m.nombre, tipo: m.tipo, ajuste: m.ajuste.toString() }))}
      redondeo={d.redondeo} cajaAbierta={d.cajaAbierta} />
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { posicionCajas } from "@nailnet/database/finanzas";
import { db } from "@/lib/db";
import { Dato, Encabezado, Error, SinSedes, Tabla } from "../comun";
import { conAviso, contextoFinanzas, type Q } from "../consulta";
import { tablaCajas } from "../tablas";

export const metadata: Metadata = { title: "Posición de cajas · Sicurella" };

/** Cuánto había en cada caja al terminar un día (doc 70). Solo el dueño. */
export default async function PantallaPosicion({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams, c = await contextoFinanzas();
  if (!c) return <SinSedes />;
  const pedir = (fecha: string) => posicionCajas(db(), c.actor, c.org, { sedeId: c.sede.id, fecha });
  const { r, error } = await conAviso(() => pedir(q.fecha || c.hoy), () => pedir(c.hoy));
  return <section className="panel">
    <Encabezado sede={c.sede.nombre} titulo="Posición de cajas" actual="/cajas" />
    <form className="en-linea finanzas-filtros"><label>Al terminar el día<input type="date" name="fecha" defaultValue={r.fecha} max={c.hoy} /></label><button className="secundario">Ver</button><Link href="/finanzas/cajas">Hoy</Link></form>
    <Error texto={error} seMuestra="la de hoy" />
    <div className="resumen indicadores">
      <Dato titulo="Disponible" valor={r.disponible} />
      <Dato titulo="A acreditar" valor={r.aAcreditar} detalle="Cobrado, con la comisión ya descontada, que todavía no había entrado" />
      <Dato titulo="Total" valor={r.total} />
    </div>
    <Tabla t={tablaCajas(r)} seccion="cajas" q={{ fecha: r.fecha }} vacio="Sin cajas." />
    <p className="ayuda">Recepción: lo contado en el último cierre o, con la caja abierta, lo que debería haber. Los movimientos de cada una están en <Link href="/cajas">Cajas</Link>.</p>
  </section>;
}

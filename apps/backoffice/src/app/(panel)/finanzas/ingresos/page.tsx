import type { Metadata } from "next";
import { TIPO_MEDIO_ETIQUETA } from "@nailnet/domain/medios-pago";
import { SIN_CAJA_FILTRO, detalleIngresos, opcionesFinanzas } from "@nailnet/database/finanzas";
import { db } from "@/lib/db";
import { Dato, Elegir, Encabezado, Error, Periodo, SinSedes, Tabla } from "../comun";
import { conAviso, contextoFinanzas, type Q } from "../consulta";
import { TIPO_INGRESO, tablaIngresos } from "../tablas";

export const metadata: Metadata = { title: "Ingresos · Sicurella" };

/** Cada cobro, seña y cashback, con lo que descontó el medio de pago (doc 70). Solo el dueño. */
export default async function PantallaIngresos({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams, c = await contextoFinanzas();
  if (!c) return <SinSedes />;
  const filtros = { tipo: q.tipo, medio: q.medio, cajaId: q.caja };
  const pedir = (p: { desde: string; hasta: string }) => detalleIngresos(db(), c.actor, c.org, { sedeId: c.sede.id, ...p, ...filtros });
  const [{ r, error }, op] = await Promise.all([conAviso(() => pedir({ desde: q.desde || c.mes.desde, hasta: q.hasta || c.mes.hasta }), () => pedir(c.mes)), opcionesFinanzas(db(), c.actor, c.org, c.sede.id)]);
  return <section className="panel">
    <Encabezado sede={c.sede.nombre} titulo="Ingresos" actual="/ingresos" />
    <Periodo desde={r.desde} hasta={r.hasta} ruta="/finanzas/ingresos" atajos={[{ nombre: "Este mes", ...c.mes }, { nombre: "Mes anterior", ...c.mesAnterior }]}>
      <Elegir name="tipo" etiqueta="Tipo" valor={q.tipo} todos="Todos" opciones={Object.entries(TIPO_INGRESO)} />
      <Elegir name="medio" etiqueta="Medio" valor={q.medio} todos="Todos" opciones={Object.entries(TIPO_MEDIO_ETIQUETA)} />
      <Elegir name="caja" etiqueta="Caja" valor={q.caja} todos="Todas" opciones={[...op.cajas.map(x => [x.id, x.nombre] as const), [SIN_CAJA_FILTRO, "Sin caja"]]} />
    </Periodo>
    <Error texto={error} />
    <p className="ayuda">Por el día del cobro. Una seña figura cuando se pagó; al cobrar el turno se descuenta y no vuelve a contarse. El total no tiene por qué dar igual que el del Resultado, que cuenta las ventas y no los cobros.</p>
    <div className="resumen indicadores"><Dato titulo="Cobrado" valor={r.bruto} /><Dato titulo="Comisión de los medios" valor={r.comision} /><Dato titulo="Cashback" valor={r.cashback} /><Dato titulo="Neto" valor={r.neto} /></div>
    <Tabla t={tablaIngresos(r)} seccion="ingresos" q={{ desde: r.desde, hasta: r.hasta, tipo: q.tipo, medio: q.medio, caja: q.caja }} vacio="Sin ingresos con esos filtros." />
  </section>;
}

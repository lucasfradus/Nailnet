import type { Metadata } from "next";
import { TIPO_MEDIO_ETIQUETA } from "@nailnet/domain/medios-pago";
import { SIN_CAJA_FILTRO, detalleEgresos, opcionesFinanzas } from "@nailnet/database/finanzas";
import { db } from "@/lib/db";
import { Dato, Elegir, Encabezado, Error, Periodo, SinSedes, Tabla } from "../comun";
import { conAviso, contextoFinanzas, type Q } from "../consulta";
import { RUBROS_FILTRO, tablaEgresos } from "../tablas";

export const metadata: Metadata = { title: "Egresos · Sicurella" };

/** Cada gasto y cada comisión de los medios de pago (doc 70). Da lo mismo que los egresos del Resultado. Solo el dueño. */
export default async function PantallaEgresos({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams, c = await contextoFinanzas();
  if (!c) return <SinSedes />;
  const op = await opcionesFinanzas(db(), c.actor, c.org, c.sede.id);
  const filtros = { rubro: q.rubro, categoriaId: q.categoria, medio: q.medio, cajaId: q.caja };
  const pedir = (p: { desde: string; hasta: string }) => detalleEgresos(db(), c.actor, c.org, { sedeId: c.sede.id, ...p, ...filtros });
  const { r, error } = await conAviso(() => pedir({ desde: q.desde || c.mes.desde, hasta: q.hasta || c.mes.hasta }), () => pedir(c.mes));
  return <section className="panel">
    <Encabezado sede={c.sede.nombre} titulo="Egresos" actual="/egresos" />
    <Periodo desde={r.desde} hasta={r.hasta} ruta="/finanzas/egresos" atajos={[{ nombre: "Este mes", ...c.mes }, { nombre: "Mes anterior", ...c.mesAnterior }]}>
      <Elegir name="rubro" etiqueta="Rubro" valor={q.rubro} todos="Todos" opciones={Object.entries(RUBROS_FILTRO)} />
      <Elegir name="categoria" etiqueta="Categoría" valor={q.categoria} todos="Todas" opciones={op.categorias.map(x => [x.id, x.activo ? x.nombre : `${x.nombre} (inactiva)`])} />
      <Elegir name="medio" etiqueta="Medio" valor={q.medio} todos="Todos" opciones={Object.entries(TIPO_MEDIO_ETIQUETA)} />
      <Elegir name="caja" etiqueta="Caja" valor={q.caja} todos="Todas" opciones={[...op.cajas.map(x => [x.id, x.nombre] as const), [SIN_CAJA_FILTRO, "Sin caja"]]} />
    </Periodo>
    <Error texto={error} />
    <p className="ayuda">Por la fecha del gasto, sin los anulados. Incluye los sueldos y adelantos pagados.</p>
    <div className="resumen indicadores"><Dato titulo="Total" valor={r.total} detalle={`${r.filas.length} ${r.filas.length === 1 ? "movimiento" : "movimientos"}`} /></div>
    <Tabla t={tablaEgresos(r)} seccion="egresos" q={{ desde: r.desde, hasta: r.hasta, rubro: q.rubro, categoria: q.categoria, medio: q.medio, caja: q.caja }} vacio="Sin egresos con esos filtros." />
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { cashflow } from "@nailnet/database/finanzas";
import { formatoPesos } from "@nailnet/domain/ventas";
import { db } from "@/lib/db";
import { Dato, Encabezado, Error, Periodo, SinSedes, Tabla } from "../comun";
import { conAviso, contextoFinanzas, flujoPorDefecto, type Q } from "../consulta";
import { fecha, tablaFlujo } from "../tablas";

export const metadata: Metadata = { title: "Cashflow · Sicurella" };

/** Entradas y salidas de las cajas por día de acreditación, y lo que se espera desde hoy (doc 70). Solo el dueño. */
export default async function PantallaCashflow({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams, c = await contextoFinanzas();
  if (!c) return <SinSedes />;
  const def = flujoPorDefecto(c), pedir = (p: { desde: string; hasta: string }) => cashflow(db(), c.actor, c.org, { sedeId: c.sede.id, ...p });
  const { r, error } = await conAviso(() => pedir({ desde: q.desde || def.desde, hasta: q.hasta || def.hasta }), () => pedir(def));
  return <section className="panel">
    <Encabezado sede={c.sede.nombre} titulo="Cashflow" actual="/cashflow" />
    <Periodo desde={r.desde} hasta={r.hasta} ruta="/finanzas/cashflow" atajos={[{ nombre: "Este mes y 30 días más", ...def }, { nombre: "Mes anterior", ...c.mesAnterior }]} />
    <Error texto={error} seMuestra="el mes en curso y los próximos 30 días" />
    <p className="ayuda">Cada importe figura el día en que la plata está disponible, no el de la venta. Suma todas las cajas de la sede: un pase de una a otra no cambia nada.</p>
    <div className="resumen indicadores">
      <Dato titulo={`Al empezar el ${fecha(r.desde)}`} valor={r.saldoInicial} />
      <Dato titulo={r.conProyeccion ? "Disponible hoy" : `Al terminar el ${fecha(r.hasta)}`} valor={r.saldoReal} />
      {r.conProyeccion && <Dato titulo={`Proyectado al ${fecha(r.hasta)}`} valor={r.saldoProyectado} detalle={<>A acreditar {formatoPesos(r.proyeccion.aAcreditar)} · sueldos aprobados {formatoPesos(r.proyeccion.sueldos)} · <Link href="/finanzas/previstos">gastos previstos</Link> {formatoPesos(r.proyeccion.previstos)}</>} />}
    </div>
    {r.enRojo && <p className="alerta error">Con lo previsto, el saldo queda en negativo el {fecha(r.enRojo)}.</p>}
    {(r.sinCaja.cobrado !== 0n || r.sinCaja.gastado !== 0n) && <p className="alerta aviso">Hay movimientos que no pasaron por ninguna caja y no están en este cuadro: {[r.sinCaja.cobrado !== 0n && `${formatoPesos(r.sinCaja.cobrado)} cobrados`, r.sinCaja.gastado !== 0n && `${formatoPesos(r.sinCaja.gastado)} gastados`].filter(Boolean).join(" y ")}. A qué caja entra cada medio se elige en <Link href="/cajas">Cajas</Link>; de cuál sale un gasto, al cargarlo.</p>}
    <Tabla t={tablaFlujo(r)} seccion="cashflow" q={{ desde: r.desde, hasta: r.hasta }} vacio="Sin movimientos en el período." />
    <p className="ayuda">«Ajustes y arqueo»: ajustes de saldo, entradas y salidas sueltas de recepción, diferencias al cerrar y el fondo con que se abre la caja. Lo proyectado no incluye ventas futuras. Los sueldos aprobados y los gastos previstos vencidos figuran hoy.</p>
  </section>;
}

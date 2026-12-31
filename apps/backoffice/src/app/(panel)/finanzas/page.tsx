import type { Metadata } from "next";
import Link from "next/link";
import { estadoResultados } from "@nailnet/database/finanzas";
import { formatoPesos } from "@nailnet/domain/ventas";
import { db } from "@/lib/db";
import { Dato, Encabezado, Error, Periodo, SinSedes, Tabla } from "./comun";
import { conAviso, contextoFinanzas, type Q } from "./consulta";
import { fecha, tablaResultado } from "./tablas";

export const metadata: Metadata = { title: "Resultado · Sicurella" };

/** Estado de resultados de la sede (doc 70): lo vendido menos lo gastado. Solo el dueño. */
export default async function Resultado({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams, c = await contextoFinanzas();
  if (!c) return <SinSedes />;
  const pedir = (p: { desde: string; hasta: string }) => estadoResultados(db(), c.actor, c.org, { sedeId: c.sede.id, ...p });
  const { r, error } = await conAviso(() => pedir({ desde: q.desde || c.mes.desde, hasta: q.hasta || c.mes.hasta }), () => pedir(c.mes));
  const x = r.aparte;
  return <section className="panel">
    <Encabezado sede={c.sede.nombre} titulo="Resultado" actual="" />
    <Periodo desde={r.desde} hasta={r.hasta} ruta="/finanzas" atajos={[{ nombre: "Este mes", ...c.mes }, { nombre: "Mes anterior", ...c.mesAnterior }]} />
    <Error texto={error} />
    <p className="ayuda">Del {fecha(r.desde)} al {fecha(r.hasta)}. Las ventas cuentan el día en que se hicieron, aunque se acrediten después; los gastos y los sueldos, el día en que se pagaron.</p>
    <div className="resumen indicadores">
      <Dato titulo="Ingresos" valor={r.totalIngresos} detalle={x.ventasConSaldo ? `${x.ventasConSaldo} ${x.ventasConSaldo === 1 ? "venta tiene" : "ventas tienen"} saldo sin cobrar` : undefined} />
      <Dato titulo="Egresos" valor={r.totalEgresos} />
      <Dato titulo="Resultado operativo" valor={r.resultado} />
      <Dato titulo="Margen operativo" valor={r.margen === null ? "—" : `${r.margen.toLocaleString("es-AR")} %`} detalle="El resultado sobre los ingresos" />
    </div>
    {r.sinRubro.length > 0 && <p className="alerta aviso">Sin rubro asignado: {r.sinRubro.join(", ")}. Elegilo en <Link href="/gastos/categorias">Gastos → Categorías</Link> para que sumen donde corresponde; las de toda la organización las asigna el master.</p>}
    <Tabla t={tablaResultado(r)} seccion="resultado" q={{ desde: r.desde, hasta: r.hasta }} vacio="Sin movimientos en el período." />

    <h2 className="subtitulo">No suma ni resta en el resultado</h2>
    <div className="resumen indicadores">
      <Dato titulo="Aportes de socios" valor={x.aportes} detalle="Es plata que entra, pero no una venta" />
      <Dato titulo="Compras de stock" valor={x.compras.total} detalle={`${x.compras.cantidad} ${x.compras.cantidad === 1 ? "compra cargada" : "compras cargadas"} en Stock. Para que resten, tienen que estar también en Gastos`} />
      <Dato titulo="Sueldos aprobados sin pagar" valor={x.sueldosPorPagar} detalle="Hoy. Restan cuando se pagan" />
      <Dato titulo="Sesiones de packs que se deben" valor={`${x.packs.sesiones}`} detalle={x.packs.cantidad ? `Hoy, de ${x.packs.cantidad} ${x.packs.cantidad === 1 ? "pack" : "packs"} ya vendidos: ${formatoPesos(x.packs.valor)} de lo cobrado` : "Hoy no se debe ninguna"} />
    </div>
  </section>;
}

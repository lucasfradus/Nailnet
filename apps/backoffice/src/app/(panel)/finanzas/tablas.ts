import { RUBROS, RUBRO_ETIQUETA, SIN_RUBRO, porcentajeSobre } from "@nailnet/domain/finanzas";
import { TIPO_CUENTA_ETIQUETA } from "@nailnet/domain/cuentas";
import { TIPO_MEDIO_ETIQUETA } from "@nailnet/domain/medios-pago";
import type { Celda } from "@nailnet/domain/reportes";
import { RUBRO_COMISIONES, RUBRO_SIN_ASIGNAR, type Cashflow, type DetalleEgresos, type DetalleIngresos, type EstadoResultados, type PosicionCajas, type TipoIngreso } from "@nailnet/database/finanzas";

// Una sola definición por tabla: la pantalla y el CSV muestran lo mismo. bigint = pesos en centavos.
export type Tabla = { titulo: string; encabezados: string[]; filas: { celdas: Celda[]; tono?: "total" | "detalle" | "proyectado"; href?: string }[] };

export const fecha = (f: string) => f.split("-").reverse().join("/");
export const TIPO_INGRESO: Record<TipoIngreso, string> = { VENTA: "Cobro de una venta", SENA: "Seña online", CASHBACK: "Cashback" };
export const RUBROS_FILTRO: Record<string, string> = { ...Object.fromEntries(RUBROS.map(r => [r, RUBRO_ETIQUETA[r]])), [RUBRO_COMISIONES]: "Comisiones de medios de pago", [RUBRO_SIN_ASIGNAR]: SIN_RUBRO };

export function tablaResultado(r: EstadoResultados): Tabla {
  const fila = (nombre: string, monto: bigint, tono?: "total" | "detalle") => ({ celdas: [nombre, monto, porcentajeSobre(monto, r.totalIngresos)], tono });
  return {
    titulo: "Estado de resultados", encabezados: ["Concepto", "Importe", "% de los ingresos"],
    filas: [
      ...r.ingresos.map(x => fila(x.nombre, x.monto)), fila("Total de ingresos", r.totalIngresos, "total"),
      ...r.egresos.flatMap(x => [fila(x.nombre, -x.monto), ...(r.rubros.find(b => b.nombre === x.nombre)?.categorias ?? []).map(c => fila(`↳ ${c.categoria}`, -c.monto, "detalle"))]),
      fila("Total de egresos", -r.totalEgresos, "total"), fila("Resultado operativo", r.resultado, "total"),
    ],
  };
}
export const tablaFlujo = (f: Cashflow): Tabla => ({
  titulo: "Día por día", encabezados: ["Día", "Estado", "Cobros", "Comisión de los medios", "Cashback", "Gastos y pagos", "Aportes", "Ajustes y arqueo", "Neto del día", "Saldo"],
  filas: f.filas.map(d => ({ celdas: [fecha(d.fecha), d.proyectado ? "Proyectado" : "Real", d.cobros, d.comisiones, d.cashback, d.gastos, d.aportes, d.ajustes, d.neto, d.saldo], tono: d.proyectado ? "proyectado" as const : undefined })),
});
export const tablaCajas = (p: PosicionCajas): Tabla => ({
  titulo: `Cajas al ${fecha(p.fecha)}`, encabezados: ["Caja", "Tipo", "Disponible", "A acreditar", "Desde el", "Total"],
  filas: [...p.cajas.map(c => ({ celdas: [c.nombre, TIPO_CUENTA_ETIQUETA[c.tipo], c.disponible, c.aAcreditar, c.proxima && fecha(c.proxima), c.total] })), { celdas: ["Total de la sede", "", p.disponible, p.aAcreditar, "", p.total], tono: "total" as const }],
});
export const tablaIngresos = (d: DetalleIngresos): Tabla => ({
  titulo: "Detalle de ingresos", encabezados: ["Fecha", "Tipo", "Detalle", "Medio", "Caja", "Se acredita", "Cobrado", "Comisión", "Cashback", "Neto"],
  filas: d.filas.map(f => ({ celdas: [fecha(f.fecha), TIPO_INGRESO[f.tipo], f.detalle, f.tipo === "CASHBACK" ? "—" : f.medioNombre ?? TIPO_MEDIO_ETIQUETA[f.medio], f.caja?.nombre ?? "Sin caja", f.acredita && fecha(f.acredita), f.bruto, f.comision, f.cashback, f.neto], href: f.ventaId ? `/ventas/${f.ventaId}` : undefined })),
});
export const tablaEgresos = (d: DetalleEgresos): Tabla => ({
  titulo: "Detalle de egresos", encabezados: ["Fecha", "Rubro", "Categoría", "Detalle", "Comprobante", "Medio", "Caja", "Importe"],
  filas: d.filas.map(f => ({ celdas: [fecha(f.fecha), f.rubroNombre, f.categoria, f.detalle, f.comprobante, f.medio ? TIPO_MEDIO_ETIQUETA[f.medio] : "—", f.caja?.nombre ?? "Sin caja", f.monto] })),
});

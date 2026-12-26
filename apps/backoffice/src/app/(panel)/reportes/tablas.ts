import type { Celda } from "@nailnet/domain/reportes";
import type { ReporteSede } from "@nailnet/database/reportes";
import { UNIVERSOS, type Universo } from "@nailnet/domain/catalogo";
import { UNIVERSO_SLUG } from "@/lib/etiquetas";
import { MEDIOS_COBRO_ETIQUETA } from "../ventas/comun";

/** Universo del parámetro `universo` (pantalla y CSV), con el mismo slug que Recepción. */
export const universoDeSlug = (slug: string | null | undefined): Universo | undefined => UNIVERSOS.find(x => UNIVERSO_SLUG[x] === slug);

// Una sola definición por tabla: la pantalla y el CSV muestran exactamente lo mismo.
// Celdas: bigint = pesos en centavos; number = cantidad, horas o porcentaje; null = sin dato.
export type Tabla = { titulo: string; encabezados: string[]; filas: Celda[][] };

const horas = (minutos: number) => Math.round(minutos / 6) / 10;
/** Cantidad de stock en milésimas → número con hasta 3 decimales (no es dinero). */
const cantidad = (milesimas: bigint) => Number(milesimas) / 1000;

export const TABLAS = {
  profesionales: (r: ReporteSede): Tabla => ({
    titulo: "Ventas por persona del staff",
    encabezados: ["Staff", "Servicios", "Vendido neto"],
    filas: r.ventas.porProfesional.map(p => [p.nombre, p.servicios, p.neto]),
  }),
  servicios: (r: ReporteSede): Tabla => ({
    titulo: "Ventas por servicio",
    encabezados: ["Servicio", "Cantidad", "Vendido neto"],
    filas: r.ventas.porServicio.map(s => [s.nombre, s.cantidad, s.neto]),
  }),
  cobros: (r: ReporteSede): Tabla => ({
    titulo: "Cobros por medio",
    encabezados: ["Medio", "Cobrado", "Revertido", "Neto"],
    // Con un universo elegido no hay cobros: son de la venta completa y no se pueden partir.
    filas: (r.cobros?.porMedio ?? []).map(c => [MEDIOS_COBRO_ETIQUETA[c.medio], c.cobrado, c.revertido, c.neto]),
  }),
  turnos: (r: ReporteSede): Tabla => ({
    titulo: "Turnos por estado",
    encabezados: ["Estado", "Turnos"],
    filas: [
      ["Atendidos", r.turnos.atendidos], ["Ausentes", r.turnos.ausentes], ["Cancelados", r.turnos.cancelados],
      ["Confirmados sin marcar", r.turnos.confirmados], ["Pendientes de pago", r.turnos.pendientes], ["Total", r.turnos.total],
      ["Reprogramados (no suman)", r.turnos.reprogramados], ["Retenciones vencidas (no suman)", r.turnos.expirados],
    ],
  }),
  ocupacion: (r: ReporteSede): Tabla => ({
    titulo: "Ocupación por persona del staff",
    encabezados: ["Staff", "Disponible (h)", "Con turnos (h)", "Pendiente de pago (h)", "Ocupación (%)"],
    filas: r.ocupacion.profesionales.map(o => [o.nombre, horas(o.disponibleMinutos), horas(o.ocupadoMinutos), horas(o.pendienteMinutos), o.porcentaje]),
  }),
  comisiones: (r: ReporteSede): Tabla => ({
    titulo: "Base comisionable por persona del staff",
    encabezados: ["Staff", "Servicios", "Bruto", "Descuento", "Base comisionable"],
    filas: r.comisiones.profesionales.map(p => [p.nombre, p.servicios, p.bruto, -p.descuento, p.base]),
  }),
  recepcion: (r: ReporteSede): Tabla => ({
    titulo: "Presencia y atención por persona del staff",
    encabezados: ["Staff", "En el local (h)", "Atendiendo (h)", "Tiempo atendiendo (%)", "Atenciones"],
    filas: r.recepcion.profesionales.map(p => [p.nombre, horas(p.presenteMinutos), horas(p.atendiendoMinutos), p.porcentaje, p.atenciones]),
  }),
  espera: (r: ReporteSede): Tabla => ({
    titulo: "Lista de espera",
    encabezados: ["Concepto", "Valor"],
    filas: r.recepcion.espera.anotadas ? [
      ["Anotadas", r.recepcion.espera.anotadas], ["Atendidas", r.recepcion.espera.atendidas], ["Se fueron sin atenderse", r.recepcion.espera.seFueron],
      ["Sin cerrar", r.recepcion.espera.sinCerrar], ["Abandono (%)", r.recepcion.espera.tasaAbandono],
      ["Espera promedio (min)", r.recepcion.espera.promedioMinutos], ["Espera máxima (min)", r.recepcion.espera.maximoMinutos],
    ] : [],
  }),
  // Caja, gastos y stock (segunda parte de L03): de toda la sede; con un universo elegido no hay filas.
  caja: (r: ReporteSede): Tabla => ({
    titulo: "Cierres de caja",
    encabezados: ["Abierta", "Cerrada", "Inicial", "Esperado", "Contado", "Diferencia", "Observaciones"],
    filas: (r.operacion?.caja.cierres ?? []).map(c => [c.abierta, c.cerrada, c.inicial, c.esperado, c.contado, c.diferencia, c.observaciones]),
  }),
  gastos: (r: ReporteSede): Tabla => ({
    titulo: "Gastos por categoría",
    encabezados: ["Categoría", "Gastos", "Total"],
    filas: (r.operacion?.gastos.categorias ?? []).map(c => [c.nombre, c.gastos, c.total]),
  }),
  stock: (r: ReporteSede): Tabla => ({
    titulo: "Stock por producto",
    encabezados: ["Producto", "Unidad", "Comprado", "Costo de compras", "Consumo interno", "Vendido", "Ajustes", "Transferencias", "Uniformes entregados", "Saldo actual"],
    filas: (r.operacion?.stock.productos ?? []).map(p => [p.nombre, p.unidad, cantidad(p.comprado), p.costoCompras, cantidad(p.consumido), cantidad(p.vendido), cantidad(p.ajustes), cantidad(p.transferencias), cantidad(p.uniformes), cantidad(p.saldo)]),
  }),
} satisfies Record<string, (r: ReporteSede) => Tabla>;

/** Secciones de toda la sede: no hay versión por universo (el CSV responde 400, como los cobros). */
export const SIN_UNIVERSO: readonly string[] = ["cobros", "caja", "gastos", "stock"];

export type Seccion = keyof typeof TABLAS;
export const esSeccion = (s: string | null): s is Seccion => s !== null && Object.hasOwn(TABLAS, s);

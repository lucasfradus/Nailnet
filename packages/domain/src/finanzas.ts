// Reportes financieros de la sede (doc 70, D46; reunión del 2026-12-28). Reglas puras: rubros, estado de resultados,
// cashflow y gastos previstos. Importes en centavos (bigint, nunca Number).
import { aCentavos } from "./catalogo.ts";
import { validarFecha } from "./agenda.ts";
import { normalizarTexto, sumarDias } from "./gastos.ts";

export const RUBROS = ["PERSONAL", "ALQUILER", "INSUMOS", "SERVICIOS", "IMPUESTOS", "REGALIAS", "OTROS"] as const;
export type Rubro = (typeof RUBROS)[number];
export const RUBRO_ETIQUETA: Record<Rubro, string> = {
  PERSONAL: "Personal", ALQUILER: "Alquiler", INSUMOS: "Insumos", SERVICIOS: "Servicios", IMPUESTOS: "Impuestos", REGALIAS: "Regalías", OTROS: "Otros",
};
export const SIN_RUBRO = "Sin rubro";
export const esRubro = (r: unknown): r is Rubro => (RUBROS as readonly unknown[]).includes(r);

export const porcentajeSobre = (parte: bigint, total: bigint): number | null => total > 0n ? Number((parte * 2000n + (parte < 0n ? -total : total)) / (total * 2n)) / 10 : null;

// ─── Estado de resultados ─────────────────────────────────────────────────────

export type Renglon = { nombre: string; monto: bigint };
/** Lo que entra menos lo que se gasta. Los egresos van en positivo. El margen es sobre los ingresos (null si no hubo). */
export function estadoDeResultados(ingresos: readonly Renglon[], egresos: readonly Renglon[]) {
  const suma = (l: readonly Renglon[]) => l.reduce((s, r) => s + r.monto, 0n);
  const totalIngresos = suma(ingresos), totalEgresos = suma(egresos), resultado = totalIngresos - totalEgresos;
  return { ingresos: [...ingresos], egresos: [...egresos], totalIngresos, totalEgresos, resultado, margen: porcentajeSobre(resultado, totalIngresos) };
}

// ─── Cashflow ─────────────────────────────────────────────────────────────────

export const CONCEPTOS_FLUJO = ["cobros", "comisiones", "cashback", "gastos", "aportes"] as const;
export type ConceptoFlujo = (typeof CONCEPTOS_FLUJO)[number];
export type MovimientoFlujo = { fecha: string; concepto: ConceptoFlujo; monto: bigint };
export type DiaFlujo = Record<ConceptoFlujo, bigint> & { fecha: string; proyectado: boolean; ajustes: bigint; neto: bigint; saldo: bigint };

const porDia = (movimientos: readonly MovimientoFlujo[]) => {
  const dias = new Map<string, Record<ConceptoFlujo, bigint>>();
  for (const m of movimientos) {
    const d = dias.get(m.fecha) ?? { cobros: 0n, comisiones: 0n, cashback: 0n, gastos: 0n, aportes: 0n };
    d[m.concepto] += m.monto;
    dias.set(m.fecha, d);
  }
  return dias;
};
const NADA = { cobros: 0n, comisiones: 0n, cashback: 0n, gastos: 0n, aportes: 0n };

/**
 * Día por día. En lo real manda el saldo de las cajas: lo que no explican los movimientos (ajustes de saldo, entradas y
 * salidas sueltas, diferencias de arqueo, fondo con que se abrió la caja) va en `ajustes`, así el cuadro siempre cierra. Los pases
 * se compensan solos. Lo proyectado arranca del saldo de hoy. Los días sin nada no figuran.
 */
export function flujoPorDia(d: { saldoInicial: bigint; saldos: readonly { fecha: string; saldo: bigint }[]; reales: readonly MovimientoFlujo[]; proyectados: readonly MovimientoFlujo[]; saldoHoy: bigint }): DiaFlujo[] {
  const filas: DiaFlujo[] = [], reales = porDia(d.reales);
  let previo = d.saldoInicial;
  for (const { fecha, saldo } of d.saldos) {
    const c = reales.get(fecha) ?? NADA, neto = saldo - previo;
    const ajustes = neto - CONCEPTOS_FLUJO.reduce((s, k) => s + c[k], 0n);
    if (reales.has(fecha) || ajustes !== 0n) filas.push({ fecha, proyectado: false, ...c, ajustes, neto, saldo });
    previo = saldo;
  }
  let saldo = d.saldoHoy;
  for (const [fecha, c] of [...porDia(d.proyectados)].sort(([a], [b]) => a.localeCompare(b))) {
    const neto = CONCEPTOS_FLUJO.reduce((s, k) => s + c[k], 0n);
    saldo += neto;
    filas.push({ fecha, proyectado: true, ...c, ajustes: 0n, neto, saldo });
  }
  return filas;
}

// ─── Gastos previstos ─────────────────────────────────────────────────────────

export const MAX_MESES_PREVISTO = 12;
/** El mismo día de otro mes; si ese mes es más corto, su último día (31 de enero → 28 de febrero). */
export function sumarMeses(fecha: string, n: number): string {
  const [y, m, d] = fecha.split("-").map(Number) as [number, number, number];
  const ultimo = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, ultimo))).toISOString().slice(0, 10);
}
export type AltaPrevisto = { fecha: string; monto: string; descripcion: string; meses?: string | null };
/** `meses`: cuántos meses seguidos se carga, contando el primero. */
export function validarPrevisto(d: AltaPrevisto, hoy: string): { error: string } | { fechas: string[]; monto: bigint; descripcion: string } {
  if (!validarFecha(d.fecha)) return { error: "Fecha inválida" };
  if (d.fecha < hoy) return { error: "Un gasto previsto es de hoy o más adelante: si ya se pagó, cargalo en Gastos" };
  if (d.fecha > sumarDias(hoy, 366)) return { error: "La fecha puede ser hasta un año más adelante" };
  const monto = aCentavos((d.monto ?? "").trim());
  if (!monto || monto <= 0n) return { error: "Monto inválido: mayor a cero, con hasta 2 decimales" };
  const descripcion = normalizarTexto(d.descripcion);
  if (descripcion.length < 3 || descripcion.length > 500) return { error: "La descripción va de 3 a 500 caracteres" };
  const meses = (d.meses ?? "").trim() || "1";
  if (!/^\d{1,2}$/.test(meses) || Number(meses) < 1 || Number(meses) > MAX_MESES_PREVISTO) return { error: `Se puede repetir de 1 a ${MAX_MESES_PREVISTO} meses` };
  return { fechas: Array.from({ length: Number(meses) }, (_, i) => sumarMeses(d.fecha, i)), monto, descripcion };
}

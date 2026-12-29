// Cajas de la sede (doc 66, D42; reunión del 2026-12-28). Reglas puras de las cajas que no son la de recepción
// (Oficina, Aportes y una por posnet o cuenta digital): comisión del proveedor, acreditación, cashback, saldos y
// pases. La de recepción sigue con su apertura, arqueo y cierre (caja.ts, doc 27). Importes en centavos y porcentajes
// en centésimas de punto (bigint, nunca Number): 3,5 % = 350n.
import { aCentavos } from "./catalogo.ts";
import { validarFecha } from "./agenda.ts";
import { normalizarTexto, sumarDias, type MedioPagoGasto } from "./gastos.ts";

export const TIPOS_CUENTA = ["RECEPCION", "EFECTIVO", "APORTES", "DIGITAL"] as const;
export type TipoCuenta = (typeof TIPOS_CUENTA)[number];
export const TIPO_CUENTA_ETIQUETA: Record<TipoCuenta, string> = {
  RECEPCION: "Efectivo de recepción", EFECTIVO: "Efectivo", APORTES: "Aportes de socios", DIGITAL: "Posnet o cuenta digital",
};
/** Las que se pueden sumar a mano: la de recepción es una sola por sede y nace con ella. */
export const TIPOS_CUENTA_NUEVA = ["EFECTIVO", "APORTES", "DIGITAL"] as const satisfies readonly TipoCuenta[];

export const TIPOS_MOVIMIENTO_CUENTA = ["COBRO", "COMISION", "CASHBACK", "GASTO", "PASE", "APORTE", "AJUSTE", "REVERSO"] as const;
export type TipoMovimientoCuenta = (typeof TIPOS_MOVIMIENTO_CUENTA)[number];
export const MOVIMIENTO_CUENTA_ETIQUETA: Record<TipoMovimientoCuenta, string> = {
  COBRO: "Cobro", COMISION: "Comisión del proveedor", CASHBACK: "Cashback", GASTO: "Gasto o pago", PASE: "Pase entre cajas",
  APORTE: "Aporte", AJUSTE: "Ajuste de saldo", REVERSO: "Anulación",
};

export const CASHBACK_SOBRE = ["SALIDAS", "COBROS"] as const;
export type CashbackSobre = (typeof CASHBACK_SOBRE)[number];
export const CASHBACK_SOBRE_ETIQUETA: Record<CashbackSobre, string> = { SALIDAS: "lo que sale de la caja", COBROS: "lo que se cobra" };

export const MAX_CUENTAS_SEDE = 20;
export const MAX_DIAS_ACREDITACION = 60;

/** «3,5» → 350n. Vacío = 0. De 0 a 100 %, con hasta 2 decimales. null si es inválido. */
export function aPorcentaje(texto: string | null | undefined): bigint | null {
  const t = (texto ?? "").replace(/[\s%]/g, "");
  if (!t) return 0n;
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(t)) return null;
  const [entero, dec = ""] = t.replace(",", ".").split(".");
  const v = BigInt(entero!) * 100n + BigInt((dec + "00").slice(0, 2));
  return v <= 10000n ? v : null;
}
/** El porcentaje de un importe positivo, al centavo, mitad hacia arriba. */
export const porcentajeDe = (monto: bigint, pct: bigint) => (monto * pct * 2n + 10000n) / 20000n;

/** La condición que rige ese día: la última que empezó ese día o antes. Con la misma fecha, la última cargada. */
export function vigenteEn<T extends { desde: string }>(condiciones: readonly T[], fecha: string): T | null {
  let v: T | null = null;
  for (const c of condiciones) if (c.desde <= fecha && (!v || c.desde >= v.desde)) v = c;
  return v;
}

export type CondicionCuenta = { cashbackPct: bigint; cashbackSobre: CashbackSobre };
export type Derivado = { tipo: "COMISION" | "CASHBACK"; monto: bigint; porcentaje: bigint; disponibleDesde: string };

/**
 * Lo que un cobro mueve además de su importe bruto: la comisión del proveedor (−) y el cashback si la caja lo da sobre
 * los cobros (+). Se acreditan junto con el cobro. [SUPUESTO, doc 66] El plazo se cuenta en días corridos.
 */
export function derivadosDeCobro(monto: bigint, fecha: string, medio: { comisionPct: bigint; acreditacionDias: number }, cuenta: CondicionCuenta | null): Derivado[] {
  const disponibleDesde = sumarDias(fecha, medio.acreditacionDias);
  const comision = porcentajeDe(monto, medio.comisionPct), cashback = cuenta?.cashbackSobre === "COBROS" ? porcentajeDe(monto, cuenta.cashbackPct) : 0n;
  return [
    ...comision > 0n ? [{ tipo: "COMISION" as const, monto: -comision, porcentaje: medio.comisionPct, disponibleDesde }] : [],
    ...cashback > 0n ? [{ tipo: "CASHBACK" as const, monto: cashback, porcentaje: cuenta!.cashbackPct, disponibleDesde }] : [],
  ];
}

/** El cashback de una salida (gasto, pago o pase) de una caja que lo da sobre lo que sale. `monto`: lo que salió, positivo. */
export function derivadosDeSalida(monto: bigint, fecha: string, cuenta: CondicionCuenta | null): Derivado[] {
  const cashback = cuenta?.cashbackSobre === "SALIDAS" ? porcentajeDe(monto, cuenta.cashbackPct) : 0n;
  return cashback > 0n ? [{ tipo: "CASHBACK", monto: cashback, porcentaje: cuenta!.cashbackPct, disponibleDesde: fecha }] : [];
}

/** Saldo disponible hoy y lo que todavía se tiene que acreditar. */
export function saldosDe(movimientos: readonly { monto: bigint; disponibleDesde: string }[], hoy: string) {
  let disponible = 0n, aAcreditar = 0n;
  for (const m of movimientos) if (m.disponibleDesde <= hoy) disponible += m.monto; else aAcreditar += m.monto;
  return { disponible, aAcreditar };
}

/** Desde la caja solo se anulan aportes y ajustes; un cobro se anula desde la venta, un gasto desde Gastos y un pase entero. */
export const revertibleDesdeCuenta = (tipo: TipoMovimientoCuenta) => tipo === "APORTE" || tipo === "AJUSTE";

/** ¿Ese medio puede salir de esa caja? El efectivo sale de una caja de efectivo; lo digital, de una digital. */
export function medioValidoParaCuenta(tipo: TipoCuenta, medio: MedioPagoGasto): boolean {
  if (tipo === "APORTES") return true;
  return tipo === "DIGITAL" ? medio !== "EFECTIVO" : medio === "EFECTIVO";
}

/** El alivio: de la caja de recepción a otra de efectivo (Oficina). Es el único pase que hacen recepción y administración. */
export const esAlivio = (origen: TipoCuenta, destino: TipoCuenta) => origen === "RECEPCION" && destino === "EFECTIVO";

// ─── Validaciones ─────────────────────────────────────────────────────────────

type Error = { error: string };
const importePositivo = (texto: string): bigint | null => { const c = aCentavos((texto ?? "").trim()); return c && c > 0n ? c : null; };
const MONTO_INVALIDO = "Monto inválido: mayor a cero, con hasta 2 decimales";

export function validarNombreCuenta(texto: string): Error | { nombre: string } {
  const nombre = normalizarTexto(texto);
  return nombre && nombre.length <= 40 ? { nombre } : { error: "El nombre de la caja tiene de 1 a 40 caracteres" };
}
export function validarMotivoCuenta(texto: string): Error | { motivo: string } {
  const motivo = normalizarTexto(texto);
  return motivo.length >= 5 && motivo.length <= 300 ? { motivo } : { error: "Indicá el motivo (de 5 a 300 caracteres)" };
}
export function validarPase(d: { origenId: string; destinoId: string; monto: string; motivo: string }): Error | { monto: bigint; motivo: string } {
  if (d.origenId === d.destinoId) return { error: "Elegí dos cajas distintas" };
  const monto = importePositivo(d.monto);
  if (!monto) return { error: MONTO_INVALIDO };
  const m = validarMotivoCuenta(d.motivo);
  return "error" in m ? m : { monto, motivo: m.motivo };
}
export function validarAporte(d: { monto: string; aportante: string; motivo?: string | null }): Error | { monto: bigint; aportante: string; motivo: string | null } {
  const monto = importePositivo(d.monto);
  if (!monto) return { error: MONTO_INVALIDO };
  const aportante = normalizarTexto(d.aportante), motivo = normalizarTexto(d.motivo);
  if (aportante.length < 2 || aportante.length > 80) return { error: "Indicá quién hizo el aporte (de 2 a 80 caracteres)" };
  return motivo.length > 300 ? { error: "El detalle tiene hasta 300 caracteres" } : { monto, aportante, motivo: motivo || null };
}
/** Un ajuste lleva signo: «-1500» si en la cuenta real hay menos. */
export function validarAjusteCuenta(d: { monto: string; motivo: string }): Error | { monto: bigint; motivo: string } {
  const t = (d.monto ?? "").trim().replace(/^−/, "-"), negativo = t.startsWith("-");
  const abs = importePositivo(t.replace(/^[-+]/, ""));
  if (!abs) return { error: "El ajuste es un importe distinto de 0 (con «-» si en la cuenta hay menos)" };
  const m = validarMotivoCuenta(d.motivo);
  return "error" in m ? m : { monto: negativo ? -abs : abs, motivo: m.motivo };
}
/** Una condición nueva rige desde hoy o más adelante: los cobros ya hechos conservan la suya. */
function validarDesde(desde: string, hoy: string): Error | null {
  if (!validarFecha(desde)) return { error: "Indicá desde qué fecha rige" };
  return desde < hoy ? { error: "Rige desde hoy o más adelante: los cobros ya hechos conservan sus valores" } : null;
}
export function validarCondicionMedio(d: { comision: string; dias: string; desde: string }, hoy: string): Error | { comisionPct: bigint; acreditacionDias: number; desde: string } {
  const comisionPct = aPorcentaje(d.comision), dias = (d.dias ?? "").trim() || "0";
  if (comisionPct === null) return { error: "La comisión es un porcentaje de 0 a 100, con hasta 2 decimales" };
  if (!/^\d{1,2}$/.test(dias) || Number(dias) > MAX_DIAS_ACREDITACION) return { error: `El plazo de acreditación va de 0 a ${MAX_DIAS_ACREDITACION} días` };
  return validarDesde(d.desde, hoy) ?? { comisionPct, acreditacionDias: Number(dias), desde: d.desde };
}
export function validarCondicionCuenta(d: { cashback: string; sobre: string; desde: string }, hoy: string): Error | (CondicionCuenta & { desde: string }) {
  const cashbackPct = aPorcentaje(d.cashback);
  if (cashbackPct === null) return { error: "El cashback es un porcentaje de 0 a 100, con hasta 2 decimales" };
  if (!(CASHBACK_SOBRE as readonly string[]).includes(d.sobre)) return { error: "Elegí sobre qué se calcula el cashback" };
  return validarDesde(d.desde, hoy) ?? { cashbackPct, cashbackSobre: d.sobre as CashbackSobre, desde: d.desde };
}

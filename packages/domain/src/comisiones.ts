// L01 · Comisiones de las profesionales (D10, doc 33). Reglas puras: qué porcentaje rige para un servicio,
// cuánto cobra la profesional por él y el resumen del período. Importes en centavos (bigint) y porcentajes
// en centésimas de punto (3000n = 30 %), como el ajuste de los medios de pago. Nunca Number.
//
// Definido con el usuario el 2026-12-01:
// - Va a comisión la combinación profesional + servicio (o categoría): cada profesional tiene sus reglas.
// - La base es siempre el precio en efectivo del servicio en la sede al momento de la venta, aunque la
//   clienta haya pagado con tarjeta o con descuento. Queda congelada en el ítem de la venta.
// - Un servicio bonificado (sin cargo para la clienta) paga la comisión normal a quien lo hizo: lo cambió el usuario
//   el 2026-12-22; hasta entonces no pagaba. La marca queda, para contarlos aparte.
// - Solo suma lo que está cobrado por completo; lo pendiente de cobro se muestra aparte.
import { aCentavos } from "./catalogo.ts";
import { normalizarTexto } from "./gastos.ts";

/** Porcentaje que se propone al agregar una regla: 30 %. */
export const PORCENTAJE_POR_DEFECTO = 3000n;
export const MAX_REGLAS_PROFESIONAL = 200;
export const MAX_DIAS_PERIODO = 93;

const PORCENTAJE = /^\d{1,3}([.,]\d{1,2})?$/;

/** «30», «27,5», «30 %» → centésimas de punto. Mayor a 0 y hasta 100. null si es inválido o está vacío. */
export function aPorcentajeComision(texto: string | null | undefined): bigint | null {
  const t = (texto ?? "").trim().replace(/\s|%/g, "");
  if (!PORCENTAJE.test(t)) return null;
  const [entero, dec = ""] = t.split(/[.,]/);
  const valor = BigInt(entero!) * 100n + BigInt(dec.padEnd(2, "0"));
  return valor > 0n && valor <= 10000n ? valor : null;
}

/** Para Prisma Decimal(5,2): 3000n → «30.00». */
export function porcentajeDecimal(p: bigint): string {
  return `${p / 100n}.${(p % 100n).toString().padStart(2, "0")}`;
}

/** Desde Decimal(5,2) («30.00» o «27.5»). */
export function desdePorcentajeDecimal(texto: string): bigint {
  const [entero, dec = ""] = texto.split(".");
  return BigInt(entero!) * 100n + BigInt(dec.padEnd(2, "0").slice(0, 2));
}

/** «30 %», «27,5 %». */
export function textoPorcentaje(p: bigint): string {
  const dec = p % 100n;
  return `${p / 100n}${dec ? `,${dec.toString().padStart(2, "0").replace(/0$/, "")}` : ""} %`;
}

/** Para un campo editable: «30» o «27,5». */
export function porcentajeEditable(p: bigint): string {
  return textoPorcentaje(p).replace(" %", "");
}

/** Regla de una profesional: por servicio o por categoría (exactamente uno de los dos). */
export type ReglaComision = { servicioId: string | null; categoriaId: string | null; porcentaje: bigint };

/**
 * Porcentaje que rige para un servicio: la regla del servicio y, si no hay, la de su categoría. null: ese
 * servicio no va a comisión para esa profesional.
 */
export function porcentajeAplicable(reglas: readonly ReglaComision[], servicioId: string, categoriaId: string | null): bigint | null {
  return reglas.find(r => r.servicioId === servicioId)?.porcentaje
    ?? (categoriaId ? reglas.find(r => r.categoriaId === categoriaId && !r.servicioId)?.porcentaje : undefined)
    ?? null;
}

/** Comisión al centavo, mitad hacia arriba: base × porcentaje. */
export function comisionDe(base: bigint, porcentaje: bigint): bigint {
  if (base <= 0n || porcentaje <= 0n) return 0n;
  const num = base * porcentaje;
  const q = num / 10000n, r = num % 10000n;
  return r * 2n >= 10000n ? q + 1n : q;
}

/**
 * Cómo queda un servicio para la profesional:
 * - A_COBRAR: va a comisión y la venta está cobrada por completo.
 * - PENDIENTE: va a comisión pero la clienta todavía debe parte (se cobra cuando se complete).
 * - SIN_COMISION: ese servicio no va a comisión para ella.
 */
export type EstadoComision = "A_COBRAR" | "PENDIENTE" | "SIN_COMISION";

export type ServicioRealizado = {
  estadoVenta: "PENDIENTE" | "COMPLETADA";
  /** No se le cobró a la clienta. No cambia la comisión: solo se cuenta aparte en el resumen. */
  bonificado: boolean;
  /** Precio en efectivo congelado en la venta (null en ventas anteriores a las comisiones). */
  base: bigint | null;
  /** Porcentaje congelado en la venta (null: no va a comisión). */
  porcentaje: bigint | null;
  /** Comisión por la venta de un pack (doc 69): se paga igual, pero no es un servicio hecho. */
  ventaPack?: boolean;
};

export function estadoComision(s: ServicioRealizado): EstadoComision {
  if (s.porcentaje === null || s.base === null) return "SIN_COMISION";
  return s.estadoVenta === "COMPLETADA" ? "A_COBRAR" : "PENDIENTE";
}

/** Lo que la profesional cobra por el servicio (0 si no va a comisión); un bonificado paga igual. */
export function comisionServicio(s: ServicioRealizado): bigint {
  const estado = estadoComision(s);
  return estado === "A_COBRAR" || estado === "PENDIENTE" ? comisionDe(s.base!, s.porcentaje!) : 0n;
}

export type ResumenComisiones = {
  /** Todos los servicios hechos en el período (sin las ventas anuladas). */
  realizados: number;
  aCobrar: { servicios: number; base: bigint; comision: bigint };
  pendientes: { servicios: number; comision: bigint };
  /** Cuántos de los realizados fueron sin cargo para la clienta: ya están contados en los otros grupos. */
  bonificados: number;
  sinComision: number;
};

export function resumirComisiones(servicios: readonly ServicioRealizado[]): ResumenComisiones {
  const r: ResumenComisiones = { realizados: servicios.filter(s => !s.ventaPack).length, aCobrar: { servicios: 0, base: 0n, comision: 0n }, pendientes: { servicios: 0, comision: 0n }, bonificados: 0, sinComision: 0 };
  for (const s of servicios) {
    if (s.bonificado) r.bonificados++;
    const estado = estadoComision(s);
    if (estado === "A_COBRAR") { r.aCobrar.servicios++; r.aCobrar.base += s.base!; r.aCobrar.comision += comisionServicio(s); }
    else if (estado === "PENDIENTE") { r.pendientes.servicios++; r.pendientes.comision += comisionServicio(s); }
    else if (!s.ventaPack) r.sinComision++;
  }
  return r;
}

export const MOTIVOS_BONIFICACION = ["Trabajo mal realizado por otra persona del staff", "Retoque en garantía", "Cortesía del local"] as const;

/** Motivo de un servicio bonificado: de 3 a 200 caracteres. */
export function validarMotivoBonificacion(texto: string | null | undefined): { error: string } | { motivo: string } {
  const m = normalizarTexto(texto);
  return m.length >= 3 && m.length <= 200 ? { motivo: m } : { error: "Indicá el motivo de la bonificación (de 3 a 200 caracteres)" };
}

export const MOTIVOS_CAMBIO_PROFESIONAL = ["La atendió otra persona y no se tocó «Pasar»", "El turno estaba a nombre de otra persona"] as const;

/** Motivo de cobrar un servicio a nombre de alguien distinto del turno (doc 57): de 3 a 200 caracteres. */
export function validarMotivoCambioProfesional(texto: string | null | undefined): { error: string } | { motivo: string } {
  const m = normalizarTexto(texto);
  return m.length >= 3 && m.length <= 200 ? { motivo: m } : { error: "Indicá por qué cambia quién lo hizo (de 3 a 200 caracteres)" };
}

/** Período de consulta: fechas locales AAAA-MM-DD, desde ≤ hasta, hasta 93 días (un trimestre). */
export function validarPeriodo(desde: string, hasta: string): { error: string } | { desde: string; hasta: string } {
  const valida = (f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(Date.parse(`${f}T00:00:00Z`)) && new Date(`${f}T00:00:00Z`).toISOString().startsWith(f);
  if (!valida(desde) || !valida(hasta)) return { error: "Fechas inválidas" };
  if (desde > hasta) return { error: "La fecha «desde» es posterior a «hasta»" };
  const dias = (Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000 + 1;
  if (dias > MAX_DIAS_PERIODO) return { error: `El período es de hasta ${MAX_DIAS_PERIODO} días` };
  return { desde, hasta };
}

/** Atajos de período a partir de hoy (fecha local): semana pasada (lunes a domingo), esta semana (lunes a hoy), quincena, mes y mes anterior. */
export function periodosRapidos(hoy: string): { clave: string; etiqueta: string; desde: string; hasta: string }[] {
  const d = new Date(`${hoy}T00:00:00Z`);
  const f = (x: Date) => x.toISOString().slice(0, 10);
  const lunes = new Date(d); lunes.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const dias = (n: number) => { const x = new Date(lunes); x.setUTCDate(lunes.getUTCDate() + n); return f(x); };
  const [a, m, dia] = hoy.split("-").map(Number) as [number, number, number];
  const mes = (n: number) => String(n).padStart(2, "0");
  const finMesAnterior = new Date(Date.UTC(a, m - 1, 0));
  const quincena = { desde: `${a}-${mes(m)}-${dia <= 15 ? "01" : "16"}`, hasta: hoy };
  return [
    { clave: "semana-pasada", etiqueta: "Semana pasada", desde: dias(-7), hasta: dias(-1) },
    { clave: "semana", etiqueta: "Esta semana", desde: f(lunes), hasta: hoy },
    { clave: "quincena", etiqueta: "Esta quincena", ...quincena },
    { clave: "mes", etiqueta: "Este mes", desde: `${a}-${mes(m)}-01`, hasta: hoy },
    { clave: "anterior", etiqueta: "Mes anterior", desde: f(new Date(Date.UTC(finMesAnterior.getUTCFullYear(), finMesAnterior.getUTCMonth(), 1))), hasta: f(finMesAnterior) },
  ];
}

// ─── Liquidación (etapa 2, definido con el usuario el 2026-12-05) ─────────────
//
// Una liquidación por profesional y sede, por fechas libres que no se pisan con otra vigente. Congela lo que se
// paga: cada servicio cobrado del período (y los de períodos ya liquidados que entonces estaban pendientes de
// cobro) una sola vez. Si después se anula la venta de un servicio ya liquidado, la liquidación siguiente lo
// descuenta con un ajuste (doc 02: lo cerrado no se reescribe).

export type TipoLineaLiquidacion = "COMISION" | "AJUSTE";
/** `correccionId`: la corrección que le asignó el servicio (null o ausente: la venta original, doc 57). */
export type LineaLiquidacion = { ventaItemId: string; correccionId?: string | null; tipo: TipoLineaLiquidacion; base: bigint; porcentaje: bigint; monto: bigint };

/** Un servicio de la profesional en la sede que todavía no se liquidó (venta no anulada). */
export type CandidatoLiquidacion = ServicioRealizado & { ventaItemId: string; correccionId?: string | null };
/** Una comisión ya liquidada que dejó de corresponderle (se anuló la venta o se corrigió quién lo hizo) y todavía no se ajustó. */
export type ComisionAnulada = { ventaItemId: string; correccionId?: string | null; base: bigint; porcentaje: bigint; monto: bigint };

export type PropuestaLiquidacion = {
  lineas: LineaLiquidacion[];
  comisiones: { servicios: number; monto: bigint };
  ajustes: { servicios: number; monto: bigint };
  /** Servicios del período que van a comisión pero la clienta todavía debe parte: quedan para la próxima. */
  pendientes: { servicios: number; comision: bigint };
  total: bigint;
};

/** Lo que entra en la liquidación: una COMISION por servicio cobrado y un AJUSTE negativo por cada una que dejó de corresponderle. */
export function armarLiquidacion(candidatos: readonly CandidatoLiquidacion[], anuladas: readonly ComisionAnulada[]): PropuestaLiquidacion {
  const p: PropuestaLiquidacion = { lineas: [], comisiones: { servicios: 0, monto: 0n }, ajustes: { servicios: 0, monto: 0n }, pendientes: { servicios: 0, comision: 0n }, total: 0n };
  for (const c of candidatos) {
    const estado = estadoComision(c);
    const monto = comisionServicio(c);
    if (estado === "PENDIENTE") { p.pendientes.servicios++; p.pendientes.comision += monto; continue; }
    // Una base 0 (servicio sin precio) no genera nada que pagar.
    if (estado !== "A_COBRAR" || monto <= 0n) continue;
    p.lineas.push({ ventaItemId: c.ventaItemId, ...c.correccionId ? { correccionId: c.correccionId } : {}, tipo: "COMISION", base: c.base!, porcentaje: c.porcentaje!, monto });
    p.comisiones.servicios++; p.comisiones.monto += monto;
  }
  for (const a of anuladas) {
    if (a.monto <= 0n) continue;
    p.lineas.push({ ventaItemId: a.ventaItemId, ...a.correccionId ? { correccionId: a.correccionId } : {}, tipo: "AJUSTE", base: a.base, porcentaje: a.porcentaje, monto: -a.monto });
    p.ajustes.servicios++; p.ajustes.monto -= a.monto;
  }
  p.total = p.comisiones.monto + p.ajustes.monto;
  return p;
}

/** El período a liquidar: el de las consultas (hasta 93 días) y que ya haya llegado (hasta ≤ hoy). */
export function validarPeriodoLiquidacion(desde: string, hasta: string, hoy: string): { error: string } | { desde: string; hasta: string } {
  const p = validarPeriodo(desde, hasta);
  if ("error" in p) return p;
  if (p.hasta > hoy) return { error: "No se liquida un período que todavía no terminó: «hasta» puede ser hoy como mucho" };
  return p;
}

/** ¿Se pisan dos períodos (ambas fechas incluidas)? */
export const periodosSeSuperponen = (a: { desde: string; hasta: string }, b: { desde: string; hasta: string }) => a.desde <= b.hasta && b.desde <= a.hasta;

/** El día siguiente a una fecha local (para proponer el período que sigue al último liquidado). */
export function diaSiguiente(fecha: string): string {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Motivo para rechazar una liquidación sin pagar (doc 42): de 3 a 200 caracteres. */
export function validarMotivoRechazoLiquidacion(texto: string | null | undefined): { error: string } | { motivo: string } {
  const m = normalizarTexto(texto);
  return m.length >= 3 && m.length <= 200 ? { motivo: m } : { error: "Indicá el motivo del rechazo (de 3 a 200 caracteres)" };
}

// ─── Adelantos (doc 42, etapa 4; definido con el usuario el 2026-12-16) ─────────

/** Un adelanto confirmado y lo que todavía falta descontar de él (saldo). */
export type AdelantoDisponible = { adelantoId: string; monto: bigint; saldo: bigint };
/** La parte de un adelanto que se descuenta en una liquidación: base = lo entregado, monto negativo. */
export type DescuentoAdelanto = { adelantoId: string; base: bigint; monto: bigint };

/**
 * Descuenta los adelantos confirmados de lo que se le debe, del más viejo al más nuevo, hasta dejar el total en 0.
 * Lo que no entra queda para la próxima liquidación (`quedan`). Un total en 0 o negativo no descuenta nada.
 */
export function descontarAdelantos(total: bigint, adelantos: readonly AdelantoDisponible[]): { lineas: DescuentoAdelanto[]; descontado: bigint; quedan: bigint } {
  let resta = total > 0n ? total : 0n, descontado = 0n, quedan = 0n;
  const lineas: DescuentoAdelanto[] = [];
  for (const a of adelantos) {
    if (a.saldo <= 0n) continue;
    const parte = a.saldo < resta ? a.saldo : resta;
    if (parte > 0n) { lineas.push({ adelantoId: a.adelantoId, base: a.monto, monto: -parte }); descontado += parte; resta -= parte; }
    quedan += a.saldo - parte;
  }
  return { lineas, descontado, quedan };
}

/**
 * Un pedido de adelanto (doc 55): cuánto y, opcional, para qué. El monto, en pesos con hasta 2 decimales. No hay tope:
 * el dueño lo aprueba viendo el saldo de la persona.
 */
export function validarPedidoAdelanto(d: { monto: string; motivo?: string | null }): { error: string } | { monto: bigint; motivo: string | null } {
  const monto = aCentavos(d.monto ?? "");
  if (monto === null || monto <= 0n || monto > 9_999_999_999_99n) return { error: "Monto inválido: mayor a cero, con hasta 2 decimales" };
  const m = validarMotivoAdelanto(d.motivo);
  return "error" in m ? m : { monto, motivo: m.motivo };
}

/** Motivo de un adelanto (opcional, hasta 200 caracteres): «para el alquiler», «a cuenta de la quincena». */
export function validarMotivoAdelanto(texto: string | null | undefined): { error: string } | { motivo: string | null } {
  const m = normalizarTexto(texto);
  return m.length <= 200 ? { motivo: m || null } : { error: "El motivo del adelanto tiene hasta 200 caracteres" };
}

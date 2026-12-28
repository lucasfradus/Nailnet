/**
 * Recibos que firma el staff (doc 60, D35, definido por el usuario el 2026-12-26). Reemplazan el papel: el de cada
 * liquidación pagada y el de cada entrega de uniforme (doc 61). Son comprobantes internos, no recibos de sueldo.
 *
 * El contenido queda escrito al generarse el recibo y no cambia: lo que se firma es exactamente lo que se ve. La
 * firma (en pantalla o en papel) y los avisos («No lo recibí») van aparte y tampoco se editan.
 */

export type EstadoRecibo = "PENDIENTE" | "OBSERVADO" | "FIRMADO" | "FIRMADO_PAPEL" | "ANULADO";
export type TipoRecibo = "PAGO" | "UNIFORME";
export type TipoFirmaRecibo = "DIGITAL" | "PAPEL";
export const TIPOS_OBSERVACION = ["NO_RECIBIDO", "MONTO_NO_COINCIDE", "PRENDAS_NO_COINCIDEN"] as const;
export type TipoObservacion = (typeof TIPOS_OBSERVACION)[number];
/** Qué se puede avisar en cada tipo de recibo. */
export const OBSERVACIONES_DE: Record<TipoRecibo, readonly TipoObservacion[]> = { PAGO: ["NO_RECIBIDO", "MONTO_NO_COINCIDE"], UNIFORME: ["NO_RECIBIDO", "PRENDAS_NO_COINCIDEN"] };

/** La firma cierra el recibo aunque antes haya habido avisos. `anulado`: se anuló la entrega de uniforme, firmada o no. */
export function estadoRecibo(r: { firma: { tipo: TipoFirmaRecibo } | null; observaciones: readonly unknown[]; anulado?: boolean }): EstadoRecibo {
  if (r.anulado) return "ANULADO";
  if (r.firma) return r.firma.tipo === "PAPEL" ? "FIRMADO_PAPEL" : "FIRMADO";
  return r.observaciones.length ? "OBSERVADO" : "PENDIENTE";
}

export function validarObservacion(o: { tipo: string; comentario: string }, recibo: TipoRecibo = "PAGO"): { tipo: TipoObservacion; comentario: string } | { error: string } {
  if (!(OBSERVACIONES_DE[recibo] as readonly string[]).includes(o.tipo)) return { error: recibo === "PAGO" ? "Elegí qué pasó: no lo recibiste o el monto no coincide" : "Elegí qué pasó: no lo recibiste o las prendas no coinciden" };
  const comentario = (o.comentario ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
  if (comentario.length < 3 || comentario.length > 500) return { error: "Contá qué pasó (de 3 a 500 caracteres)" };
  return { tipo: o.tipo as TipoObservacion, comentario };
}

// ─── Recibo de pago ───────────────────────────────────────────────────────────

/** Una línea del detalle. Los montos van en centavos, como texto: el contenido se guarda en JSON. */
export type LineaRecibo = { concepto: string; detalle: string; monto: string };
export type ContenidoReciboPago = {
  organizacion: string; sede: string; nombre: string;
  desde: string; hasta: string;
  /** Día local de la sede en que se pagó. */
  pagadoEl: string;
  /** null: no se entregó plata, lo cubrieron los adelantos. */
  medioPago: string | null;
  lineas: LineaRecibo[]; adelantos: LineaRecibo[];
  /** Antes de los adelantos. */
  generado: string; descontado: string; total: string;
};

type LineaLiquidada = { tipo: "SUELDO" | "HORAS" | "SUELDO_SEMANAL" | "MINIMO" | "COMISION" | "AJUSTE" | "AJUSTE_MANUAL" | "ADELANTO"; monto: bigint; fecha: string; hasta: string | null; cantidad: number | null; servicio: string; clienta: string };
const corta = (f: string) => f.split("-").reverse().join("/");
const horas = (minutos: number) => `${Math.floor(minutos / 60)} h${minutos % 60 ? ` ${minutos % 60} min` : ""}`;

function lineaRecibo(l: LineaLiquidada): LineaRecibo {
  const monto = l.monto.toString();
  switch (l.tipo) {
    case "SUELDO": return { concepto: "Sueldo", detalle: `del ${corta(l.fecha)} al ${corta(l.hasta ?? l.fecha)}`, monto };
    case "SUELDO_SEMANAL": return { concepto: "Sueldo semanal", detalle: `del ${corta(l.fecha)} al ${corta(l.hasta ?? l.fecha)}`, monto };
    // `clienta` trae la cuenta: las comisiones de la semana, el mínimo y cuál se pagó.
    case "MINIMO": return { concepto: "Mínimo garantizado", detalle: `semana del ${corta(l.fecha)} al ${corta(l.hasta ?? l.fecha)} · ${l.clienta}`, monto };
    case "HORAS": return { concepto: "Horas en el local", detalle: `${corta(l.fecha)} · ${horas(l.cantidad ?? 0)}${l.clienta ? ` · ${l.clienta}` : ""}`, monto };
    // `clienta` trae acá el motivo del ajuste. En un servicio, la clienta no va: el recibo circula impreso.
    case "AJUSTE_MANUAL": return { concepto: l.servicio, detalle: l.clienta, monto };
    case "AJUSTE": return { concepto: l.servicio, detalle: `${corta(l.fecha)} · ajuste de lo ya liquidado`, monto };
    case "ADELANTO": return { concepto: "Adelanto", detalle: `entregado el ${corta(l.fecha)}`, monto };
    case "COMISION": return { concepto: l.servicio, detalle: corta(l.fecha), monto };
  }
}

/** Lo que dice el recibo de una liquidación pagada. No recalcula nada: copia lo liquidado. */
export function contenidoReciboPago(d: {
  organizacion: string; sede: string; nombre: string; desde: string; hasta: string; pagadoEl: string; medioPago: string; total: bigint; lineas: readonly LineaLiquidada[];
}): ContenidoReciboPago {
  const suma = (ls: readonly LineaLiquidada[]) => ls.reduce((s, l) => s + l.monto, 0n);
  const adelantos = d.lineas.filter(l => l.tipo === "ADELANTO"), resto = d.lineas.filter(l => l.tipo !== "ADELANTO");
  return {
    organizacion: d.organizacion, sede: d.sede, nombre: d.nombre, desde: d.desde, hasta: d.hasta, pagadoEl: d.pagadoEl,
    medioPago: d.total === 0n ? null : d.medioPago,
    lineas: resto.map(lineaRecibo), adelantos: adelantos.map(lineaRecibo),
    generado: suma(resto).toString(), descontado: suma(adelantos).toString(), total: d.total.toString(),
  };
}

import { aCentavos } from "./catalogo.ts";
import { sumarDias } from "./gastos.ts";

/**
 * Packs de sesiones (reunión con Sicurella del 2026-12-28; doc 69). Reglas puras: qué se carga, cuántas sesiones
 * quedan, desde cuándo corre la vigencia y en qué estado está. Un pack es personal, vale en la sede donde se compró y
 * su vigencia corre desde el primer turno. Los porcentajes, precios y plazos se cargan en cada pack: acá no hay ninguno.
 */

export const MAX_SESIONES_PACK = 50;
export const MAX_VIGENCIA_PACK_DIAS = 1095;

export type EstadoSesion = "RESERVADA" | "USADA" | "PERDIDA" | "LIBERADA";
/** `dia`: fecha local del turno (AAAA-MM-DD). */
export type SesionDePack = { numero: number; estado: EstadoSesion; dia: string };
export type CondicionesPack = { sesionesPagas: number; sesionesBonificadas: number; vigenciaDias: number };

export const totalSesiones = (p: Pick<CondicionesPack, "sesionesPagas" | "sesionesBonificadas">) => p.sesionesPagas + p.sesionesBonificadas;
/** «4 + 1» o «6 sesiones» si no tiene bonificadas. */
export const textoSesiones = (p: Pick<CondicionesPack, "sesionesPagas" | "sesionesBonificadas">) =>
  p.sesionesBonificadas ? `${p.sesionesPagas} + ${p.sesionesBonificadas}` : `${p.sesionesPagas} ${p.sesionesPagas === 1 ? "sesión" : "sesiones"}`;

const vigentes = (sesiones: readonly SesionDePack[]) => sesiones.filter(s => s.estado !== "LIBERADA");

/** Último día para usarlo: el del primer turno más la vigencia. null: todavía no tuvo ningún turno, no corre. */
export function vencePack(p: Pick<CondicionesPack, "vigenciaDias">, sesiones: readonly SesionDePack[]): string | null {
  const primero = vigentes(sesiones).map(s => s.dia).sort()[0];
  return primero ? sumarDias(primero, p.vigenciaDias) : null;
}

/** El primer número libre, o null si ya están todas usadas, perdidas o con turno. */
export function numeroLibre(p: Pick<CondicionesPack, "sesionesPagas" | "sesionesBonificadas">, sesiones: readonly SesionDePack[]): number | null {
  const ocupados = new Set(vigentes(sesiones).map(s => s.numero));
  for (let n = 1; n <= totalSesiones(p); n++) if (!ocupados.has(n)) return n;
  return null;
}

/**
 * ¿Se puede poner una sesión ese día? Todas las sesiones (la nueva incluida) tienen que caer dentro de la vigencia, que
 * se cuenta desde la primera: adelantar el primer turno también adelanta el vencimiento.
 */
export function problemaDeFecha(p: Pick<CondicionesPack, "vigenciaDias">, sesiones: readonly SesionDePack[], dia: string): string | null {
  const dias = [...vigentes(sesiones).map(s => s.dia), dia].sort();
  const vence = sumarDias(dias[0]!, p.vigenciaDias);
  if (dias.at(-1)! <= vence) return null;
  return dia > vence ? `El pack vence el ${fechaCorta(vence)}: ese turno es posterior` : `Con un turno el ${fechaCorta(dia)} el pack vencería el ${fechaCorta(vence)}, antes de otro turno que ya tiene`;
}
const fechaCorta = (f: string) => f.split("-").reverse().join("/");

export type EstadoPack = "SIN_PAGAR" | "VIGENTE" | "TERMINADO" | "VENCIDO" | "ANULADO";
export const ESTADOS_PACK: Record<EstadoPack, string> = { SIN_PAGAR: "Sin pagar", VIGENTE: "Vigente", TERMINADO: "Terminado", VENCIDO: "Vencido", ANULADO: "Anulado" };

/** `hoy`: fecha local de la sede. `vencidas`: las que quedaron sin usar al vencer. */
export function resumenPack(p: CondicionesPack & { pagado: boolean; anulado: boolean }, sesiones: readonly SesionDePack[], hoy: string) {
  const v = vigentes(sesiones), contar = (e: EstadoSesion) => v.filter(s => s.estado === e).length;
  const total = totalSesiones(p), vence = vencePack(p, sesiones), libres = total - v.length;
  const vencido = vence !== null && hoy > vence;
  const usadas = contar("USADA"), perdidas = contar("PERDIDA"), reservadas = contar("RESERVADA");
  const estado: EstadoPack = p.anulado ? "ANULADO" : usadas + perdidas === total ? "TERMINADO" : vencido ? "VENCIDO" : !p.pagado ? "SIN_PAGAR" : "VIGENTE";
  return { total, usadas, perdidas, reservadas, disponibles: vencido || p.anulado ? 0 : libres, vencidas: vencido && !p.anulado ? libres : 0, vence, estado };
}

export type DatosPack = { nombre: string; servicioId: string; sesionesPagas: string; sesionesBonificadas: string; precio: string; vigenciaDias: string; comisionSesion: string; comisionVenta: string; reservableOnline: boolean; activo: boolean };
export type PackValido = CondicionesPack & { nombre: string; servicioId: string; precio: bigint; comisionSesion: bigint | null; comisionVenta: bigint | null; reservableOnline: boolean; activo: boolean };

const entero = (t: string, min: number, max: number) => { const v = t.trim(); if (!/^\d{1,5}$/.test(v)) return null; const n = parseInt(v, 10); return n >= min && n <= max ? n : null; };
/** Porcentaje en centésimas («5», «12,5»). undefined: inválido; null: vacío (no paga). */
function porcentaje(t: string): bigint | null | undefined {
  if (!t.trim()) return null;
  const v = aCentavos(t);
  return v !== null && v > 0n && v <= 10_000n ? v : undefined;
}

export function validarPack(d: DatosPack): { error: string } | { datos: PackValido } {
  const nombre = d.nombre.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!nombre || nombre.length > 80) return { error: "Poné un nombre de hasta 80 caracteres" };
  if (!d.servicioId) return { error: "Elegí el servicio del pack" };
  const sesionesPagas = entero(d.sesionesPagas, 1, MAX_SESIONES_PACK), sesionesBonificadas = entero(d.sesionesBonificadas || "0", 0, MAX_SESIONES_PACK);
  if (sesionesPagas === null) return { error: `Las sesiones pagas van de 1 a ${MAX_SESIONES_PACK}` };
  if (sesionesBonificadas === null) return { error: `Las sesiones bonificadas van de 0 a ${MAX_SESIONES_PACK}` };
  const precio = aCentavos(d.precio);
  if (precio === null || precio <= 0n) return { error: "Indicá el precio de lista del pack" };
  const vigenciaDias = entero(d.vigenciaDias, 1, MAX_VIGENCIA_PACK_DIAS);
  if (vigenciaDias === null) return { error: `La vigencia va de 1 a ${MAX_VIGENCIA_PACK_DIAS} días` };
  const comisionSesion = porcentaje(d.comisionSesion), comisionVenta = porcentaje(d.comisionVenta);
  if (comisionSesion === undefined || comisionVenta === undefined) return { error: "Las comisiones van de 0,01 a 100 % (vacío: no paga)" };
  return { datos: { nombre, servicioId: d.servicioId, sesionesPagas, sesionesBonificadas, precio, vigenciaDias, comisionSesion, comisionVenta, reservableOnline: d.reservableOnline, activo: d.activo } };
}

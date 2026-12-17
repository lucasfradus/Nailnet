// Sueldo mensual y por hora (doc 42, etapa 5; definido con el usuario el 2026-12-16). La modalidad de pago de cada
// persona del staff en cada sede (con su fecha desde), las horas en el local según las presencias, lo que decía su
// jornada para comparar, y la corrección de una salida mal marcada. El cálculo de la liquidación vive en
// liquidaciones.ts; las reglas puras, en @nailnet/domain/sueldos.
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc, diaSemana } from "@nailnet/domain/agenda";
import { importe } from "@nailnet/domain/catalogo";
import { modalidadDelDia, validarModalidad, type Modalidad, type TipoModalidad } from "@nailnet/domain/sueldos";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds } from "./access.ts";
import { centavos } from "./caja.ts";
import { hoyEnSede, nombreCompleto, puedeEnSede } from "./liquidaciones.ts";

type Cliente = Database | Prisma.TransactionClient;
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);
const fechaCorta = (f: string) => f.split("-").reverse().join("/");
const siguiente = (f: string) => { const d = fechaDb(f); d.setUTCDate(d.getUTCDate() + 1); return fechaTexto(d); };

// ─── Modalidad de pago ────────────────────────────────────────────────────────

/** Las modalidades de esa persona en la sede, de la más vieja a la más nueva (las de la misma fecha, por carga). */
export async function modalidadesDe(db: Cliente, organizacionId: string, profesionalId: string, sedeId: string): Promise<Modalidad[]> {
  const filas = await db.modalidadPagoStaff.findMany({
    where: { organizacionId, profesionalId, sedeId }, orderBy: [{ desde: "asc" }, { createdAt: "asc" }],
    select: { id: true, tipo: true, desde: true, sueldoMensual: true, tarifaHora: true },
  });
  // Dos el mismo día: vale la última cargada (modalidadDelDia se queda con la última de igual fecha).
  return filas.map(m => ({
    id: m.id, tipo: m.tipo as TipoModalidad, desde: fechaTexto(m.desde),
    sueldoMensual: m.sueldoMensual === null ? null : centavos(m.sueldoMensual), tarifaHora: m.tarifaHora === null ? null : centavos(m.tarifaHora),
  }));
}

/** El último día ya liquidado (en una liquidación no rechazada) de esa persona en la sede. */
async function ultimaLiquidada(db: Cliente, organizacionId: string, profesionalId: string, sedeId: string) {
  const l = await db.liquidacionComision.findFirst({ where: { organizacionId, profesionalId, sedeId, estado: { not: "RECHAZADA" } }, orderBy: { hasta: "desc" }, select: { hasta: true } });
  return l ? fechaTexto(l.hasta) : null;
}

/**
 * La modalidad vigente hoy, las que empiezan más adelante y la historia, para la administración de la sede.
 * `puedeCambiar`: el dueño (liquidacion:aprobar), que es quien define cuánto se paga.
 */
export async function modalidadesDeSede(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; profesionalId: string }) {
  exigirIds(filtro.sedeId, filtro.profesionalId);
  if (!await puedeEnSede(db, actorId, organizacionId, filtro.sedeId, "liquidacion:cargar")) throw new AccesoDenegado();
  const [lista, hoy, puedeCambiar, ultima] = await Promise.all([
    modalidadesDe(db, organizacionId, filtro.profesionalId, filtro.sedeId),
    hoyEnSede(db, filtro.sedeId),
    puedeEnSede(db, actorId, organizacionId, filtro.sedeId, "liquidacion:aprobar"),
    ultimaLiquidada(db, organizacionId, filtro.profesionalId, filtro.sedeId),
  ]);
  const vigente = modalidadDelDia(lista, hoy);
  return { vigente, proximas: lista.filter(m => m.desde > hoy), historia: [...lista].reverse(), hoy, puedeCambiar, desdeMinimo: ultima ? siguiente(ultima) : null };
}

/**
 * El dueño define cómo cobra una persona del staff en la sede desde una fecha. No puede empezar en un período ya
 * liquidado (lo liquidado no se recalcula). Para corregir una carga, se carga otra con la misma fecha: vale la última.
 */
export async function guardarModalidad(db: Database, actorId: string, organizacionId: string, datos: { sedeId: string; profesionalId: string; tipo: string; sueldoMensual?: string | null; tarifaHora?: string | null; desde: string }) {
  exigirIds(datos.sedeId, datos.profesionalId);
  const v = validarModalidad(datos);
  if ("error" in v) throw new DatosInvalidos(v.error);
  return db.$transaction(async tx => {
    if (!await puedeEnSede(tx, actorId, organizacionId, datos.sedeId, "liquidacion:aprobar")) throw new AccesoDenegado();
    const p = await tx.profesional.findFirst({ where: { id: datos.profesionalId, organizacionId, sedes: { some: { sedeId: datos.sedeId } } }, select: { id: true, nombre: true, apellido: true } });
    if (!p) throw new DatosInvalidos("Esa persona del staff no trabaja en la sede");
    // El mismo lock que la carga de liquidaciones: no se cruza con una que se está cargando.
    await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`liquidacion:${p.id}:${datos.sedeId}`}, 0))) AS l`;
    const ultima = await ultimaLiquidada(tx, organizacionId, p.id, datos.sedeId);
    if (ultima && v.desde <= ultima) throw new DatosInvalidos(`Ya está liquidado hasta el ${fechaCorta(ultima)}: la modalidad puede empezar desde el ${fechaCorta(siguiente(ultima))}`);
    const m = await tx.modalidadPagoStaff.create({
      data: {
        organizacionId, sedeId: datos.sedeId, profesionalId: p.id, tipo: v.tipo, desde: fechaDb(v.desde), creadaPorId: actorId,
        sueldoMensual: v.sueldoMensual === null ? null : importe(v.sueldoMensual), tarifaHora: v.tarifaHora === null ? null : importe(v.tarifaHora),
      },
      select: { id: true },
    });
    await auditar(tx, organizacionId, actorId, "staff.modalidad.guardar", "ModalidadPagoStaff", m.id, {
      profesional: nombreCompleto(p), sedeId: datos.sedeId, tipo: v.tipo, desde: v.desde,
      sueldoMensual: v.sueldoMensual === null ? null : importe(v.sueldoMensual), tarifaHora: v.tarifaHora === null ? null : importe(v.tarifaHora),
    });
    return m;
  });
}

// ─── Horas en el local ────────────────────────────────────────────────────────

export type PresenciaAbierta = { id: string; fecha: string; entrada: string };

/**
 * Las horas en el local de esa persona en la sede, por día (el de la entrada, en la hora local de la sede), del
 * período, con lo que decía su jornada ese día para comparar; y las presencias sin salida (no se pueden contar).
 */
export async function horasDelPeriodo(db: Cliente, organizacionId: string, sel: { sedeId: string; profesionalId: string; desde: string; hasta: string }) {
  const { timezone: tz } = await db.sede.findUniqueOrThrow({ where: { id: sel.sedeId }, select: { timezone: true } });
  const [presencias, horarios] = await Promise.all([
    db.presenciaProfesional.findMany({
      where: { organizacionId, sedeId: sel.sedeId, profesionalId: sel.profesionalId, entrada: { gte: aUtc(sel.desde, 0, tz), lt: aUtc(siguiente(sel.hasta), 0, tz) } },
      orderBy: { entrada: "asc" }, select: { id: true, entrada: true, salida: true },
    }),
    db.horarioProfesional.findMany({
      where: { organizacionId, sedeId: sel.sedeId, profesionalId: sel.profesionalId },
      select: { diaSemana: true, inicioMinutos: true, finMinutos: true, vigenteDesde: true, vigenteHasta: true },
    }),
  ]);
  const hhmm = (d: Date) => { const m = aLocal(d, tz).minutos; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
  const porDia = new Map<string, { fecha: string; minutos: number; tramos: string[] }>();
  const abiertas: PresenciaAbierta[] = [];
  for (const p of presencias) {
    const fecha = aLocal(p.entrada, tz).fecha;
    if (!p.salida) { abiertas.push({ id: p.id, fecha, entrada: hhmm(p.entrada) }); continue; }
    const d = porDia.get(fecha) ?? porDia.set(fecha, { fecha, minutos: 0, tramos: [] }).get(fecha)!;
    d.minutos += Math.round((p.salida.getTime() - p.entrada.getTime()) / 60_000);
    d.tramos.push(`${hhmm(p.entrada)} a ${hhmm(p.salida)}`);
  }
  const jornada = (fecha: string) => horarios
    .filter(h => h.diaSemana === diaSemana(fecha) && (!h.vigenteDesde || fechaTexto(h.vigenteDesde) <= fecha) && (!h.vigenteHasta || fechaTexto(h.vigenteHasta) >= fecha))
    .reduce((s, h) => s + h.finMinutos - h.inicioMinutos, 0);
  return { dias: [...porDia.values()].map(d => ({ ...d, jornada: jornada(d.fecha) })), abiertas };
}

/**
 * Corrige la salida de una presencia (sin salida, o mal marcada) a una hora del mismo día de la entrada, en la hora
 * local de la sede. Lo hace quien carga liquidaciones en la sede; queda auditado con lo que había.
 */
export async function corregirSalida(db: Database, actorId: string, organizacionId: string, presenciaId: string, hora: string, ahora = new Date()) {
  exigirIds(presenciaId);
  const hm = /^(\d{1,2}):(\d{2})$/.exec(hora.trim());
  if (!hm || Number(hm[1]) > 23 || Number(hm[2]) > 59) throw new DatosInvalidos("Indicá la hora de salida (por ejemplo, 19:30)");
  return db.$transaction(async tx => {
    const p = await tx.presenciaProfesional.findFirst({ where: { id: presenciaId, organizacionId }, select: { id: true, sedeId: true, profesionalId: true, entrada: true, salida: true, sede: { select: { timezone: true } } } });
    if (!p) throw new AccesoDenegado();
    if (!await puedeEnSede(tx, actorId, organizacionId, p.sedeId, "liquidacion:cargar")) throw new AccesoDenegado();
    const salida = aUtc(aLocal(p.entrada, p.sede.timezone).fecha, Number(hm[1]) * 60 + Number(hm[2]), p.sede.timezone);
    if (salida <= p.entrada) throw new DatosInvalidos("La salida tiene que ser después de la entrada");
    if (salida > ahora) throw new DatosInvalidos("La salida no puede ser una hora que todavía no pasó");
    // La salida corregida no puede pisar otra entrada posterior de la misma persona.
    const pisa = await tx.presenciaProfesional.count({ where: { organizacionId, profesionalId: p.profesionalId, id: { not: p.id }, entrada: { gt: p.entrada, lt: salida } } });
    if (pisa) throw new DatosInvalidos("Esa salida se pisa con otra entrada posterior de la misma persona");
    await tx.presenciaProfesional.update({ where: { id: p.id }, data: { salida, salidaPorId: actorId } });
    await auditar(tx, organizacionId, actorId, "staff.presencia.corregir_salida", "PresenciaProfesional", p.id, { antes: p.salida?.toISOString() ?? null, despues: salida.toISOString() });
  });
}

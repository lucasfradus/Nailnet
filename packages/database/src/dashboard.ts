// Dashboard de la sede (doc 48): de un vistazo, cómo va el local. Para la administración de sede (y quien
// tenga `reporte:leer` sobre la sede). Solo lectura: junta lo que ya calculan el tablero de recepción
// (doc 29) y los reportes (doc 30), y agrega la comparación del mes en curso con el mismo tramo del anterior.
// Dinero en centavos (bigint).
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { resumirCaja } from "@nailnet/domain/caja";
import type { Universo } from "@nailnet/domain/catalogo";
import { mesDe, sumarDias } from "@nailnet/domain/gastos";
import { mismoTramoMesAnterior } from "@nailnet/domain/reportes";
import type { Database } from "./client.ts";
import { exigirIds } from "./access.ts";
import { centavos } from "./caja.ts";
import { resumenAvisosWeb } from "./avisos-web.ts";
import { reporteSede } from "./reportes.ts";
import { tableroSede } from "./tablero.ts";

/** «Para resolver»: gift cards con servicios sin canjear que vencen dentro de estos días. */
export const GIFT_CARDS_POR_VENCER_DIAS = 15;
/** «Para resolver»: cierres de caja con diferencia de los últimos días. */
export const CAJAS_CON_DIFERENCIA_DIAS = 7;

const minutosDesde = (d: Date, ahora: Date) => Math.max(0, Math.round((ahora.getTime() - d.getTime()) / 60_000));

export async function dashboardSede(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; universo?: Universo | null }, ahora = new Date()) {
  exigirIds(filtro.sedeId);
  const tz = (await db.sede.findFirst({ where: { id: filtro.sedeId, organizacionId }, select: { timezone: true } }))?.timezone;
  if (!tz) throw new AccesoDenegado();
  const hoy = aLocal(ahora, tz).fecha;
  const mes = { desde: mesDe(hoy).desde, hasta: hoy };
  const anterior = mismoTramoMesAnterior(hoy);
  // Cada reporte vuelve a autorizar (`reporte:leer` sobre la sede) y valida el universo. Antes que nada
  // de lo demás: sin permiso no se consulta ni la caja.
  const pedir = (p: { desde: string; hasta: string }) => reporteSede(db, actorId, organizacionId, { sedeId: filtro.sedeId, ...p, universo: filtro.universo ?? null }, ahora);
  const actual = await pedir(mes);
  const previo = await pedir(anterior);
  const dia = await pedir({ desde: hoy, hasta: hoy });
  const universo = actual.universo;
  const base = { organizacionId, sedeId: filtro.sedeId };

  // Ahora: lo del tablero. Quien ve reportes pero no gestiona turnos en la sede no lo ve (no es un error).
  const tablero = await tableroSede(db, actorId, organizacionId, filtro.sedeId, ahora, { universo }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  const enLocal = tablero?.profesionales.filter(p => (p.presencia && !p.presencia.otraSede) || (p.atencion && !p.atencion.enOtraSede)) ?? [];
  const esperando = tablero ? [...tablero.esperas.map(e => e.llegada), ...tablero.llegaron.map(r => r.llegoEn)] : [];

  // La caja es de toda la sede: se muestra igual con un universo elegido.
  const abierta = await db.caja.findFirst({ where: { ...base, estado: "ABIERTA" }, select: { montoInicial: true, movimientos: { select: { tipo: true, monto: true } } } });
  const cajasConDiferencia = await db.caja.findMany({
    where: { ...base, estado: "CERRADA", cerradaEn: { gte: new Date(ahora.getTime() - CAJAS_CON_DIFERENCIA_DIAS * 86_400_000) }, diferencia: { not: 0 } },
    orderBy: { cerradaEn: "desc" }, select: { id: true, cerradaEn: true, diferencia: true },
  });
  const giftCardsPorVencer = await db.giftCard.count({
    where: { ...base, anuladaEn: null, venceEn: { gt: ahora, lte: new Date(ahora.getTime() + GIFT_CARDS_POR_VENCER_DIAS * 86_400_000) }, items: { some: { canjeadoEn: null } } },
  });
  const avisos = await resumenAvisosWeb(db, actorId, organizacionId, filtro.sedeId, ahora);

  // Serie diaria de ventas: un valor por día del tramo (cero si no hubo ventas), alineados por número de día.
  const serie = (p: { desde: string; hasta: string }, porDia: { fecha: string; total: bigint }[]) => {
    const total = new Map(porDia.map(d => [d.fecha, d.total]));
    const dias: bigint[] = [];
    for (let d = p.desde; d <= p.hasta; d = sumarDias(d, 1)) dias.push(total.get(d) ?? 0n);
    return dias;
  };
  const indicadores = (r: typeof actual) => ({
    vendido: r.ventas.total,
    ticketPromedio: r.ventas.ticketPromedio,
    atendidos: r.turnos.atendidos,
    ocupacion: r.ocupacion.porcentaje,
    ausentismo: r.turnos.tasaAusentismo,
    clientasNuevas: r.clientes.nuevos,
  });

  return {
    sede: actual.sede, hoy, universo, universos: actual.universos,
    ahora: tablero ? {
      enLocal: enLocal.length,
      atendiendo: enLocal.filter(p => p.atencion).length,
      libres: enLocal.filter(p => !p.atencion).length,
      esperando: esperando.length,
      esperaMasLargaMinutos: esperando.length ? minutosDesde(new Date(Math.min(...esperando.map(d => d.getTime()))), ahora) : null,
      porCobrar: tablero.porCobrar.length,
    } : null,
    caja: abierta
      ? { abierta: true, efectivo: resumirCaja(centavos(abierta.montoInicial), abierta.movimientos.map(m => ({ tipo: m.tipo, monto: centavos(m.monto) }))).esperado }
      : { abierta: false, efectivo: null },
    dia: {
      turnos: { total: dia.turnos.total, atendidos: dia.turnos.atendidos, porAtender: dia.turnos.confirmados + dia.turnos.pendientes, ausentes: dia.turnos.ausentes },
      vendido: dia.ventas.total,
      // Por medio: son de la venta completa, así que con un universo no se parten (null).
      cobros: dia.cobros?.porMedio.map(c => ({ medio: c.medio, neto: c.neto })) ?? null,
      ocupacion: dia.ocupacion.porcentaje,
      reservasWebSinVer: avisos?.pendientes ?? null,
    },
    mes: {
      actual: { ...mes, ...indicadores(actual) },
      anterior: { ...anterior, ...indicadores(previo) },
      serie: { actual: serie(mes, actual.ventas.porDia), anterior: serie(anterior, previo.ventas.porDia) },
    },
    pendientes: {
      cajasConDiferencia: cajasConDiferencia.map(c => ({ id: c.id, cerradaEn: c.cerradaEn!, diferencia: centavos(c.diferencia!) })),
      giftCardsPorVencer,
    },
  };
}
export type DashboardSede = Awaited<ReturnType<typeof dashboardSede>>;

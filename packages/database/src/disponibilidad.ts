import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc, validarFecha } from "@nailnet/domain/agenda";
import { servicioEfectivo, type Sena } from "@nailnet/domain/catalogo";
import { aIntervalos, aperturaDelDia, armadosCarrito, asignarEn, buscarTurnos, MAXIMO_SERVICIOS_RECEPCION, MAXIMO_SERVICIOS_RESERVA, estadoAhora, jornadaDelDia, ocupacionDelDia, type Consulta, type DatosProfesional, type EstadoAhora, type Intervalo, type Turno } from "@nailnet/domain/disponibilidad";
import type { Database } from "./client.ts";
import type { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, exigirIds, sedesConPermiso } from "./access.ts";
import { configuracionEfectiva } from "./configuracion.ts";
import { paresSimultaneos } from "./simultaneos.ts";

type Db = Database | Prisma.TransactionClient;
export type Canal = "ONLINE" | "RECEPCION";
/**
 * `conAnterior`: el ítem empieza junto con el anterior (doc 29). `recursoIds`: las unidades de recurso que
 * eligió recepción (doc 31, etapa 4: la cabina la elige siempre recepción). Las dos cosas, solo en recepción.
 */
export type Pedido = { sedeId: string; fecha: string; canal: Canal; items: { servicioId: string; profesionalId?: string | null; conAnterior?: boolean; recursoIds?: string[] }[] };
/**
 * `ignorarReservaId`: la ocupación de esa reserva no cuenta (para ofrecer a dónde moverla, doc 31).
 * `pisar`: «sentar igual» (doc 31, etapa 3a). Para esas profesionales, los turnos reservados que todavía no
 * empezaron no cuentan como ocupación; siguen contando sus atenciones en curso (aunque se hayan pasado del
 * estimado), sus ausencias y su jornada, y los recursos de cualquier turno (un sillón ocupado no se pisa).
 */
export type OpcionesConsulta = { ignorarReservaId?: string | null; pisar?: Iterable<string> | null };
/** Lo que «sentar igual» puede pisar (doc 31, etapa 3a): un turno vigente que todavía no empezó. Un turno ya atendido o ausente no. */
export const TURNO_PISABLE: Prisma.ReservaWhereInput = { estado: { in: ["CONFIRMADA", "PENDIENTE_PAGO", "PAGO_EN_REVISION"] }, iniciadaEn: null };

/** Falta configuración que el negocio todavía no definió: el motor no supone valores. */
export class ConfiguracionIncompleta extends Error {
  constructor(public faltantes: string[]) { super(`Configuración incompleta: ${faltantes.join(", ")}`); this.name = "ConfiguracionIncompleta"; }
}

/** Reservas que ocupan agenda: firmes o pendientes todavía vigentes. Una retención vencida no bloquea aunque el worker no la haya expirado. */
export function reservaActiva(ahora: Date): Prisma.ReservaWhereInput {
  return { OR: [{ estado: { in: ["CONFIRMADA", "ATENDIDA", "AUSENTE"] } }, { estado: { in: ["PENDIENTE_PAGO", "PAGO_EN_REVISION"] }, expiraEn: { gt: ahora } }] };
}
const fecha = (d: Date | null) => (d === null ? null : d.toISOString().slice(0, 10));
const senaDe = (tipo: string | null, valor: Prisma.Decimal | null): Sena => (tipo ? { tipo: tipo as "FIJA", valor: valor === null ? null : tipo === "PORCENTAJE" ? valor.toFixed(0) : valor.toFixed(2) } : null);
const sumarDias = (f: string, n: number) => new Date(Date.parse(`${f}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const MARGEN = 4 * 3_600_000;
export const semanal = <T extends { diaSemana: number; inicioMinutos: number; finMinutos: number; vigenteDesde: Date | null; vigenteHasta: Date | null }>(f: T) =>
  ({ diaSemana: f.diaSemana, inicioMinutos: f.inicioMinutos, finMinutos: f.finMinutos, vigenteDesde: fecha(f.vigenteDesde), vigenteHasta: fecha(f.vigenteHasta) });

/**
 * Arma la consulta del motor desde la base para un pedido ya autorizado. Se usa igual para mostrar
 * turnos y, dentro de la transacción con locks, para revalidar una retención (C05).
 */
/**
 * `bloqueados`: dentro de la transacción de retención, limita candidatos y recursos a las filas ya
 * bloqueadas. Así no puede asignarse un profesional o recurso que apareció después de tomar los locks.
 */
export async function cargarConsulta(db: Db, organizacionId: string, pedido: Pedido, ahora: Date, bloqueados?: { profesionales: ReadonlySet<string>; recursos: ReadonlySet<string> }, opciones: OpcionesConsulta = {}) {
  const { sedeId, canal } = pedido;
  if (!validarFecha(pedido.fecha)) throw new DatosInvalidos("Fecha inválida");
  // El portal queda en 5; recepción llega hasta lo que entra en una comanda (doc 63).
  const maximo = canal === "ONLINE" ? MAXIMO_SERVICIOS_RESERVA : MAXIMO_SERVICIOS_RECEPCION;
  if (!pedido.items.length || pedido.items.length > maximo) throw new DatosInvalidos(`Elegí entre 1 y ${maximo} servicios`);
  if (pedido.items[0]?.conAnterior) throw new DatosInvalidos("El primer servicio no puede ir «a la vez» con uno anterior");
  // El portal no elige cabina: el motor asigna cualquiera libre (doc 31, etapa 4).
  if (canal === "ONLINE" && pedido.items.some(i => i.recursoIds?.length)) throw new DatosInvalidos("La cabina se elige en recepción");
  const pisar = [...new Set(opciones.pisar ?? [])];
  exigirIds(sedeId, opciones.ignorarReservaId, ...pisar, ...pedido.items.flatMap(i => [i.servicioId, i.profesionalId, ...(i.recursoIds ?? [])]));
  const sede = await db.sede.findFirst({ where: { id: sedeId, organizacionId, activo: true, franquiciado: { activo: true } }, select: { timezone: true } });
  if (!sede) throw new AccesoDenegado();
  // Servicios a la vez desde el portal (reunión con Sicurella, 2026-12-02): solo los pares configurados en el
  // catálogo. Recepción puede combinar cualquiera: conoce el local y decide en el momento.
  if (canal === "ONLINE" && pedido.items.some(i => i.conAnterior)) {
    const pares = await paresSimultaneos(db, organizacionId);
    if (pedido.items.some((it, i) => it.conAnterior && !pares.get(pedido.items[i - 1]!.servicioId)?.has(it.servicioId))) throw new DatosInvalidos("Esos servicios no se pueden reservar a la vez");
  }
  // Carrito (doc 44): desde el portal, varios servicios sin ningún «a la vez» explícito los arma el motor, en
  // fila y a la vez donde hay par simultáneo. El portal de un solo servicio (o con su par explícito) no cambia.
  const armados = canal === "ONLINE" && pedido.items.length > 1 && !pedido.items.some(i => i.conAnterior)
    ? await paresSimultaneos(db, organizacionId).then(pares => armadosCarrito(pedido.items.map(i => i.servicioId), (a, b) => !!pares.get(a)?.has(b)))
    : undefined;
  const tz = sede.timezone;

  const config = await configuracionEfectiva(db, organizacionId, sedeId);
  const faltan: string[] = [];
  if (config.pasoGrillaMinutos.valor === null) faltan.push("intervalo entre inicios de turno (D17)");
  if (canal === "ONLINE" && config.horizonteReservaDias.valor === null) faltan.push("horizonte de reserva (D18)");
  if (canal === "ONLINE" && config.anticipacionMinimaMinutos.valor === null) faltan.push("anticipación mínima (D18)");
  if (faltan.length) throw new ConfiguracionIncompleta(faltan);

  // Ventana de inicios admitidos: online respeta anticipación y horizonte; recepción, solo el presente.
  const hoy = aLocal(ahora, tz).fecha;
  const desdeMs = ahora.getTime() + (canal === "ONLINE" ? config.anticipacionMinimaMinutos.valor! * 60_000 : 0);
  const fueraDeHorizonte = canal === "ONLINE" && pedido.fecha > sumarDias(hoy, config.horizonteReservaDias.valor!);

  const ids = [...new Set(pedido.items.map(i => i.servicioId))];
  const servicios = await db.servicio.findMany({
    where: { id: { in: ids }, organizacionId },
    include: { sedes: { where: { sedeId } }, skills: { select: { skillId: true } }, recursos: { select: { tipoRecursoId: true, cantidad: true } } },
  });
  const efectivos = new Map(servicios.map(s => {
    const ss = s.sedes[0];
    const e = servicioEfectivo(
      { duracionMinutos: s.duracionMinutos, bufferAntesMinutos: s.bufferAntesMinutos, bufferDespuesMinutos: s.bufferDespuesMinutos, sena: senaDe(s.senaTipo, s.senaValor), activo: s.activo },
      ss ? { habilitado: ss.habilitado, precio: ss.precio?.toFixed(2) ?? null, duracionMinutos: ss.duracionMinutos, sena: senaDe(ss.senaTipo, ss.senaValor), reservableOnline: ss.reservableOnline } : null,
    );
    return [s.id, { ...e, servicio: s }];
  }));
  for (const i of pedido.items) {
    const e = efectivos.get(i.servicioId);
    if (!e?.habilitado) throw new DatosInvalidos("Hay un servicio que no está disponible en esta sede");
    if (canal === "ONLINE" && !e.reservableOnline) throw new DatosInvalidos("Hay un servicio que no se reserva online en esta sede");
  }
  await validarRecursosPedidos(db, organizacionId, sedeId, pedido, efectivos);

  // Candidatos: activos, vinculados a la sede, habilitados para el servicio y con TODAS sus skills.
  const profesionales = await db.profesional.findMany({
    where: { organizacionId, activo: true, atiendeTurnos: true, ...(bloqueados ? { id: { in: [...bloqueados.profesionales] } } : {}), sedes: { some: { sedeId, activo: true } }, servicios: { some: { servicioId: { in: ids } } } },
    include: { skills: { select: { skillId: true } }, servicios: { select: { servicioId: true } } },
  });
  const aptos = (servicioId: string) => {
    const req = efectivos.get(servicioId)!.servicio.skills.map(s => s.skillId);
    return profesionales.filter(p => p.servicios.some(s => s.servicioId === servicioId) && req.every(r => p.skills.some(s => s.skillId === r))).map(p => p.id);
  };

  const inicioDia = aUtc(pedido.fecha, 0, tz).getTime(), finDia = aUtc(pedido.fecha, 1440, tz).getTime();
  const ventana = { gte: new Date(inicioDia - MARGEN), lt: new Date(finDia + MARGEN) };
  const profIds = profesionales.map(p => p.id);
  // Secuencial a propósito: dentro de una transacción todas las consultas comparten conexión.
  const horarios = await db.horarioProfesional.findMany({ where: { profesionalId: { in: profIds }, sedeId } });
  // Sin la propia reserva, para ofrecer moverla dentro de su mismo horario (doc 31). Sin opción, todas.
  const reservaQueOcupa = (): Prisma.ReservaWhereInput => opciones.ignorarReservaId ? { AND: [reservaActiva(ahora), { id: { not: opciones.ignorarReservaId } }] } : reservaActiva(ahora);
  // Con `pisar`, los turnos sin empezar de esas profesionales no las ocupan (los recursos de esos turnos sí, abajo).
  const sinPisados: Prisma.ReservaItemWhereInput = pisar.length ? { NOT: { profesionalId: { in: pisar }, reserva: TURNO_PISABLE } } : {};
  const ocupaciones = await db.reservaItem.findMany({ where: { profesionalId: { in: profIds }, ocupaDesde: { lt: ventana.lt }, ocupaHasta: { gt: ventana.gte }, reserva: reservaQueOcupa(), ...sinPisados }, select: { profesionalId: true, ocupaDesde: true, ocupaHasta: true, reserva: { select: { sedeId: true } } } });
  // Dónde termina cada turno, antes de estirar las atenciones en curso: ahí puede arrancar el siguiente (doc 63).
  // Solo los de esta sede: de otra hay que trasladarse.
  const finesTurno = ocupaciones.filter(o => o.reserva.sedeId === sedeId).map(o => ({ profesionalId: o.profesionalId, fin: o.ocupaHasta.getTime() }));
  // Una atención en curso ocupa aunque se haya pasado del estimado (doc 29): con `pisar` se la estira hasta
  // después de ahora, para que «sentar igual» nunca la pise. Sin `pisar` el motor sigue como siempre.
  if (pisar.length) {
    const enCurso = await db.reservaItem.findMany({ where: { profesionalId: { in: pisar.filter(id => profIds.includes(id)) }, terminadoEn: null, reserva: { estado: "CONFIRMADA", iniciadaEn: { not: null } } }, select: { profesionalId: true, ocupaDesde: true, ocupaHasta: true, reserva: { select: { sedeId: true } } } });
    const minimo = new Date(ahora.getTime() + 60_000);
    ocupaciones.push(...enCurso.map(o => ({ ...o, ocupaHasta: o.ocupaHasta > minimo ? o.ocupaHasta : minimo })));
  }
  const bloqueos = await db.bloqueoAgenda.findMany({ where: { profesionalId: { in: profIds }, inicio: { lt: ventana.lt }, fin: { gt: ventana.gte } } });
  const horarioSede = await db.horarioSede.findMany({ where: { sedeId } });
  const excepciones = await db.excepcionHorario.findMany({ where: { organizacionId, fecha: new Date(`${pedido.fecha}T00:00:00Z`), OR: [{ sedeId }, { sedeId: null }] } });
  const apertura = aIntervalos(aperturaDelDia(horarioSede.map(semanal), excepciones.filter(e => e.sedeId), excepciones.filter(e => !e.sedeId), pedido.fecha), pedido.fecha, tz);

  const datos = new Map<string, DatosProfesional>(profIds.map(id => {
    const ocupado: Intervalo[] = [
      ...ocupaciones.filter(o => o.profesionalId === id).map(o => ({ desde: o.ocupaDesde.getTime(), hasta: o.ocupaHasta.getTime() })),
      ...bloqueos.filter(b => b.profesionalId === id).map(b => ({ desde: b.inicio.getTime(), hasta: b.fin.getTime() })),
    ];
    // Carga del día para «cualquiera»: minutos ya ocupados por turnos en esa fecha local, en cualquier sede.
    const carga = ocupaciones.filter(o => o.profesionalId === id).reduce((m, o) => m + Math.max(0, Math.min(o.ocupaHasta.getTime(), finDia) - Math.max(o.ocupaDesde.getTime(), inicioDia)), 0) / 60_000;
    return [id, { jornada: aIntervalos(jornadaDelDia(horarios.filter(h => h.profesionalId === id).map(semanal), pedido.fecha), pedido.fecha, tz), ocupado, cargaMinutos: carga, finesTurno: finesTurno.filter(f => f.profesionalId === id).map(f => f.fin) }];
  }));

  const tipos = [...new Set(servicios.flatMap(s => s.recursos.map(r => r.tipoRecursoId)))];
  const recursos = tipos.length ? await db.recurso.findMany({
    where: { sedeId, activo: true, tipoRecursoId: { in: tipos }, ...(bloqueados ? { id: { in: [...bloqueados.recursos] } } : {}) },
    include: {
      ocupaciones: { where: { ocupaDesde: { lt: ventana.lt }, ocupaHasta: { gt: ventana.gte }, item: { reserva: reservaQueOcupa() } }, select: { ocupaDesde: true, ocupaHasta: true } },
      bloqueos: { where: { inicio: { lt: ventana.lt }, fin: { gt: ventana.gte } }, select: { inicio: true, fin: true } },
    },
  }) : [];

  const consulta: Consulta = {
    fecha: pedido.fecha, tz, pasoMinutos: config.pasoGrillaMinutos.valor!, apertura,
    items: pedido.items.map(i => {
      const e = efectivos.get(i.servicioId)!;
      const candidatos = aptos(i.servicioId);
      return {
        servicioId: i.servicioId, duracionMinutos: e.duracionMinutos, bufferAntesMinutos: e.bufferAntesMinutos, bufferDespuesMinutos: e.bufferDespuesMinutos,
        requisitos: e.servicio.recursos, candidatos: i.profesionalId ? candidatos.filter(c => c === i.profesionalId) : candidatos, conAnterior: !!i.conAnterior,
        ...(i.recursoIds?.length ? { recursoIds: [...i.recursoIds] } : {}),
      };
    }),
    profesionales: datos,
    recursos: recursos.map(r => ({ id: r.id, tipoRecursoId: r.tipoRecursoId, ocupado: [...r.ocupaciones.map(o => ({ desde: o.ocupaDesde.getTime(), hasta: o.ocupaHasta.getTime() })), ...r.bloqueos.map(b => ({ desde: b.inicio.getTime(), hasta: b.fin.getTime() }))] })),
    desdeMs, hastaMs: fueraDeHorizonte ? -1 : null,
    ...(armados ? { armados } : {}),
  };
  return { consulta, efectivos, tipos, nombres: new Map(profesionales.map(p => [p.id, [p.nombre, p.apellido].filter(Boolean).join(" ")])) };
}

/**
 * Las unidades pedidas por recepción tienen que ser recursos activos de la sede, de un tipo que el servicio
 * requiere, sin repetir y sin pasarse de la cantidad del requisito (doc 31, etapa 4; doc 14: recursos).
 * Se valida acá con mensajes claros; el motor igual descarta cualquier pedido que no corresponda.
 */
async function validarRecursosPedidos(db: Db, organizacionId: string, sedeId: string, pedido: Pedido, efectivos: Map<string, { servicio: { nombre: string; recursos: { tipoRecursoId: string; cantidad: number }[] } }>) {
  const todos = pedido.items.flatMap(i => i.recursoIds ?? []);
  if (!todos.length) return;
  const filas = await db.recurso.findMany({ where: { id: { in: [...new Set(todos)] }, organizacionId, sedeId, activo: true }, select: { id: true, nombre: true, tipoRecursoId: true } });
  const porId = new Map(filas.map(f => [f.id, f]));
  for (const i of pedido.items) {
    const pedidos = i.recursoIds ?? [];
    if (new Set(pedidos).size !== pedidos.length) throw new DatosInvalidos("Elegiste dos veces la misma cabina");
    const { servicio } = efectivos.get(i.servicioId)!;
    for (const id of pedidos) {
      const r = porId.get(id);
      if (!r) throw new DatosInvalidos("La cabina elegida no está disponible en esta sede");
      if (!servicio.recursos.some(q => q.tipoRecursoId === r.tipoRecursoId)) throw new DatosInvalidos(`${r.nombre} no es de las que usa ${servicio.nombre}`);
    }
    for (const q of servicio.recursos) {
      if (pedidos.filter(id => porId.get(id)!.tipoRecursoId === q.tipoRecursoId).length > q.cantidad) throw new DatosInvalidos(`${servicio.nombre} usa ${q.cantidad === 1 ? "una sola unidad" : `${q.cantidad} unidades`} de ese tipo`);
    }
  }
}

function presentar(turno: Turno, nombres: Map<string, string>) {
  return {
    inicio: new Date(turno.inicio).toISOString(), fin: new Date(turno.fin).toISOString(),
    items: turno.items.map(i => ({ servicioId: i.servicioId, profesionalId: i.profesionalId, profesional: nombres.get(i.profesionalId)!, inicio: new Date(i.inicio).toISOString(), fin: new Date(i.fin).toISOString(), recursoIds: i.recursoIds })),
  };
}

/** Turnos de una fecha para recepción (con actor) o para el portal (actor null, solo canal ONLINE). */
export async function consultarDisponibilidad(db: Database, actorId: string | null, organizacionId: string, pedido: Pedido, ahora = new Date()) {
  if (actorId) {
    const { ids } = await sedesConPermiso(db, actorId, organizacionId, "sede:leer");
    exigirIds(pedido.sedeId);
    if (!ids.has(pedido.sedeId)) throw new AccesoDenegado();
  } else if (pedido.canal !== "ONLINE") throw new AccesoDenegado();
  const { consulta, nombres } = await cargarConsulta(db, organizacionId, pedido, ahora);
  return buscarTurnos(consulta).map(t => presentar(t, nombres));
}

/**
 * Ocupación del día por profesional activo de la sede: minutos disponibles (jornada dentro de la
 * apertura, menos ausencias) y minutos tomados por turnos que ocupan agenda.
 */
export async function ocupacionSede(db: Database, actorId: string, organizacionId: string, sedeId: string, dia: string, ahora = new Date()) {
  exigirIds(sedeId);
  if (!validarFecha(dia)) throw new DatosInvalidos("Fecha inválida");
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(sedeId)) throw new AccesoDenegado();
  const { timezone: tz } = await db.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  const inicioDia = aUtc(dia, 0, tz).getTime(), finDia = aUtc(dia, 1440, tz).getTime();
  const ventana = { gte: new Date(inicioDia - MARGEN), lt: new Date(finDia + MARGEN) };
  const profesionales = await db.profesional.findMany({ where: { organizacionId, activo: true, atiendeTurnos: true, sedes: { some: { sedeId, activo: true } } }, select: { id: true, nombre: true, apellido: true }, orderBy: { nombre: "asc" } });
  const profIds = profesionales.map(p => p.id);
  const [horarios, turnos, bloqueos, horarioSede, excepciones] = await Promise.all([
    db.horarioProfesional.findMany({ where: { profesionalId: { in: profIds }, sedeId } }),
    db.reservaItem.findMany({ where: { profesionalId: { in: profIds }, ocupaDesde: { lt: ventana.lt }, ocupaHasta: { gt: ventana.gte }, reserva: reservaActiva(ahora) }, select: { profesionalId: true, ocupaDesde: true, ocupaHasta: true } }),
    db.bloqueoAgenda.findMany({ where: { profesionalId: { in: profIds }, inicio: { lt: ventana.lt }, fin: { gt: ventana.gte } } }),
    db.horarioSede.findMany({ where: { sedeId } }),
    db.excepcionHorario.findMany({ where: { organizacionId, fecha: new Date(`${dia}T00:00:00Z`), OR: [{ sedeId }, { sedeId: null }] } }),
  ]);
  const apertura = aIntervalos(aperturaDelDia(horarioSede.map(semanal), excepciones.filter(e => e.sedeId), excepciones.filter(e => !e.sedeId), dia), dia, tz);
  return profesionales.map(p => ({
    profesional: p,
    ...ocupacionDelDia({
      apertura,
      jornada: aIntervalos(jornadaDelDia(horarios.filter(h => h.profesionalId === p.id).map(semanal), dia), dia, tz),
      bloqueos: bloqueos.filter(b => b.profesionalId === p.id).map(b => ({ desde: b.inicio.getTime(), hasta: b.fin.getTime() })),
      turnos: turnos.filter(t => t.profesionalId === p.id).map(t => ({ desde: t.ocupaDesde.getTime(), hasta: t.ocupaHasta.getTime() })),
    }),
  })).filter(o => o.disponibleMinutos > 0);
}

/**
 * «Atender ahora» (doc 29): por profesional activa de la sede, su estado en este minuto y qué servicios
 * puede empezar ya. Cada servicio se prueba con el motor, como lo hará `atenderAhora` al tomar el turno.
 * Una atención en curso la ocupa aunque se haya pasado del fin estimado, como en el tablero. Lo ofrecido
 * es orientativo: el turno se revalida con locks al tomarlo.
 *
 * Doc 31, etapa 3a, para el tablero del salón: `entranPisando` son los servicios que no entran ahora pero sí
 * con «sentar igual» (sin contar sus turnos reservados que todavía no empezaron, como `pisar`), y `libreHasta`
 * hasta cuándo está libre así (fin de su jornada o una ausencia; nulo si no está libre ni pisando). `finJornada`
 * es el fin del tramo de su horario en el que está ahora.
 */
export async function disponiblesAhora(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()) {
  exigirIds(sedeId);
  const { ids } = await sedesConPermiso(db, actorId, organizacionId, "reserva:gestionar");
  if (!ids.has(sedeId)) throw new AccesoDenegado();
  const { timezone: tz } = await db.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  const inicio = Math.floor(ahora.getTime() / 60_000) * 60_000;
  const dia = aLocal(new Date(inicio), tz).fecha;
  const ventana = { gte: new Date(inicio - MARGEN), lt: new Date(aUtc(dia, 1440, tz).getTime() + MARGEN) };

  const servicios = (await db.servicio.findMany({
    where: { organizacionId, activo: true, sedes: { some: { sedeId, habilitado: true } } },
    include: { sedes: { where: { sedeId } }, skills: { select: { skillId: true } } },
  })).map(s => ({
    id: s.id, skills: s.skills.map(k => k.skillId), duracionMinutos: s.sedes[0]!.duracionMinutos ?? s.duracionMinutos,
    bufferAntesMinutos: s.bufferAntesMinutos, bufferDespuesMinutos: s.bufferDespuesMinutos,
  }));
  const profesionales = await db.profesional.findMany({
    where: { organizacionId, activo: true, atiendeTurnos: true, sedes: { some: { sedeId, activo: true } } },
    select: { id: true, nombre: true, apellido: true, servicios: { select: { servicioId: true } }, skills: { select: { skillId: true } } },
    orderBy: [{ nombre: "asc" }, { apellido: "asc" }],
  });
  const profIds = profesionales.map(p => p.id);
  // Secuencial a propósito, como en la disponibilidad: comparten conexión.
  const horarios = await db.horarioProfesional.findMany({ where: { profesionalId: { in: profIds }, sedeId } });
  const ocupaciones = await db.reservaItem.findMany({ where: { profesionalId: { in: profIds }, ocupaDesde: { lt: ventana.lt }, ocupaHasta: { gt: ventana.gte }, reserva: reservaActiva(ahora) }, select: { profesionalId: true, ocupaDesde: true, ocupaHasta: true, reserva: { select: { estado: true, iniciadaEn: true } } } });
  const bloqueos = await db.bloqueoAgenda.findMany({ where: { profesionalId: { in: profIds }, inicio: { lt: ventana.lt }, fin: { gt: ventana.gte } } });
  const enCurso = await db.reservaItem.findMany({ where: { organizacionId, profesionalId: { in: profIds }, terminadoEn: null, reserva: { estado: "CONFIRMADA", iniciadaEn: { not: null } } }, select: { profesionalId: true, fin: true } });
  const presentes = new Set((await db.presenciaProfesional.findMany({ where: { organizacionId, sedeId, profesionalId: { in: profIds }, salida: null }, select: { profesionalId: true } })).map(p => p.profesionalId));
  const horarioSede = await db.horarioSede.findMany({ where: { sedeId } });
  const excepciones = await db.excepcionHorario.findMany({ where: { organizacionId, fecha: new Date(`${dia}T00:00:00Z`), OR: [{ sedeId }, { sedeId: null }] } });
  const apertura = aIntervalos(aperturaDelDia(horarioSede.map(semanal), excepciones.filter(e => e.sedeId), excepciones.filter(e => !e.sedeId), dia), dia, tz);

  return { timezone: tz, profesionales: profesionales.map(p => {
    const datos: DatosProfesional = {
      jornada: aIntervalos(jornadaDelDia(horarios.filter(h => h.profesionalId === p.id).map(semanal), dia), dia, tz),
      ocupado: [
        ...ocupaciones.filter(o => o.profesionalId === p.id).map(o => ({ desde: o.ocupaDesde.getTime(), hasta: o.ocupaHasta.getTime() })),
        ...bloqueos.filter(b => b.profesionalId === p.id).map(b => ({ desde: b.inicio.getTime(), hasta: b.fin.getTime() })),
      ],
      cargaMinutos: 0,
    };
    // Mismo criterio que el motor: habilitada para el servicio y con todas sus habilidades.
    const aptos = servicios.filter(s => p.servicios.some(x => x.servicioId === s.id) && s.skills.every(k => p.skills.some(x => x.skillId === k)));
    const atendiendo = enCurso.filter(i => i.profesionalId === p.id);
    const estado: EstadoAhora = atendiendo.length ? { estado: "ocupada", hasta: Math.max(inicio, ...atendiendo.map(i => i.fin.getTime())) } : estadoAhora(apertura, datos, inicio);
    // «Sentar igual»: sin sus turnos que todavía no empezaron (mismo criterio que `TURNO_PISABLE`).
    const pisable = (o: (typeof ocupaciones)[number]) => !o.reserva.iniciadaEn && ["CONFIRMADA", "PENDIENTE_PAGO", "PAGO_EN_REVISION"].includes(o.reserva.estado);
    const sinTurnos: DatosProfesional = { ...datos, ocupado: [
      ...ocupaciones.filter(o => o.profesionalId === p.id && !pisable(o)).map(o => ({ desde: o.ocupaDesde.getTime(), hasta: o.ocupaHasta.getTime() })),
      ...bloqueos.filter(b => b.profesionalId === p.id).map(b => ({ desde: b.inicio.getTime(), hasta: b.fin.getTime() })),
    ] };
    const estadoPisando: EstadoAhora = atendiendo.length ? estado : estadoAhora(apertura, sinTurnos, inicio);
    // Sin recursos: los revalida el motor al tomar el turno.
    const entra = (d: DatosProfesional) => (s: (typeof servicios)[number]) => !!asignarEn({
      fecha: dia, tz, pasoMinutos: 1, apertura, recursos: [], desdeMs: inicio, hastaMs: null, profesionales: new Map([[p.id, d]]),
      items: [{ servicioId: s.id, duracionMinutos: s.duracionMinutos, bufferAntesMinutos: s.bufferAntesMinutos, bufferDespuesMinutos: s.bufferDespuesMinutos, requisitos: [], candidatos: [p.id] }],
    }, inicio);
    const tramo = datos.jornada.find(j => j.desde <= inicio && inicio < j.hasta);
    const entranAhora = estado.estado === "libre" ? aptos.filter(entra(datos)).map(s => s.id) : [];
    return {
      id: p.id, nombre: [p.nombre, p.apellido].filter(Boolean).join(" "), presente: presentes.has(p.id),
      estado: estado.estado, hasta: "hasta" in estado ? new Date(estado.hasta) : null,
      servicioIds: aptos.map(s => s.id), entranAhora,
      entranPisando: estadoPisando.estado === "libre" ? aptos.filter(s => !entranAhora.includes(s.id)).filter(entra(sinTurnos)).map(s => s.id) : [],
      libreHasta: estadoPisando.estado === "libre" ? new Date(estadoPisando.hasta) : null,
      finJornada: tramo ? new Date(tramo.hasta) : null,
    };
  }) };
}

export { asignarEn };

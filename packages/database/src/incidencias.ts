import { AccesoDenegado, tienePermiso } from "@nailnet/domain";
import {
  ACCIONES, FUENTES, POLITICA_INCIDENCIAS, accionesPermitidas, alcanzaIncidencia, clasificarComprobante, clasificarEmail, clasificarPago, clasificarTrabajo,
  estadoIncidencia, notaFinal, notaObligatoria, recibeNotas, referenciasTrabajo, validarNota,
  type EstadoIncidencia, type FuenteIncidencia, type TipoAccion, type TipoIncidencia,
} from "@nailnet/domain/incidencias";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds } from "./access.ts";
import { rearmarComprobante } from "./facturacion.ts";

type Tx = Prisma.TransactionClient;
type Cliente = Database | Tx;

/**
 * Bandeja de incidencias (M04, doc 28). Se arma leyendo las fuentes (Job, Pago, EnvioEmail, ComprobanteFiscal, NotaStaff) y las
 * acciones registradas (AccionIncidencia). No hay una tabla de incidencias que sincronizar: la fuente
 * es la verdad y la acción es la evidencia de quién hizo qué. Nada se borra.
 */

/** Por fuente, como mucho: suficiente para el piloto. La pantalla avisa si se cortó. */
const LIMITE = 200;
const ENTIDAD: Record<FuenteIncidencia, string> = { TRABAJO: "Job", PAGO: "Pago", EMAIL: "EnvioEmail", COMPROBANTE: "ComprobanteFiscal", NOTA: "NotaStaff" };
const TURNO_VIGENTE = ["PENDIENTE_PAGO", "PAGO_EN_REVISION", "CONFIRMADA", "ATENDIDA", "AUSENTE"] as const;

export type Incidencia = {
  fuente: FuenteIncidencia; id: string;
  /** null: la fuente ya no está en un estado problemático (solo se llega así por la ficha). */
  tipo: TipoIncidencia | null; estado: EstadoIncidencia;
  organizacionId: string | null; sedeId: string | null; sede: string | null;
  /** Último cambio de la fuente: marca la ocurrencia actual. */
  desde: Date; creado: Date;
  estadoFuente: string;
  /** Error resumido o motivo. Nunca payloads ni secretos. La pantalla lo traduce (incidencias-textos). */
  detalle: string | null;
  /** La clienta del turno (o del pago), si tiene ficha: para la bandeja y para «Corregir email». */
  cliente: ClienteIncidencia | null;
  trabajo?: { tipo: string; clave: string; intentos: number; maxIntentos: number; proximoIntento: Date; reservaId: string | null };
  pago?: {
    monto: string; moneda: string; externoId: string; estadoExterno: string; detalleExterno: string | null;
    /** Seña de un turno (reserva) o pago de una gift card online (giftCard, doc 35): uno de los dos. */
    reservaId: string | null; estadoReserva: string | null; reprogramadaA: string | null;
    giftCard: { codigo: string; ventaId: string; anulada: boolean } | null;
  };
  email?: { tipo: string; clave: string; destinatario: string | null; asunto: string | null; reservaId: string | null; intentos: number };
  /** Comprobante fiscal (doc 36): de una venta o de la seña de un turno. */
  comprobante?: { clase: string; origen: string; ambiente: string; monto: string; descripcion: string; numeroCompleto: string | null; codigoExterno: string; intentos: number; ventaId: string | null; reservaId: string | null };
  /** Nota del staff a la administración (doc 63): qué escribió y quién. */
  nota?: { texto: string; profesional: { id: string; nombre: string } };
  /** Lo que el actor puede hacer ahora. */
  acciones: TipoAccion[];
};

// ─── Alcance ───────────────────────────────────────────────────────────────────

async function alcance(db: Cliente, actorId: string, organizacionId: string) {
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const gestiona = actor.filter(a => tienePermiso(a, "incidencia:gestionar"));
  if (!gestiona.length) throw new AccesoDenegado();
  const sedes = await db.sede.findMany({ where: { organizacionId }, select: { id: true, nombre: true, franquiciadoId: true, activo: true }, orderBy: [{ nombre: "asc" }, { id: "asc" }] });
  const mapa = new Map(sedes.map(s => [s.id, s]));
  const franquiciadoDe = (id: string) => mapa.get(id)?.franquiciadoId;
  const ve = (i: { fuente?: FuenteIncidencia; organizacionId: string | null; sedeId: string | null }) => alcanzaIncidencia(actor, i, franquiciadoDe);
  return {
    organizacionId, ve, mapa,
    organizacional: gestiona.some(a => a.alcance === "ORGANIZACION"),
    /** Las notas del staff son solo para quien administra (doc 63): a recepción no se le ofrecen ni se le consultan. */
    fuentes: FUENTES.filter(f => f !== "NOTA" || gestiona.some(recibeNotas)),
    sedes: sedes.filter(s => ve({ organizacionId, sedeId: s.id })),
  };
}
type Alcance = Awaited<ReturnType<typeof alcance>>;

// ─── Carga de fuentes ──────────────────────────────────────────────────────────

type Fila = Omit<Incidencia, "estado" | "acciones">;
export type ClienteIncidencia = { id: string; nombre: string; email: string | null };
const CLIENTE = { select: { id: true, nombre: true, apellido: true, email: true } } as const;
const clienteDe = (c: { id: string; nombre: string; apellido: string | null; email: string | null } | null | undefined): ClienteIncidencia | null =>
  c ? { id: c.id, nombre: [c.nombre, c.apellido].filter(Boolean).join(" "), email: c.email } : null;
type Carga = { fuente?: FuenteIncidencia; ids?: string[] };

/** Trabajos de la organización (y del sistema, sin organización, solo para el alcance de organización). */
const deLaOrganizacion = (ctx: Alcance) => ctx.organizacional ? { OR: [{ organizacionId: ctx.organizacionId }, { organizacionId: null }] } : { organizacionId: ctx.organizacionId };

/** Sede y clienta de cada reserva (de esta organización). */
async function datosDeReservas(db: Cliente, organizacionId: string, ids: (string | null)[]) {
  const unicos = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unicos.length) return new Map<string, { sedeId: string; cliente: ClienteIncidencia | null }>();
  const reservas = await db.reserva.findMany({ where: { organizacionId, id: { in: unicos } }, select: { id: true, sedeId: true, cliente: CLIENTE } });
  return new Map(reservas.map(r => [r.id, { sedeId: r.sedeId, cliente: clienteDe(r.cliente) }]));
}

async function cargarTrabajos(db: Cliente, ctx: Alcance, c: Carga, ahora: Date) {
  const limite = new Date(ahora.getTime() - POLITICA_INCIDENCIAS.toleranciaColaMs);
  const problema: Prisma.JobWhereInput = { OR: [
    { estado: "FALLIDO" },
    { estado: "PENDIENTE", proximoIntento: { lte: limite } },
    { estado: "EN_PROCESO", leaseHasta: { lte: limite } },
  ] };
  const jobs = await db.job.findMany({
    where: { AND: [deLaOrganizacion(ctx), c.ids ? { id: { in: c.ids } } : problema] },
    select: { id: true, organizacionId: true, tipo: true, clave: true, payload: true, estado: true, intentos: true, maxIntentos: true, proximoIntento: true, leaseHasta: true, ultimoError: true, createdAt: true, updatedAt: true },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: LIMITE,
  });
  const refs = new Map(jobs.map(j => [j.id, referenciasTrabajo(j.payload)]));
  const reservas = await datosDeReservas(db, ctx.organizacionId, jobs.filter(j => j.organizacionId === ctx.organizacionId).map(j => refs.get(j.id)!.reservaId));
  const filas = jobs.map((j): Fila => {
    const r = refs.get(j.id)!;
    // La sede sale del payload (pagos) o de la reserva (emails), siempre de esta organización. Un
    // trabajo del sistema (sin organización) nunca se atribuye a una sede.
    const sedeId = j.organizacionId !== ctx.organizacionId ? null
      : r.sedeId && ctx.mapa.has(r.sedeId) ? r.sedeId : (r.reservaId && reservas.get(r.reservaId)?.sedeId) || null;
    const reserva = j.organizacionId === ctx.organizacionId && r.reservaId ? reservas.get(r.reservaId) : undefined;
    return {
      fuente: "TRABAJO", id: j.id, tipo: clasificarTrabajo(j, ahora), organizacionId: j.organizacionId, sedeId, sede: sedeId ? ctx.mapa.get(sedeId)?.nombre ?? null : null,
      desde: j.updatedAt, creado: j.createdAt, estadoFuente: j.estado, detalle: j.ultimoError, cliente: reserva?.cliente ?? null,
      trabajo: { tipo: j.tipo, clave: j.clave, intentos: j.intentos, maxIntentos: j.maxIntentos, proximoIntento: j.proximoIntento, reservaId: j.organizacionId === ctx.organizacionId ? r.reservaId : null },
    };
  });
  return { filas, truncado: jobs.length === LIMITE };
}

async function cargarPagos(db: Cliente, ctx: Alcance, c: Carga, ahora: Date) {
  const problema: Prisma.PagoWhereInput = { OR: [
    { estado: "A_DEVOLVER" },
    { estado: "EN_PROCESO", updatedAt: { lte: new Date(ahora.getTime() - POLITICA_INCIDENCIAS.pagoAmbiguoMs) } },
    { estado: "APROBADO", reserva: { estado: { in: ["CANCELADA", "EXPIRADA"] } }, saldoAFavor: { is: null } },
    { estado: "REEMBOLSADO", motivo: null, reserva: { estado: { in: [...TURNO_VIGENTE] } } },
    // Seña que pasó a saldo a favor (doc 68), devuelta después de que la clienta lo usó.
    { estado: "REEMBOLSADO", saldoAFavor: { movimientos: { some: { tipo: "USO", reverso: { is: null } } } } },
    // Gift card online (doc 35) cuyo pago se devolvió y la tarjeta sigue vigente: se anula anulando su venta.
    { estado: "REEMBOLSADO", motivo: null, compraGiftCard: { giftCard: { anuladaEn: null } } },
  ] };
  const pagos = await db.pago.findMany({
    where: { AND: [{ organizacionId: ctx.organizacionId }, c.ids ? { id: { in: c.ids } } : problema] },
    select: {
      id: true, organizacionId: true, sedeId: true, reservaId: true, estado: true, motivo: true, monto: true, moneda: true, externoId: true, estadoExterno: true, detalleExterno: true, createdAt: true, updatedAt: true,
      reserva: { select: { estado: true, cliente: CLIENTE, reemplazadaPor: { select: { id: true } }, pagos: { where: { estado: "APROBADO" }, select: { id: true } } } },
      compraGiftCard: { select: { giftCard: { select: { codigo: true, ventaId: true, anuladaEn: true } } } },
      saldoAFavor: { select: { movimientos: { where: { tipo: "USO", reverso: { is: null } }, take: 1, select: { id: true } } } },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: LIMITE,
  });
  const filas = pagos.map((p): Fila => {
    const tarjeta = p.compraGiftCard?.giftCard ?? null;
    return {
      fuente: "PAGO", id: p.id,
      tipo: clasificarPago({ estado: p.estado, motivo: p.motivo, actualizado: p.updatedAt, reserva: p.reserva, otroAprobado: !!p.reserva?.pagos.some(o => o.id !== p.id), giftCardVigente: !!tarjeta && !tarjeta.anuladaEn, saldoAFavor: p.saldoAFavor && { usado: p.saldoAFavor.movimientos.length > 0 } }, ahora),
      organizacionId: p.organizacionId, sedeId: p.sedeId, sede: ctx.mapa.get(p.sedeId)?.nombre ?? null,
      desde: p.updatedAt, creado: p.createdAt, estadoFuente: p.estado, detalle: p.motivo, cliente: clienteDe(p.reserva?.cliente),
      pago: {
        monto: p.monto.toFixed(2), moneda: p.moneda, externoId: p.externoId, estadoExterno: p.estadoExterno, detalleExterno: p.detalleExterno,
        reservaId: p.reservaId, estadoReserva: p.reserva?.estado ?? null, reprogramadaA: p.reserva?.reemplazadaPor?.id ?? null,
        giftCard: tarjeta ? { codigo: tarjeta.codigo, ventaId: tarjeta.ventaId, anulada: !!tarjeta.anuladaEn } : null,
      },
    };
  });
  return { filas, truncado: pagos.length === LIMITE };
}

async function cargarEmails(db: Cliente, ctx: Alcance, c: Carga) {
  const envios = await db.envioEmail.findMany({
    where: { AND: [deLaOrganizacion(ctx), c.ids ? { id: { in: c.ids } } : { estado: { in: ["FALLIDO", "REBOTADO", "QUEJA"] } }] },
    select: { id: true, organizacionId: true, clave: true, tipo: true, reservaId: true, destinatario: true, asunto: true, estado: true, intentos: true, ultimoError: true, motivo: true, createdAt: true, updatedAt: true },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: LIMITE,
  });
  // Un envío FALLIDO cuyo trabajo también quedó FALLIDO es una sola incidencia: la del trabajo, que es
  // la que se puede reintentar (en su ficha se ve el envío). Si el trabajo ya se rearmó y está en la
  // cola, el envío tampoco cuenta: se está reintentando.
  const duplicados = c.ids ? new Set<string>() : new Set((await db.job.findMany({ where: { estado: { in: ["FALLIDO", "PENDIENTE", "EN_PROCESO"] }, clave: { in: envios.filter(e => e.estado === "FALLIDO").map(e => e.clave) } }, select: { clave: true } })).map(j => j.clave));
  const reservas = await datosDeReservas(db, ctx.organizacionId, envios.filter(e => e.organizacionId === ctx.organizacionId).map(e => e.reservaId));
  const filas = envios.filter(e => !duplicados.has(e.clave)).map((e): Fila => {
    const reserva = e.organizacionId === ctx.organizacionId && e.reservaId ? reservas.get(e.reservaId) : undefined;
    const sedeId = reserva?.sedeId ?? null;
    return {
      fuente: "EMAIL", id: e.id, tipo: clasificarEmail(e.estado), organizacionId: e.organizacionId, sedeId, sede: sedeId ? ctx.mapa.get(sedeId)?.nombre ?? null : null,
      desde: e.updatedAt, creado: e.createdAt, estadoFuente: e.estado, detalle: e.ultimoError ?? e.motivo, cliente: reserva?.cliente ?? null,
      email: { tipo: e.tipo, clave: e.clave, destinatario: e.destinatario, asunto: e.asunto, reservaId: sedeId ? e.reservaId : null, intentos: e.intentos },
    };
  });
  return { filas, truncado: envios.length === LIMITE };
}

async function cargarComprobantes(db: Cliente, ctx: Alcance, c: Carga, ahora: Date) {
  const problema: Prisma.ComprobanteFiscalWhereInput = { OR: [
    { estado: { in: ["ERROR", "RECHAZADO", "INCIERTO"] } },
    { estado: "EN_PROCESO", updatedAt: { lte: new Date(ahora.getTime() - POLITICA_INCIDENCIAS.comprobanteDemoradoMs) } },
  ] };
  const lista = await db.comprobanteFiscal.findMany({
    where: { AND: [{ organizacionId: ctx.organizacionId }, c.ids ? { id: { in: c.ids } } : problema] },
    select: {
      id: true, organizacionId: true, sedeId: true, clase: true, origen: true, ambiente: true, estado: true, monto: true, descripcion: true, numeroCompleto: true,
      codigoExterno: true, intentos: true, error: true, ventaId: true, createdAt: true, updatedAt: true, pago: { select: { reservaId: true, reserva: { select: { cliente: CLIENTE } } } },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: LIMITE,
  });
  const filas = lista.map((x): Fila => ({
    fuente: "COMPROBANTE", id: x.id, tipo: clasificarComprobante({ estado: x.estado, actualizado: x.updatedAt }, ahora),
    organizacionId: x.organizacionId, sedeId: x.sedeId, sede: ctx.mapa.get(x.sedeId)?.nombre ?? null,
    desde: x.updatedAt, creado: x.createdAt, estadoFuente: x.estado, detalle: x.error, cliente: clienteDe(x.pago?.reserva?.cliente),
    comprobante: {
      clase: x.clase, origen: x.origen, ambiente: x.ambiente, monto: x.monto.toFixed(2), descripcion: x.descripcion, numeroCompleto: x.numeroCompleto,
      codigoExterno: x.codigoExterno, intentos: x.intentos, ventaId: x.ventaId, reservaId: x.pago?.reservaId ?? null,
    },
  }));
  return { filas, truncado: lista.length === LIMITE };
}

/**
 * Notas del staff (doc 63). Una nota no se normaliza sola, así que la bandeja no se puede quedar con «las últimas
 * 200»: las que nadie resolvió vienen siempre, por viejas que sean, y el límite corre solo para las resueltas.
 */
async function cargarNotas(db: Cliente, ctx: Alcance, c: Carga) {
  const sedes = ctx.sedes.map(s => s.id);
  if (!sedes.length) return { filas: [], truncado: false };
  const select = { id: true, organizacionId: true, sedeId: true, texto: true, createdAt: true, profesional: { select: { id: true, nombre: true, apellido: true } } } satisfies Prisma.NotaStaffSelect;
  const buscar = (donde: Prisma.NotaStaffWhereInput, take?: number) => db.notaStaff.findMany({ where: { AND: [{ organizacionId: ctx.organizacionId, sedeId: { in: sedes } }, donde] }, select, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take });
  let notas, truncado = false;
  if (c.ids) notas = await buscar({ id: { in: c.ids } });
  else {
    const sinResolver = await db.$queryRaw<{ id: string }[]>`
      SELECT n.id::text AS id FROM "NotaStaff" n
      WHERE n."organizacionId" = ${ctx.organizacionId}::uuid AND n."sedeId" = ANY(${sedes}::uuid[])
        AND (SELECT a."accion" FROM "AccionIncidencia" a WHERE a."fuente" = 'NOTA' AND a."entidadId" = n.id AND a."accion" IN ('RESUELTA', 'REABIERTA')
             ORDER BY a."createdAt" DESC, a.id DESC LIMIT 1) IS DISTINCT FROM 'RESUELTA'`;
    const ids = sinResolver.map(n => n.id);
    const [pendientes, resueltas] = await Promise.all([buscar({ id: { in: ids } }), buscar({ id: { notIn: ids } }, LIMITE)]);
    notas = [...pendientes, ...resueltas];
    truncado = resueltas.length === LIMITE;
  }
  const filas = notas.map((n): Fila => ({
    fuente: "NOTA", id: n.id, tipo: "NOTA_STAFF", organizacionId: n.organizacionId, sedeId: n.sedeId, sede: ctx.mapa.get(n.sedeId)?.nombre ?? null,
    desde: n.createdAt, creado: n.createdAt, estadoFuente: "ENVIADA", detalle: null, cliente: null,
    nota: { texto: n.texto, profesional: { id: n.profesional.id, nombre: [n.profesional.nombre, n.profesional.apellido].filter(Boolean).join(" ") } },
  }));
  return { filas, truncado };
}

/** Carga, filtra por alcance y calcula estado y acciones posibles con el historial de cada una. */
async function cargar(db: Cliente, ctx: Alcance, c: Carga, ahora: Date) {
  const quiere = (f: FuenteIncidencia) => ctx.fuentes.includes(f) && (!c.fuente || c.fuente === f);
  const partes = await Promise.all([
    quiere("TRABAJO") ? cargarTrabajos(db, ctx, c, ahora) : null,
    quiere("PAGO") ? cargarPagos(db, ctx, c, ahora) : null,
    quiere("EMAIL") ? cargarEmails(db, ctx, c) : null,
    quiere("COMPROBANTE") ? cargarComprobantes(db, ctx, c, ahora) : null,
    quiere("NOTA") ? cargarNotas(db, ctx, c) : null,
  ]);
  const filas = partes.flatMap(p => p?.filas ?? []).filter(f => (c.ids || f.tipo !== null) && ctx.ve(f));
  const acciones = filas.length ? await db.accionIncidencia.findMany({
    where: { OR: FUENTES.map(fuente => ({ fuente, entidadId: { in: filas.filter(f => f.fuente === fuente).map(f => f.id) } })) },
    select: { id: true, fuente: true, entidadId: true, accion: true, incidencia: true, nota: true, estadoFuente: true, marcaFuente: true, actorId: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  }) : [];
  const porFila = new Map<string, typeof acciones>();
  for (const a of acciones) porFila.set(`${a.fuente}:${a.entidadId}`, [...porFila.get(`${a.fuente}:${a.entidadId}`) ?? [], a]);
  const incidencias = filas.map((f): Incidencia & { historial: typeof acciones } => {
    const historial = porFila.get(`${f.fuente}:${f.id}`) ?? [];
    const estado = estadoIncidencia(f.desde, historial.map(a => ({ accion: a.accion, marcaFuente: a.marcaFuente, fecha: a.createdAt })));
    return { ...f, estado, acciones: accionesPermitidas({ tipo: f.tipo, estado, tipoTrabajo: f.trabajo?.tipo, estadoTrabajo: f.fuente === "TRABAJO" ? f.estadoFuente : null }), historial };
  });
  return { incidencias, truncado: partes.some(p => p?.truncado) };
}

// ─── Lectura ───────────────────────────────────────────────────────────────────

const ORDEN: Record<EstadoIncidencia, number> = { ABIERTA: 0, EN_SEGUIMIENTO: 1, RESUELTA: 2 };
export type FiltroEstado = "pendientes" | "abiertas" | "resueltas" | "todas";
export type FiltrosIncidencias = { fuente?: FuenteIncidencia; sedeId?: string | "sin-sede"; estado?: FiltroEstado };

/**
 * Bandeja del actor. `sedeId` filtra dentro del alcance y rechaza (no amplía) una sede ajena;
 * "sin-sede" (trabajos de la organización o del sistema) es solo para el alcance de organización.
 */
export async function listarIncidencias(db: Database, actorId: string, organizacionId: string, filtros: FiltrosIncidencias = {}, ahora = new Date()) {
  if (filtros.fuente !== undefined && !FUENTES.includes(filtros.fuente)) throw new DatosInvalidos("Tipo de incidencia inválido");
  if (filtros.sedeId !== undefined && filtros.sedeId !== "sin-sede") exigirIds(filtros.sedeId);
  const ctx = await alcance(db, actorId, organizacionId);
  if (filtros.sedeId === "sin-sede" && !ctx.organizacional) throw new AccesoDenegado();
  if (filtros.sedeId !== undefined && filtros.sedeId !== "sin-sede" && !ctx.sedes.some(s => s.id === filtros.sedeId)) throw new AccesoDenegado();
  const { incidencias, truncado } = await cargar(db, ctx, { fuente: filtros.fuente }, ahora);
  const estado = filtros.estado ?? "pendientes";
  const lista = incidencias
    .filter(i => filtros.sedeId === undefined || (filtros.sedeId === "sin-sede" ? i.sedeId === null : i.sedeId === filtros.sedeId))
    .filter(i => estado === "todas" || (estado === "pendientes" ? i.estado !== "RESUELTA" : estado === "abiertas" ? i.estado === "ABIERTA" : i.estado === "RESUELTA"))
    .sort((a, b) => ORDEN[a.estado] - ORDEN[b.estado] || b.desde.getTime() - a.desde.getTime() || a.id.localeCompare(b.id))
    .map(({ historial, ...i }) => ({ ...i, ultimaAccion: historial.at(-1) ? { accion: historial.at(-1)!.accion, fecha: historial.at(-1)!.createdAt } : null }));
  return { incidencias: lista, sedes: ctx.sedes.map(s => ({ id: s.id, nombre: s.nombre, activo: s.activo })), fuentes: ctx.fuentes, organizacional: ctx.organizacional, truncado };
}

/** Incidencias sin revisar (ABIERTA) para el aviso del panel. null si el actor no tiene acceso a la bandeja. */
export async function contarIncidenciasAbiertas(db: Database, actorId: string, organizacionId: string, ahora = new Date()): Promise<number | null> {
  let ctx: Alcance;
  try { ctx = await alcance(db, actorId, organizacionId); }
  catch (e) { if (e instanceof AccesoDenegado) return null; throw e; }
  const { incidencias } = await cargar(db, ctx, {}, ahora);
  return incidencias.filter(i => i.estado === "ABIERTA").length;
}

/** Ficha: la fuente (aunque ya no tenga incidencia vigente), el historial completo y lo relacionado. */
export async function detalleIncidencia(db: Database, actorId: string, organizacionId: string, fuente: string, id: string, ahora = new Date()) {
  if (!FUENTES.includes(fuente as FuenteIncidencia)) throw new AccesoDenegado();
  exigirIds(id);
  const ctx = await alcance(db, actorId, organizacionId);
  const { incidencias } = await cargar(db, ctx, { fuente: fuente as FuenteIncidencia, ids: [id] }, ahora);
  const inc = incidencias[0];
  if (!inc) throw new AccesoDenegado();
  const actores = await db.usuario.findMany({ where: { id: { in: [...new Set(inc.historial.map(a => a.actorId))] } }, select: { id: true, nombre: true } });
  const nombre = new Map(actores.map(u => [u.id, u.nombre]));
  // Trabajo de email ↔ su evidencia: comparten la clave (doc 24).
  const clave = inc.trabajo?.clave ?? inc.email?.clave;
  const envio = inc.trabajo && clave?.startsWith("email.") ? await db.envioEmail.findUnique({ where: { clave }, select: { id: true, estado: true, destinatario: true, motivo: true, proveedorId: true } }) : null;
  const trabajo = inc.email && clave ? await db.job.findUnique({ where: { clave }, select: { id: true, estado: true } }) : null;
  const { historial, ...resto } = inc;
  return {
    incidencia: resto,
    historial: historial.map(a => ({
      id: a.id, accion: a.accion, incidencia: a.incidencia, nota: a.nota, estadoFuente: a.estadoFuente, fecha: a.createdAt,
      actor: nombre.get(a.actorId) ?? "Usuario",
      // Acción sobre una ocurrencia anterior (p. ej. antes de que el trabajo reintentado volviera a fallar).
      anterior: a.marcaFuente.getTime() < inc.desde.getTime(),
    })),
    envio: envio && { id: envio.id, estado: envio.estado, destinatario: envio.destinatario, motivo: envio.motivo, conIdProveedor: !!envio.proveedorId },
    trabajo,
  };
}

// ─── Acciones ──────────────────────────────────────────────────────────────────

const MENSAJE: Record<TipoAccion, string> = {
  REVISADA: "La incidencia ya fue revisada o resuelta",
  RESUELTA: "La incidencia ya está resuelta",
  REABIERTA: "Solo se reabre una incidencia resuelta",
  REINTENTADA: "Solo se reintenta un trabajo fallido de un tipo que admite reintento",
  DEVOLUCION_GESTIONADA: "Solo aplica a pagos a devolver o sin imputar que no estén resueltos",
};

/**
 * Registra una acción. La nota es obligatoria solo en pagos y devoluciones (`notaObligatoria`); en el
 * resto, vacía guarda una nota automática. Bloquea la fila de la fuente para serializar con otra
 * acción simultánea (y con el worker, que la saltea mientras tanto). Reintentar rearma el mismo
 * trabajo: mismo id y clave, intentos en cero; el manejador es idempotente (doc 21). Nunca borra.
 */
export async function registrarAccionIncidencia(db: Database, actorId: string, organizacionId: string, datos: { fuente: string; id: string; accion: string; nota: string }, ahora = new Date()) {
  if (!FUENTES.includes(datos.fuente as FuenteIncidencia)) throw new AccesoDenegado();
  exigirIds(datos.id);
  if (!ACCIONES.includes(datos.accion as TipoAccion)) throw new DatosInvalidos("Acción inválida");
  const fuente = datos.fuente as FuenteIncidencia, accion = datos.accion as TipoAccion;
  const error = validarNota(datos.nota, notaObligatoria(fuente, accion));
  if (error) throw new DatosInvalidos(error);
  const nota = notaFinal(fuente, accion, datos.nota);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM ${Prisma.raw(`"${ENTIDAD[fuente]}"`)} WHERE id = ${datos.id}::uuid FOR UPDATE`;
    const ctx = await alcance(tx, actorId, organizacionId);
    const { incidencias } = await cargar(tx, ctx, { fuente, ids: [datos.id] }, ahora);
    const inc = incidencias[0];
    if (!inc) throw new AccesoDenegado();
    if (!inc.acciones.includes(accion)) throw new DatosInvalidos(inc.tipo === null ? "No hay una incidencia vigente: la fuente ya se normalizó" : MENSAJE[accion]);
    if (accion === "REINTENTADA" && fuente === "COMPROBANTE") {
      // Mismo comprobante y mismo código externo: Facturante no duplica si ya existiera.
      const c = await tx.comprobanteFiscal.findUniqueOrThrow({ where: { id: inc.id }, select: { id: true, organizacionId: true, clase: true, estado: true, intentos: true, ventaId: true, pagoId: true } });
      await rearmarComprobante(tx, c);
    } else if (accion === "REINTENTADA") {
      const { count } = await tx.job.updateMany({ where: { id: inc.id, estado: "FALLIDO" }, data: { estado: "PENDIENTE", intentos: 0, proximoIntento: ahora, leaseHasta: null, leaseDe: null } });
      if (count !== 1) throw new DatosInvalidos(MENSAJE.REINTENTADA);
    }
    const registro = await tx.accionIncidencia.create({ data: {
      organizacionId, fuente, entidadId: inc.id, incidencia: inc.tipo!, sedeId: inc.sedeId, accion, nota,
      estadoFuente: inc.estadoFuente, marcaFuente: inc.desde, actorId, createdAt: ahora,
    }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, `incidencia.${accion.toLowerCase()}`, ENTIDAD[fuente], inc.id, { incidencia: inc.tipo, sedeId: inc.sedeId, nota });
    return registro;
  });
}

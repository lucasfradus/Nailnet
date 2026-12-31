import type { Database } from "./client.ts";
import { ErrorPermanente, encolarJob, type JobTomado } from "./jobs.ts";

/**
 * Conversiones de Meta desde el servidor (doc 46, etapa 2). El worker busca cada 10 minutos lo que pasó con las
 * reservas del portal cuya clienta aceptó el aviso, y encola un trabajo por evento. Se busca en vez de encolar al
 * cobrar o atender para que la publicidad no pueda frenar nunca una operación del local.
 *
 * - `Schedule`: la reserva. Mismo `eventoId` que el pixel del portal: Meta descarta el repetido.
 * - `TurnoAtendido` (evento propio): la clienta vino.
 * - `Purchase`: se cobró la venta del turno. El valor no incluye la seña, que el pixel ya midió aparte.
 *
 * El trabajo guarda solo ids: el email y el teléfono se leen al enviar y se convierten en hash en la integración.
 */
export const CLAVE_AVISO_META = "publicidad-meta";
export const TIPO_JOB_META = "meta.evento";
export const TIPO_JOB_BUSQUEDA_META = "meta.busqueda";

const DIA = 86_400_000;
export const POLITICA_META = {
  /** Meta rechaza eventos de más de 7 días: se deja uno de margen para los reintentos. */
  ventanaMs: 6 * DIA,
  /** Tiempo para corregir o anular antes de avisar: a Meta no se le puede desdecir una venta. */
  esperaLocalMs: 3_600_000,
  /** Cuánto se guarda el origen: el máximo que dura el clic de un anuncio en Meta. */
  vidaOrigenMs: 90 * DIA,
} as const;

const EVENTOS = ["Schedule", "TurnoAtendido", "Purchase"] as const;
export type NombreEventoMeta = (typeof EVENTOS)[number];
export type EventoMeta = {
  nombre: NombreEventoMeta; eventoId: string; fecha: Date;
  /** `web`: pasó en el portal. `local`: pasó en la sede. */
  lugar: "web" | "local";
  /** Sin hash: lo aplica la integración. Nunca registrar este objeto en logs. */
  email: string | null; telefono: string | null;
  fbp: string | null; fbc: string | null; userAgent: string | null; paginaUrl: string | null;
  valor: number | null; categoria: string; sede: string; ordenId: string;
};
export type EnviarMeta = (evento: EventoMeta, signal?: AbortSignal) => Promise<void>;

/** Encola lo que falta avisar. Repetirla no duplica: la clave del trabajo es el evento. */
export async function buscarEventosMeta(db: Database, ahora = new Date()) {
  const desde = new Date(ahora.getTime() - POLITICA_META.ventanaMs), hastaLocal = new Date(ahora.getTime() - POLITICA_META.esperaLocalMs);
  const origenDesde = new Date(ahora.getTime() - POLITICA_META.vidaOrigenMs);
  // `cadena`: la reserva del portal y las que la reemplazaron al reprogramar, que no tienen origen propio.
  const filas = await db.$queryRaw<{ evento: NombreEventoMeta; id: string; raizId: string; organizacionId: string }[]>`
    WITH RECURSIVE cadena AS (
      SELECT o."reservaId" AS raiz, o."reservaId" AS id, o."organizacionId" AS org FROM "OrigenMeta" o WHERE o."createdAt" >= ${origenDesde}
      UNION ALL
      SELECT c.raiz, r."id", c.org FROM cadena c JOIN "Reserva" r ON r."reemplazaId" = c.id
    ), eventos AS (
      SELECT 'Schedule' AS evento, o."reservaId" AS id, o."reservaId" AS raiz, o."organizacionId" AS org FROM "OrigenMeta" o WHERE o."createdAt" >= ${desde}
      UNION
      SELECT 'TurnoAtendido', r."id", c.raiz, c.org FROM cadena c JOIN "Reserva" r ON r."id" = c.id
        JOIN "ReservaEvento" e ON e."reservaId" = r."id" AND e."tipo" = 'ATENDIDA'
        WHERE r."estado" = 'ATENDIDA' AND e."createdAt" >= ${desde} AND e."createdAt" <= ${hastaLocal}
      UNION
      SELECT 'Purchase', v."id", c.raiz, c.org FROM cadena c JOIN "Venta" v ON v."reservaId" = c.id
        WHERE v."estado" = 'COMPLETADA' AND v."completadaEn" >= ${desde} AND v."completadaEn" <= ${hastaLocal}
    )
    SELECT evento, id::text AS id, raiz::text AS "raizId", org::text AS "organizacionId" FROM eventos
    WHERE NOT EXISTS (SELECT 1 FROM "Job" j WHERE j."clave" = ${`${TIPO_JOB_META}:`} || evento || ':' || id::text)
    LIMIT 500`;
  for (const f of filas) {
    // Con la espera creciente de la cola (tope de una hora), 24 intentos cubren casi un día de token vencido o de Meta caído.
    await encolarJob(db, { tipo: TIPO_JOB_META, clave: `${TIPO_JOB_META}:${f.evento}:${f.id}`, payload: { evento: f.evento, id: f.id, raizId: f.raizId }, organizacionId: f.organizacionId, maxIntentos: 24 });
  }
  return { encolados: filas.length };
}

/** Última decisión de la clienta sobre el aviso, con cualquier versión del texto. Null: nunca se le mostró. */
export async function aceptaAviso(db: Pick<Database, "clienteConsentimiento">, organizacionId: string, clienteId: string) {
  const ultimo = await db.clienteConsentimiento.findFirst({ where: { organizacionId, clienteId, version: { clave: CLAVE_AVISO_META } }, orderBy: { orden: "desc" }, select: { accion: true } });
  return ultimo ? ultimo.accion === "ACEPTA" : null;
}

type Resultado = { enviado: true } | { omitido: string };

/** Envía un evento encolado. Vuelve a mirar todo al enviar: pudo anularse la venta o retirarse el consentimiento. */
export async function procesarEventoMeta(db: Database, enviar: EnviarMeta, job: Pick<JobTomado, "payload">, signal?: AbortSignal): Promise<Resultado> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  const nombre = EVENTOS.find(e => e === p.evento);
  if (!nombre || typeof p.id !== "string" || typeof p.raizId !== "string") throw new ErrorPermanente("Payload de evento de Meta inválido");
  const origen = await db.origenMeta.findUnique({
    where: { reservaId: p.raizId },
    include: { reserva: { select: { createdAt: true, clienteId: true, cliente: { select: { email: true, telefono: true } }, sede: { select: { nombre: true } }, items: { select: { precio: true } } } } },
  });
  if (!origen) return { omitido: "sin origen" };
  const r = origen.reserva;
  if (!r.clienteId || !r.cliente || !(r.cliente.email || r.cliente.telefono)) return { omitido: "sin contacto" };
  if (!await aceptaAviso(db, origen.organizacionId, r.clienteId)) return { omitido: "sin consentimiento" };
  const comun = { nombre, email: r.cliente.email, telefono: r.cliente.telefono, fbp: origen.fbp, fbc: origen.fbc, userAgent: origen.userAgent, paginaUrl: origen.paginaUrl, sede: r.sede.nombre, ordenId: p.id };

  if (nombre === "Schedule") {
    // Meta exige las dos cosas para lo que pasa en una página.
    if (!origen.userAgent || !origen.paginaUrl) return { omitido: "sin datos de la página" };
    const valor = r.items.reduce((t, i) => t + i.precio.toNumber(), 0);
    await enviar({ ...comun, eventoId: `reserva-${p.id}`, fecha: r.createdAt, lugar: "web", valor, categoria: "Reserva" }, signal);
  } else if (nombre === "TurnoAtendido") {
    const evento = await db.reservaEvento.findFirst({ where: { reservaId: p.id, tipo: "ATENDIDA", reserva: { estado: "ATENDIDA" } }, orderBy: { orden: "desc" }, select: { createdAt: true } });
    if (!evento) return { omitido: "ya no figura atendida" };
    await enviar({ ...comun, eventoId: `atendido-${p.id}`, fecha: evento.createdAt, lugar: "local", valor: null, categoria: "Turno atendido" }, signal);
  } else {
    const venta = await db.venta.findUnique({ where: { id: p.id }, select: { estado: true, completadaEn: true, total: true, anticipo: true, saldoAFavor: true, sede: { select: { nombre: true } } } });
    if (!venta?.completadaEn || venta.estado !== "COMPLETADA") return { omitido: "venta anulada" };
    const valor = venta.total.minus(venta.anticipo).minus(venta.saldoAFavor).toNumber();
    if (valor <= 0) return { omitido: "sin importe" };
    await enviar({ ...comun, eventoId: `venta-${p.id}`, fecha: venta.completadaEn, lugar: "local", valor, categoria: "Venta en el local", sede: venta.sede.nombre }, signal);
  }
  return { enviado: true };
}

/** Borra los orígenes que ya no sirven para atribuir. */
export const limpiarOrigenesMeta = async (db: Database, ahora = new Date()) =>
  (await db.origenMeta.deleteMany({ where: { createdAt: { lt: new Date(ahora.getTime() - POLITICA_META.vidaOrigenMs) } } })).count;

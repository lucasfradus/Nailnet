import { atribuirReserva } from "@nailnet/domain/origen-reserva";
import { aUtc } from "@nailnet/domain/agenda";
import { sumarDias, validarPeriodo } from "@nailnet/domain/gastos";
import { AccesoDenegado, cubreSede, tienePermiso } from "@nailnet/domain";
import { VIDA_VISITA_MS, type OrigenPortal } from "@nailnet/contracts/publico";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds, mapaSedes } from "./access.ts";

// Origen de las reservas web y su reporte. Ver docs/67-origen-reservas.md.

/** Cuánto se guardan `fbclid` y `referrer`: lo mismo que `OrigenMeta`. */
const VIDA_IDENTIFICADORES_MS = 90 * 86_400_000;

/**
 * Guarda de dónde vino una reserva recién creada y devuelve si la clienta es nueva. Corre después de confirmar el turno
 * y nunca tira: si falla, la reserva queda igual y figura «sin datos».
 */
export async function guardarOrigenReserva(db: Database, r: { organizacionId: string; reservaId: string; clienteId: string; telefono: string; origen?: OrigenPortal }, ahora = new Date()): Promise<"nuevo" | "habitual" | undefined> {
  try {
    const { visita, ultima, origen } = atribuirReserva(r.origen, ahora, VIDA_VISITA_MS);
    // La ficha del local puede no tener el email: también se busca por teléfono, sin prefijos de país ni el 0.
    const digitos = r.telefono.replace(/\D/g, "");
    const previa = await db.reserva.findFirst({
      where: {
        organizacionId: r.organizacionId, id: { not: r.reservaId },
        // Las que vencieron sin pagar la seña no cuentan, aunque todavía no se hayan marcado.
        NOT: [{ estado: "EXPIRADA" }, { estado: "PENDIENTE_PAGO", expiraEn: { lte: ahora } }],
        OR: [{ clienteId: r.clienteId }, ...(digitos.length >= 10 ? [{ cliente: { telefono: { endsWith: digitos.slice(-10) } } }] : [])],
      },
      select: { id: true },
    });
    const { visitaEn, ...datos } = visita ?? { visitaEn: null };
    await db.origenReserva.create({ data: {
      ...datos, organizacionId: r.organizacionId, reservaId: r.reservaId, origen, tipoCliente: previa ? "HABITUAL" : "NUEVO",
      // El reloj del navegador puede estar adelantado: la visita nunca es posterior a la reserva.
      visitaEn: visitaEn ? new Date(Math.min(Date.parse(visitaEn), ahora.getTime())) : null,
      ultimaVisita: ultima ? { utmSource: ultima.utmSource, utmMedium: ultima.utmMedium, utmCampaign: ultima.utmCampaign, utmContent: ultima.utmContent, utmTerm: ultima.utmTerm, visitaEn: ultima.visitaEn } : Prisma.DbNull,
    } });
    return previa ? "habitual" : "nuevo";
  } catch (e) {
    console.error("No se pudo guardar el origen de la reserva", r.reservaId, e instanceof Error ? e.name : "");
    return undefined;
  }
}

export const limpiarIdentificadoresOrigen = async (db: Database, ahora = new Date()) =>
  (await db.origenReserva.updateMany({
    where: { createdAt: { lt: new Date(ahora.getTime() - VIDA_IDENTIFICADORES_MS) }, OR: [{ fbclid: { not: null } }, { referrer: { not: null } }] },
    data: { fbclid: null, referrer: null },
  })).count;

// ─── Reporte ─────────────────────────────────────────────────────────────────

export const FILAS_ORIGEN = ["META_PAGO", "ORGANICO", "OTRO", "SIN_IDENTIFICAR", "SIN_DATOS"] as const;
export type FilaOrigen = (typeof FILAS_ORIGEN)[number];
/** `total` = nuevas + habituales + sinTipo + canceladas + vencidas. `sinTipo`: reservas anteriores a la medición. */
export type CuentaOrigen = { total: number; nuevas: number; habituales: number; sinTipo: number; canceladas: number; vencidas: number };
const cero = (): CuentaOrigen => ({ total: 0, nuevas: 0, habituales: 0, sinTipo: 0, canceladas: 0, vencidas: 0 });

async function exigirReporte(db: Database | Prisma.TransactionClient, actorId: string, organizacionId: string, sedeId: string) {
  exigirIds(sedeId);
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const franquiciadoDe = await mapaSedes(db, organizacionId);
  if (!actor.some(a => tienePermiso(a, "reporte:leer") && cubreSede(a, sedeId, franquiciadoDe))) throw new AccesoDenegado();
}
const exigirPeriodo = (desde: string, hasta: string) => { const error = validarPeriodo(desde, hasta); if (error) throw new DatosInvalidos(error); };
const claveCampana = (id: string | null, nombre: string | null) => id ?? `nombre:${(nombre ?? "").trim().toLowerCase()}`;

/**
 * Reservas web por origen, según el día en que se hicieron (hora de la sede). Una reprogramada cuenta una vez, en la
 * fecha original y con el estado del turno que quedó.
 */
export async function reporteOrigen(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; desde: string; hasta: string }) {
  await exigirReporte(db, actorId, organizacionId, filtro.sedeId);
  exigirPeriodo(filtro.desde, filtro.hasta);
  const { sedeId, desde, hasta } = filtro;
  const { timezone } = await db.sede.findFirstOrThrow({ where: { id: sedeId, organizacionId }, select: { timezone: true } });
  const periodo = { organizacionId, sedeId, reemplazaId: null, createdAt: { gte: aUtc(desde, 0, timezone), lt: aUtc(sumarDias(hasta, 1), 0, timezone) } };
  const [reservas, local, cargadas] = await Promise.all([
    db.reserva.findMany({ where: { ...periodo, canal: "ONLINE" }, orderBy: { createdAt: "asc" }, select: { id: true, estado: true, origenWeb: true, reemplazadaPor: { select: { id: true, estado: true } } } }),
    db.reserva.count({ where: { ...periodo, canal: "RECEPCION", sinTurnoPrevio: false } }),
    db.reservasMeta.findMany({ where: { organizacionId, sedeId, desde: new Date(`${desde}T00:00:00Z`), hasta: new Date(`${hasta}T00:00:00Z`) } }),
  ]);

  // Estado final: se sigue la cadena de reprogramaciones, de a un salto por consulta.
  const estado = new Map<string, string>(reservas.map(r => [r.id, r.reemplazadaPor?.estado ?? r.estado]));
  let puntas = new Map(reservas.flatMap(r => (r.reemplazadaPor ? [[r.reemplazadaPor.id, r.id] as const] : [])));
  while (puntas.size) {
    const siguientes = await db.reserva.findMany({ where: { organizacionId, reemplazaId: { in: [...puntas.keys()] } }, select: { id: true, estado: true, reemplazaId: true } });
    const raices = new Map<string, string>();
    for (const s of siguientes) { const raiz = puntas.get(s.reemplazaId!)!; estado.set(raiz, s.estado); raices.set(s.id, raiz); }
    puntas = raices;
  }

  const porOrigen = new Map<FilaOrigen, CuentaOrigen>(FILAS_ORIGEN.map(o => [o, cero()]));
  const total = cero();
  type Anuncio = { clave: string; nombre: string } & CuentaOrigen;
  type Campana = { clave: string; nombre: string; anuncios: Map<string, Anuncio> } & CuentaOrigen;
  const campanas = new Map<string, Campana>();
  for (const r of reservas) {
    const o = r.origenWeb, final = estado.get(r.id)!;
    const cuentas = [total, porOrigen.get(o?.origen ?? "SIN_DATOS")!];
    if (o?.origen === "META_PAGO") {
      const clave = claveCampana(o.campaignId, o.utmCampaign), nombre = o.utmCampaign ?? (o.campaignId ? `Campaña ${o.campaignId}` : "Sin nombre de campaña");
      const c = campanas.get(clave) ?? { clave, nombre, anuncios: new Map<string, Anuncio>(), ...cero() };
      const claveAnuncio = o.adId ?? claveCampana(null, o.utmContent);
      const a = c.anuncios.get(claveAnuncio) ?? { clave: claveAnuncio, nombre: o.utmContent ?? (o.adId ? `Anuncio ${o.adId}` : "Sin nombre de anuncio"), ...cero() };
      // Si la renombraron, queda el nombre más reciente.
      if (o.utmCampaign) c.nombre = o.utmCampaign;
      if (o.utmContent) a.nombre = o.utmContent;
      c.anuncios.set(claveAnuncio, a); campanas.set(clave, c);
      cuentas.push(c, a);
    }
    for (const c of cuentas) {
      c.total++;
      if (final === "CANCELADA") c.canceladas++;
      else if (final === "EXPIRADA") c.vencidas++;
      else if (!o) c.sinTipo++;
      else if (o.tipoCliente === "NUEVO") c.nuevas++;
      else c.habituales++;
    }
  }

  const ordenadas = [...campanas.values()].sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, "es"));
  const deMeta = new Map(cargadas.map(c => [c.campana, c]));
  const comparar = (clave: string, nombre: string, nailnet: number) => {
    const meta = deMeta.get(clave)?.reservas ?? null;
    return { clave, nombre, nailnet, meta, diferencia: meta === null ? null : nailnet - meta };
  };
  return {
    desde, hasta, total, local,
    origenes: FILAS_ORIGEN.map(origen => ({ origen, ...porOrigen.get(origen)! })),
    campanas: ordenadas.map(({ anuncios, ...c }) => ({ ...c, anuncios: [...anuncios.values()].sort((a, b) => b.total - a.total) })),
    // Se compara con todas las creadas: Meta también cuenta las que después se cancelaron.
    comparacion: [...ordenadas.map(c => comparar(c.clave, c.nombre, c.total)), ...cargadas.filter(c => !campanas.has(c.campana)).map(c => comparar(c.campana, c.nombre, 0))],
  };
}
export type ReporteOrigen = Awaited<ReturnType<typeof reporteOrigen>>;

/** Guarda lo que informa Meta para una campaña y un período. Volver a cargarlo lo reemplaza; vacío lo borra. */
export async function guardarReservasMeta(db: Database, actorId: string, organizacionId: string, d: { sedeId: string; campana: string; nombre: string; desde: string; hasta: string; reservas: string }) {
  exigirPeriodo(d.desde, d.hasta);
  const nombre = d.nombre.normalize("NFC").trim().slice(0, 250), campana = d.campana.trim() || claveCampana(null, nombre);
  if (!nombre) throw new DatosInvalidos("Indicá el nombre de la campaña");
  if (!/^(\d{1,30}|nombre:.{0,250})$/su.test(campana)) throw new DatosInvalidos("El id de la campaña lleva solo números");
  const valor = d.reservas.trim();
  if (valor && !/^\d{1,6}$/.test(valor)) throw new DatosInvalidos("Las reservas según Meta van en números enteros");
  const clave = { sedeId_desde_hasta_campana: { sedeId: d.sedeId, desde: new Date(`${d.desde}T00:00:00Z`), hasta: new Date(`${d.hasta}T00:00:00Z`), campana } };
  await db.$transaction(async tx => {
    await exigirReporte(tx, actorId, organizacionId, d.sedeId);
    const previa = await tx.reservasMeta.findUnique({ where: clave });
    if (!valor && !previa) return;
    const fila = valor
      ? await tx.reservasMeta.upsert({ where: clave, create: { organizacionId, ...clave.sedeId_desde_hasta_campana, nombre, reservas: Number(valor), cargadoPorId: actorId }, update: { nombre, reservas: Number(valor), cargadoPorId: actorId } })
      : await tx.reservasMeta.delete({ where: clave });
    await auditar(tx, organizacionId, actorId, valor ? "reservas_meta.cargar" : "reservas_meta.borrar", "ReservasMeta", fila.id, { campana, desde: d.desde, hasta: d.hasta, antes: previa?.reservas ?? null, despues: valor ? Number(valor) : null });
  });
}

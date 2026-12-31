import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aCentavos, importe } from "@nailnet/domain/catalogo";
import { normalizarTelefono, validarCliente } from "@nailnet/domain/clientes";
import { generarToken, hashToken, normalizarEmail } from "@nailnet/domain/credenciales";
import { enlaceWhatsapp, whatsappLegible } from "@nailnet/domain/sedes";
import type { Llavero } from "@nailnet/domain/secretos";
import { ALERGIAS, cancelableConfirmado, rutaImagen, type Alergia, type EstadoReservaPublico, type PerfilCliente, type PerfilClienteSolicitud, type TurnoCliente, type TurnosCliente } from "@nailnet/contracts/publico";
import type { Database } from "./client.ts";
import { DatosInvalidos } from "./access.ts";
import { plazoCancelacionOnline } from "./configuracion.ts";
import { encolarEmailCodigoCliente } from "./emails.ts";
import { LimiteExcedido, bloquearClave, organizacionPublica, tokenConFormato } from "./publico.ts";
import { cancelarReservaDeCliente } from "./reservas.ts";
import { imagenEnSede, imagenesPropias } from "./imagen-sede.ts";
import { saldosDeClienta } from "./saldo-favor.ts";

/**
 * Cuenta de cliente en el portal (doc 33). Sin contraseñas: la clienta escribe su email, recibe un código de
 * 6 dígitos y con él obtiene una sesión. La sesión queda atada al email verificado, no a la ficha: la ficha
 * se busca por (organización, email) en cada operación, porque puede no existir todavía (nunca reservó) o
 * crearse después. Reservar como invitada sigue igual (D2).
 *
 * - Pedir un código responde lo mismo exista o no una ficha con ese email: no revela quién es clienta.
 * - En la base, códigos y tokens solo existen como hash. El código viaja cifrado hasta el worker.
 * - Pedir un código nuevo anula los anteriores; cada código admite pocos intentos y vence pronto.
 */
export const POLITICA_CUENTA = {
  vidaCodigoMs: 10 * 60_000,
  intentosPorCodigo: 5,
  codigosPorEmail: 3, codigosPorIp: 10, ventanaCodigosMs: 60 * 60_000,
  vidaSesionMs: 60 * 86_400_000,
  /** Resolución con la que se registra el último uso (evita una escritura por request). */
  resolucionUsoMs: 60_000,
} as const;

export class CodigoInvalido extends Error {
  constructor(mensaje = "El código es incorrecto o venció. Pedí uno nuevo.") { super(mensaje); this.name = "CodigoInvalido"; }
}

const sha = (texto: string) => createHash("sha256").update(texto, "utf8").digest("hex");
const hashCodigo = (codigoId: string, codigo: string) => sha(`${codigoId}:${codigo}`);
function emailValido(email: string) {
  const e = normalizarEmail(email).slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new DatosInvalidos("Email inválido");
  return e;
}

/**
 * Emite un código y encola el email que lo lleva. Devuelve el código solo para el aviso por consola en
 * desarrollo (sin llavero no hay cifrado ni email); quien llama responde siempre lo mismo.
 * Límites durables (EventoPublico): por email y por IP en la última hora.
 */
export async function solicitarCodigoCliente(db: Database, entrada: { slug: string; email: string; ip?: string | null; llavero?: Llavero | null }, ahora = new Date()): Promise<{ codigo: string; email: string }> {
  const org = await organizacionPublica(db, entrada.slug);
  const email = emailValido(entrada.email);
  return db.$transaction(async tx => {
    await bloquearClave(tx, `codigo-cliente:${org.id}:${email}`);
    const desde = new Date(ahora.getTime() - POLITICA_CUENTA.ventanaCodigosMs);
    const porEmail = sha(`email:${org.id}:${email}`);
    const porIp = entrada.ip ? sha(`ip:${entrada.ip}`) : null;
    if (await tx.eventoPublico.count({ where: { tipo: "codigo_cliente", clave: porEmail, createdAt: { gte: desde } } }) >= POLITICA_CUENTA.codigosPorEmail
      || (porIp && await tx.eventoPublico.count({ where: { tipo: "codigo_cliente_ip", clave: porIp, createdAt: { gte: desde } } }) >= POLITICA_CUENTA.codigosPorIp)) {
      throw new LimiteExcedido("Pediste varios códigos seguidos. Esperá un rato y probá de nuevo.");
    }
    await tx.eventoPublico.create({ data: { tipo: "codigo_cliente", clave: porEmail, createdAt: ahora } });
    if (porIp) await tx.eventoPublico.create({ data: { tipo: "codigo_cliente_ip", clave: porIp, createdAt: ahora } });
    // Solo el último código vale.
    await tx.codigoAccesoCliente.updateMany({ where: { organizacionId: org.id, email, usadoEn: null }, data: { usadoEn: ahora } });
    const id = randomUUID();
    const codigo = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await tx.codigoAccesoCliente.create({ data: { id, organizacionId: org.id, email, codigoHash: hashCodigo(id, codigo), expiraEn: new Date(ahora.getTime() + POLITICA_CUENTA.vidaCodigoMs), createdAt: ahora } });
    if (entrada.llavero) await encolarEmailCodigoCliente(tx, { organizacionId: org.id, codigoId: id, codigo, llavero: entrada.llavero });
    return { codigo, email };
  });
}

/**
 * Canjea el código por una sesión. Cada intento fallido descuenta del código vigente; al agotarlos se
 * anula. El consumo es condicional: dos envíos simultáneos del mismo código no obtienen dos sesiones.
 */
export async function verificarCodigoCliente(db: Database, entrada: { slug: string; email: string; codigo: string }, ahora = new Date()): Promise<{ token: string; expiraEn: Date }> {
  const org = await organizacionPublica(db, entrada.slug);
  const email = emailValido(entrada.email);
  if (!/^\d{6}$/.test(entrada.codigo)) throw new CodigoInvalido();
  // Un intento incorrecto se confirma (no se revierte): tiene que quedar contado.
  const resultado = await db.$transaction(async tx => {
    await bloquearClave(tx, `codigo-cliente:${org.id}:${email}`);
    const c = await tx.codigoAccesoCliente.findFirst({ where: { organizacionId: org.id, email, usadoEn: null, expiraEn: { gt: ahora } }, orderBy: { createdAt: "desc" } });
    if (!c) return null;
    const correcto = timingSafeEqual(Buffer.from(c.codigoHash, "hex"), Buffer.from(hashCodigo(c.id, entrada.codigo), "hex"));
    if (!correcto) {
      const intentos = c.intentos + 1;
      await tx.codigoAccesoCliente.update({ where: { id: c.id }, data: { intentos, ...(intentos >= POLITICA_CUENTA.intentosPorCodigo ? { usadoEn: ahora } : {}) } });
      return null;
    }
    const { count } = await tx.codigoAccesoCliente.updateMany({ where: { id: c.id, usadoEn: null }, data: { usadoEn: ahora } });
    if (count !== 1) return null;
    const { token, hash } = generarToken();
    const expiraEn = new Date(ahora.getTime() + POLITICA_CUENTA.vidaSesionMs);
    await tx.sesionCliente.create({ data: { organizacionId: org.id, email, tokenHash: hash, expiraEn, ultimoUsoEn: ahora, createdAt: ahora } });
    return { token, expiraEn };
  });
  if (!resultado) throw new CodigoInvalido();
  return resultado;
}

export type SesionDeCliente = { sesionId: string; organizacionId: string; email: string };

/** Sesión vigente de una organización activa. Token inválido, vencido o revocado = no encontrado. */
export async function sesionCliente(db: Database, token: string | null, ahora = new Date()): Promise<SesionDeCliente> {
  if (!tokenConFormato(token)) throw new AccesoDenegado();
  const s = await db.sesionCliente.findFirst({ where: { tokenHash: hashToken(token), revocadaEn: null, expiraEn: { gt: ahora }, organizacion: { activo: true } }, select: { id: true, organizacionId: true, email: true, ultimoUsoEn: true } });
  if (!s) throw new AccesoDenegado();
  if (ahora.getTime() - s.ultimoUsoEn.getTime() >= POLITICA_CUENTA.resolucionUsoMs) await db.sesionCliente.update({ where: { id: s.id }, data: { ultimoUsoEn: ahora } });
  return { sesionId: s.id, organizacionId: s.organizacionId, email: s.email };
}

export async function cerrarSesionCliente(db: Database, token: string | null, ahora = new Date()): Promise<void> {
  if (!tokenConFormato(token)) return;
  await db.sesionCliente.updateMany({ where: { tokenHash: hashToken(token), revocadaEn: null }, data: { revocadaEn: ahora } });
}

const fichaDe = (db: Database, s: SesionDeCliente) =>
  db.cliente.findUnique({ where: { organizacionId_email: { organizacionId: s.organizacionId, email: s.email } }, select: { id: true, nombre: true, apellido: true, telefono: true, alergias: true, alergiasDetalle: true } });

/** Claves que el portal conoce: una clave vieja guardada en la ficha no rompe el contrato. */
const alergiasConocidas = (a: readonly string[]) => a.filter((x): x is Alergia => x in ALERGIAS);

/** Contacto y alergias: nunca documento ni las observaciones que cada sede guarda de la clienta. */
export async function perfilCliente(db: Database, token: string | null, ahora = new Date()): Promise<PerfilCliente> {
  const s = await sesionCliente(db, token, ahora);
  const c = await fichaDe(db, s);
  return { email: s.email, nombre: c?.nombre ?? null, apellido: c?.apellido ?? null, telefono: c?.telefono ?? null, alergias: alergiasConocidas(c?.alergias ?? []), alergiasDetalle: c?.alergiasDetalle ?? null };
}

/** Crea o actualiza la ficha con el email verificado. El email no se cambia: es la identidad de la cuenta. */
export async function actualizarPerfilCliente(db: Database, token: string | null, datos: PerfilClienteSolicitud, ahora = new Date()): Promise<PerfilCliente> {
  const s = await sesionCliente(db, token, ahora);
  if (!normalizarTelefono(datos.telefono)) throw new DatosInvalidos("Teléfono inválido: entre 8 y 15 dígitos");
  const v = validarCliente({ nombre: datos.nombre, apellido: datos.apellido, email: s.email, telefono: datos.telefono });
  if ("error" in v) throw new DatosInvalidos(v.error);
  // Alergias: solo si vienen (un portal viejo no las manda y no tiene que borrarlas).
  const alergias = datos.alergias !== undefined || datos.alergiasDetalle !== undefined
    ? { alergias: alergiasConocidas(datos.alergias ?? []), alergiasDetalle: datos.alergiasDetalle?.trim() || null } : {};
  const campos = { nombre: v.datos.nombre, apellido: v.datos.apellido, telefono: v.datos.telefono, ...alergias };
  const c = await db.cliente.upsert({
    where: { organizacionId_email: { organizacionId: s.organizacionId, email: s.email } },
    create: { organizacionId: s.organizacionId, email: s.email, ...campos },
    update: campos,
    select: { nombre: true, apellido: true, telefono: true, alergias: true, alergiasDetalle: true },
  });
  return { email: s.email, ...c, alergias: alergiasConocidas(c.alergias) };
}

const VIGENTES: readonly string[] = ["PENDIENTE_PAGO", "PAGO_EN_REVISION", "CONFIRMADA"];

type TurnoOrdenado = TurnoCliente & { orden: number; vigente: boolean };

/**
 * Turnos de la clienta en todas las sedes de la organización (son suyos: D13 limita lo que ve el personal,
 * no lo que ve ella). Se omiten las retenciones vencidas sin pagar (nunca fueron un turno) y los originales
 * reprogramados (el turno vigente es la reserva nueva).
 */
export async function turnosCliente(db: Database, token: string | null, ahora = new Date()): Promise<TurnosCliente> {
  const s = await sesionCliente(db, token, ahora);
  const minutos = await plazoCancelacionOnline(db, s.organizacionId);
  const plazo = { plazoCancelacionMinutos: minutos, plazoCancelacionHoras: minutos / 60 };
  const ficha = await fichaDe(db, s);
  if (!ficha) return { proximos: [], anteriores: [], ...plazo, saldosAFavor: [] };
  const reservas = await db.reserva.findMany({
    where: { organizacionId: s.organizacionId, clienteId: ficha.id, reemplazadaPor: { is: null }, estado: { not: "EXPIRADA" } },
    orderBy: { createdAt: "desc" }, take: 200,
    select: {
      id: true, estado: true, expiraEn: true, iniciadaEn: true, llegoEn: true,
      sede: { select: { id: true, slug: true, nombre: true, timezone: true, whatsapp: true } },
      pagos: { orderBy: { updatedAt: "desc" }, take: 1, select: { estado: true } },
      items: { orderBy: { posicion: "asc" }, select: { servicioId: true, profesionalId: true, inicio: true, fin: true, sena: true, servicio: { select: { id: true, nombre: true, imagenId: true } }, profesional: { select: { nombre: true, fotoId: true } } } },
    },
  });
  const propias = await imagenesPropias(db, reservas.flatMap(r => r.items.map(i => ({ sedeId: r.sede.id, servicioId: i.servicioId }))));
  const turnos = reservas.flatMap((r): TurnoOrdenado[] => {
    const primero = r.items[0], ultimo = r.items.at(-1);
    if (!primero || !ultimo) return [];
    const pendiente = r.estado === "PENDIENTE_PAGO" || r.estado === "PAGO_EN_REVISION";
    const vencida = pendiente && r.expiraEn !== null && r.expiraEn <= ahora;
    if (vencida && r.pagos[0]?.estado !== "A_DEVOLVER") return [];
    const estado = (vencida ? "EXPIRADA" : r.estado) as EstadoReservaPublico;
    const vigente = VIGENTES.includes(estado) && ultimo.fin > ahora;
    const enCurso = !!(r.iniciadaEn || r.llegoEn);
    // Una retención sin pagar se puede soltar hasta que venza; un turno confirmado, hasta el plazo.
    const hasta = estado === "CONFIRMADA" ? new Date(primero.inicio.getTime() - minutos * 60_000) : pendiente && !vencida ? r.expiraEn : null;
    const aTiempo = estado === "CONFIRMADA" ? cancelableConfirmado(primero.inicio, minutos, ahora) : !!hasta && hasta > ahora;
    const cancelableHasta = vigente && !enCurso && hasta && aTiempo ? hasta.toISOString() : null;
    return [{
      id: r.id, estado, orden: primero.inicio.getTime(), vigente,
      sena: importe(r.items.reduce((t, i) => t + (aCentavos(i.sena?.toFixed(2) ?? "0") ?? 0n), 0n)),
      pago: r.pagos[0]?.estado ?? null,
      sede: { id: r.sede.id, slug: r.sede.slug, nombre: r.sede.nombre, timezone: r.sede.timezone, whatsapp: r.sede.whatsapp ? { texto: whatsappLegible(r.sede.whatsapp), url: enlaceWhatsapp(r.sede.whatsapp) } : null },
      items: r.items.map(i => ({ servicioId: i.servicioId, servicio: i.servicio.nombre, imagenUrl: rutaImagen(imagenEnSede(propias, r.sede.id, i.servicio)), profesionalId: i.profesionalId, profesional: i.profesional.nombre, fotoUrl: rutaImagen(i.profesional.fotoId), inicio: i.inicio.toISOString(), fin: i.fin.toISOString() })),
      cancelableHasta, puedeCancelar: cancelableHasta !== null,
    }];
  });
  const sinOrden = (t: TurnoOrdenado): TurnoCliente => { const { orden, vigente, ...resto } = t; void orden; void vigente; return resto; };
  return {
    proximos: turnos.filter(t => t.vigente).sort((a, b) => a.orden - b.orden).map(sinOrden),
    anteriores: turnos.filter(t => !t.vigente).sort((a, b) => b.orden - a.orden).slice(0, 50).map(sinOrden),
    ...plazo, saldosAFavor: await saldosDeClienta(db, s.organizacionId, ficha.id),
  };
}

/** Cancela un turno propio dentro del plazo de la organización. Si había seña, queda a su favor (doc 68). */
export async function cancelarTurnoCliente(db: Database, token: string | null, reservaId: string, ahora = new Date()): Promise<void> {
  const s = await sesionCliente(db, token, ahora);
  const ficha = await fichaDe(db, s);
  if (!ficha) throw new AccesoDenegado();
  await cancelarReservaDeCliente(db, s.organizacionId, ficha.id, reservaId, { minutos: await plazoCancelacionOnline(db, s.organizacionId), canal: "PORTAL" }, ahora);
}

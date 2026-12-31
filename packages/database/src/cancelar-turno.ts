import { AccesoDenegado } from "@nailnet/domain";
import { importe } from "@nailnet/domain/catalogo";
import { reservaDeToken } from "@nailnet/domain/enlace-cancelacion";
import type { Llavero } from "@nailnet/domain/secretos";
import { enlaceWhatsapp, whatsappLegible } from "@nailnet/domain/sedes";
import { cancelableConfirmado, type EstadoReservaPublico, type TurnoACancelar } from "@nailnet/contracts/publico";
import type { Database } from "./client.ts";
import { centavos } from "./caja.ts";
import { llaveroEntorno, plazoCancelacionOnline } from "./configuracion.ts";
import { cancelarReservaDeCliente } from "./reservas.ts";
import { cadenaReserva } from "./saldo-favor.ts";

/**
 * Cancelar desde el enlace del email (doc 68). El enlace identifica un solo turno, sin sesión, y sirve hasta que ese
 * turno empieza. Verlo no cambia nada: cancelar es otra llamada, que hace la clienta al confirmar.
 */
async function turnoDelEnlace(db: Database, token: string | null, llavero: () => Llavero, ahora: Date) {
  // Sin nada que parezca un enlace ni se busca la clave.
  const id = token ? reservaDeToken(llavero(), token) : null;
  if (!id) throw new AccesoDenegado();
  const r = await db.reserva.findFirst({
    where: { id },
    select: {
      id: true, organizacionId: true, clienteId: true, estado: true, iniciadaEn: true, llegoEn: true, reemplazadaPor: { select: { id: true } },
      sede: { select: { nombre: true, direccion: true, timezone: true, whatsapp: true } }, saldoAFavor: { where: { tipo: "ACREDITACION" }, select: { monto: true } },
      items: { orderBy: { posicion: "asc" }, select: { inicio: true, fin: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true } } } },
    },
  });
  if (!r?.clienteId || !r.items.length || r.items[0]!.inicio <= ahora || !(await db.organizacion.count({ where: { id: r.organizacionId, activo: true } }))) throw new AccesoDenegado();
  return { ...r, clienteId: r.clienteId };
}

export async function verTurnoACancelar(db: Database, token: string | null, ahora = new Date(), llavero: () => Llavero = llaveroEntorno): Promise<TurnoACancelar> {
  const r = await turnoDelEnlace(db, token, llavero, ahora);
  const minutos = await plazoCancelacionOnline(db, r.organizacionId);
  const pagos = r.estado === "CONFIRMADA"
    ? await db.pago.findMany({ where: { organizacionId: r.organizacionId, reservaId: { in: await cadenaReserva(db, r.organizacionId, r.id) }, estado: "APROBADO", saldoAFavor: { is: null } }, select: { monto: true } }) : [];
  const suma = (filas: { monto: Parameters<typeof centavos>[0] }[]) => filas.length ? importe(filas.reduce((t, f) => t + centavos(f.monto), 0n)) : null;
  return {
    estado: r.reemplazadaPor ? "REPROGRAMADA" : r.estado as EstadoReservaPublico,
    puedeCancelar: !r.reemplazadaPor && r.estado === "CONFIRMADA" && !r.iniciadaEn && !r.llegoEn && cancelableConfirmado(r.items[0]!.inicio, minutos, ahora),
    plazoMinutos: minutos,
    sena: suma(pagos), saldoAFavor: suma(r.saldoAFavor),
    sede: { nombre: r.sede.nombre, direccion: r.sede.direccion, timezone: r.sede.timezone, whatsapp: r.sede.whatsapp ? { texto: whatsappLegible(r.sede.whatsapp), url: enlaceWhatsapp(r.sede.whatsapp) } : null },
    items: r.items.map(i => ({ servicio: i.servicio.nombre, profesional: i.profesional.nombre, inicio: i.inicio.toISOString(), fin: i.fin.toISOString() })),
  };
}

/** Cancela el turno del enlace. Tocar dos veces el botón no es un error: el turno ya quedó cancelado. */
export async function cancelarTurnoConEnlace(db: Database, token: string | null, ahora = new Date(), llavero: () => Llavero = llaveroEntorno): Promise<TurnoACancelar> {
  const r = await turnoDelEnlace(db, token, llavero, ahora);
  if (r.estado !== "CANCELADA") await cancelarReservaDeCliente(db, r.organizacionId, r.clienteId, r.id, { minutos: await plazoCancelacionOnline(db, r.organizacionId), canal: "EMAIL" }, ahora);
  return verTurnoACancelar(db, token, ahora, llavero);
}

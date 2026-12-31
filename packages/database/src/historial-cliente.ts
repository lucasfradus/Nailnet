// Doc 65 · Historial de servicios de una clienta: sale de los turnos y las ventas. Lo único que se carga es la nota.
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds, sedesConPermiso } from "./access.ts";
import { asignacion, conCorrecciones, nombrePersona } from "./asignacion-venta.ts";
import { sedesVisibles } from "./clientes.ts";

export type ServicioHistorial = {
  servicioId: string; servicio: string; profesional: string; precio: string;
  /** Por qué no se le cobró, si no se le cobró. */
  sinCargo: "BONIFICADO" | "GIFT_CARD" | "PACK" | null;
};
export type NotaHistorial = { texto: string; autor: string; fecha: string };
export type TurnoHistorial = { reservaId: string; inicio: Date; ventaId: string | null; servicios: ServicioHistorial[]; nota: NotaHistorial | null; puedeAnotar: boolean };
export const LARGO_MAXIMO_NOTA = 1000;
/** Todo lo que se hizo en una sede el mismo día es una sola visita, aunque sean varios turnos (doc 50). */
export type VisitaHistorial = { fecha: string; sedeId: string; sede: string; turnos: TurnoHistorial[] };
export type TurnoPerdido = { reservaId: string; estado: "AUSENTE" | "CANCELADA"; fecha: string; sede: string; servicios: string[] };

/** El que más se repite; si empatan, el más reciente (la lista viene de lo más nuevo a lo más viejo). */
function masFrecuente(nombres: string[]) {
  const veces = new Map<string, number>();
  for (const n of nombres) veces.set(n, (veces.get(n) ?? 0) + 1);
  let mejor: { nombre: string; veces: number } | null = null;
  for (const [nombre, v] of veces) if (!mejor || v > mejor.veces) mejor = { nombre, veces: v };
  return mejor;
}

/**
 * Visitas de la clienta en las sedes del alcance de quien mira (D13), de la más nueva a la más vieja. Si el turno se
 * cobró, manda la venta: tiene lo que se agregó en caja y a quien corrigió la administración (doc 57). Si no, el turno.
 * Los reprogramados y los vencidos sin seña no cuentan: nunca fueron una visita ni una falta.
 */
export async function historialCliente(db: Database, actorId: string, organizacionId: string, clienteId: string) {
  const { visibles } = await sedesVisibles(db, actorId, organizacionId, clienteId, "cliente:leer");
  const persona = { select: { nombre: true, apellido: true } } as const;
  const reservas = await db.reserva.findMany({
    where: { organizacionId, clienteId, sedeId: { in: visibles.map(v => v.sedeId) }, estado: { in: ["ATENDIDA", "AUSENTE", "CANCELADA"] }, reemplazadaPor: { is: null } },
    select: {
      id: true, estado: true, sede: { select: { id: true, nombre: true, timezone: true } },
      items: { orderBy: { posicion: "asc" }, select: { servicioId: true, inicio: true, precio: true, servicio: { select: { nombre: true } }, profesional: persona } },
      notaAtencion: { select: { texto: true, autorId: true, updatedAt: true } },
      ventas: {
        where: { estado: { not: "ANULADA" } }, take: 1,
        select: { id: true, items: { where: { tipo: "SERVICIO" }, orderBy: { posicion: "asc" }, select: {
          servicioId: true, descripcion: true, subtotal: true, bonificado: true, profesionalId: true, comisionPct: true,
          canjeGiftCard: { select: { id: true } }, sesionPack: { select: { id: true } }, servicio: { select: { nombre: true } }, profesional: persona, correcciones: conCorrecciones,
        } } },
      },
    },
  });

  const editables = (await sedesConPermiso(db, actorId, organizacionId, "cliente:editar")).ids;
  const autores = new Map((await db.usuario.findMany({
    where: { id: { in: [...new Set(reservas.flatMap(r => r.notaAtencion?.autorId ?? []))] } }, select: { id: true, nombre: true },
  })).map(u => [u.id, u.nombre]));

  const visitas = new Map<string, VisitaHistorial>();
  const perdidos: (TurnoPerdido & { inicio: Date })[] = [];
  const conInicio = reservas.flatMap(r => r.items.length ? [{ r, inicio: r.items.reduce((m, i) => i.inicio < m ? i.inicio : m, r.items[0]!.inicio) }] : [])
    .sort((a, b) => b.inicio.getTime() - a.inicio.getTime() || a.r.id.localeCompare(b.r.id));
  for (const { r, inicio } of conInicio) {
    const fecha = aLocal(inicio, r.sede.timezone).fecha;
    if (r.estado !== "ATENDIDA") {
      perdidos.push({ reservaId: r.id, estado: r.estado as TurnoPerdido["estado"], fecha, sede: r.sede.nombre, servicios: r.items.map(i => i.servicio.nombre), inicio });
      continue;
    }
    const venta = r.ventas[0];
    const servicios: ServicioHistorial[] = venta
      ? venta.items.map(i => ({
        servicioId: i.servicioId!, servicio: i.servicio?.nombre ?? i.descripcion,
        profesional: nombrePersona(asignacion(i).correccion?.aProfesional ?? i.profesional), precio: i.subtotal.toFixed(2),
        sinCargo: i.bonificado ? "BONIFICADO" : i.canjeGiftCard ? "GIFT_CARD" : i.sesionPack ? "PACK" : null,
      }))
      : r.items.map(i => ({ servicioId: i.servicioId, servicio: i.servicio.nombre, profesional: nombrePersona(i.profesional), precio: i.precio.toFixed(2), sinCargo: null }));
    const clave = `${r.sede.id} ${fecha}`;
    const visita = visitas.get(clave) ?? { fecha, sedeId: r.sede.id, sede: r.sede.nombre, turnos: [] };
    // Dentro de la visita, en el orden en que pasaron.
    const n = r.notaAtencion;
    visita.turnos.unshift({
      reservaId: r.id, inicio, ventaId: venta?.id ?? null, servicios, puedeAnotar: editables.has(r.sede.id),
      nota: n && { texto: n.texto, autor: autores.get(n.autorId) ?? "", fecha: aLocal(n.updatedAt, r.sede.timezone).fecha },
    });
    visitas.set(clave, visita);
  }

  const lista = [...visitas.values()];
  const hechos = lista.flatMap(v => v.turnos.flatMap(t => t.servicios));
  return {
    resumen: {
      visitas: lista.length, ultima: lista[0]?.fecha ?? null,
      servicio: masFrecuente(hechos.map(s => s.servicio)), profesional: masFrecuente(hechos.map(s => s.profesional).filter(Boolean)),
      ausencias: perdidos.filter(p => p.estado === "AUSENTE").length, cancelaciones: perdidos.filter(p => p.estado === "CANCELADA").length,
    },
    visitas: lista,
    perdidos: perdidos.map(({ reservaId, estado, fecha, sede, servicios }): TurnoPerdido => ({ reservaId, estado, fecha, sede, servicios })),
  };
}

/**
 * Guarda la nota de un turno atendido; vacía, la borra. `anterior` es el texto que veía quien escribe: si otra persona
 * la cambió mientras tanto, se rechaza en lugar de pisarla.
 */
export async function guardarNotaAtencion(db: Database, actorId: string, organizacionId: string, datos: { reservaId: string; texto: string; anterior: string }) {
  exigirIds(datos.reservaId);
  const limpiar = (t: string) => t.replace(/\r\n?/g, "\n").trim();
  const texto = limpiar(datos.texto), anterior = limpiar(datos.anterior);
  if (texto.length > LARGO_MAXIMO_NOTA) throw new DatosInvalidos(`La nota puede tener hasta ${LARGO_MAXIMO_NOTA} caracteres`);
  const cambio = () => new DatosInvalidos("Alguien cambió la nota mientras tanto; actualizá la pantalla");
  try {
    await db.$transaction(async tx => {
      const { ids } = await sedesConPermiso(tx, actorId, organizacionId, "cliente:editar");
      const r = await tx.reserva.findFirst({ where: { id: datos.reservaId, organizacionId, sedeId: { in: [...ids] } }, select: { estado: true, clienteId: true } });
      if (!r) throw new AccesoDenegado();
      if (r.estado !== "ATENDIDA" || !r.clienteId) throw new DatosInvalidos("La nota se carga en un turno atendido y con ficha");
      if (texto === anterior) return;
      const clave = { organizacionId, reservaId: datos.reservaId };
      if (!anterior) await tx.notaAtencion.create({ data: { ...clave, texto, autorId: actorId } });
      else {
        const where = { ...clave, texto: anterior };
        const { count } = texto ? await tx.notaAtencion.updateMany({ where, data: { texto, autorId: actorId } }) : await tx.notaAtencion.deleteMany({ where });
        if (count !== 1) throw cambio();
      }
      // El hecho, no el texto: la auditoría no guarda datos de la clienta.
      await auditar(tx, organizacionId, actorId, "reserva.nota", "Reserva", datos.reservaId, { accion: !anterior ? "crear" : texto ? "editar" : "borrar" });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw cambio();
    throw e;
  }
}

// Doc 57, etapa 2 · La administración corrige quién hizo un servicio de una venta ya cobrada (definido con el usuario
// el 2026-12-23: sin pedido de recepción ni aprobación aparte). No toca cobros, caja ni factura, y la venta no se
// edita: queda un registro con el motivo y quién lo hizo. Lo que ya se había liquidado se descuenta a una persona y se
// suma a la otra en su próxima liquidación (liquidaciones.ts), que aprueba el dueño como siempre.
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { diaSiguiente, porcentajeDecimal, validarMotivoCambioProfesional, validarPeriodo } from "@nailnet/domain/comisiones";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds } from "./access.ts";
import { asignacion, conCorrecciones, nombrePersona } from "./asignacion-venta.ts";
import { centavos, exigirSedeVenta } from "./caja.ts";
import { congelarComisiones } from "./comisiones.ts";
import { bloquearLiquidacionesDe, puedeEnSede } from "./liquidaciones.ts";
import { conReintento } from "./reservas.ts";
import { MOTIVO_VENTA_REHECHA } from "./ventas.ts";

export type DatosCorreccion = {
  ventaItemId: string;
  /** Quién lo hizo en realidad. */
  profesionalId: string;
  /** Quién figuraba en la pantalla: si otra persona ya lo corrigió, no se pisa. null: la venta de un pack que no era de nadie (doc 69). */
  figuraId: string | null;
  motivo: string;
};

/**
 * Corrige quién hizo un servicio ya vendido. El porcentaje es el que tiene hoy esa persona para el servicio (o el que
 * congeló la venta, si vuelve a quien figuraba al cobrar); la base es siempre la de la venta. En un pack (doc 69) el
 * porcentaje es siempre el del pack, y la comisión de su venta solo cambia de persona mientras no esté liquidada.
 */
export async function corregirProfesionalVenta(db: Database, actorId: string, organizacionId: string, datos: DatosCorreccion) {
  exigirIds(datos.ventaItemId, datos.profesionalId, datos.figuraId);
  const m = validarMotivoCambioProfesional(datos.motivo);
  return conReintento(() => db.$transaction(async tx => {
    const ubicado = await tx.ventaItem.findFirst({ where: { id: datos.ventaItemId, organizacionId }, select: { ventaId: true, venta: { select: { sedeId: true } } } });
    if (!ubicado || !await puedeEnSede(tx, actorId, organizacionId, ubicado.venta.sedeId, "comision:configurar")) throw new AccesoDenegado();
    const { ventaId, venta: { sedeId } } = ubicado;
    if ("error" in m) throw new DatosInvalidos(m.error);
    // La venta bloqueada serializa dos correcciones y una anulación simultáneas.
    const [venta] = await tx.$queryRaw<{ estado: string }[]>`SELECT estado::text AS estado FROM "Venta" WHERE id = ${ventaId}::uuid FOR UPDATE`;
    if (venta!.estado === "ANULADA") throw new DatosInvalidos("La venta está anulada: no paga comisión a nadie");
    const item = await tx.ventaItem.findUniqueOrThrow({
      where: { id: datos.ventaItemId },
      select: { tipo: true, servicioId: true, descripcion: true, profesionalId: true, precioLista: true, precioEfectivo: true, comisionPct: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } }, correcciones: conCorrecciones, sesionPack: { select: { id: true } } },
    });
    const esPack = item.tipo === "PACK";
    if (item.tipo !== "SERVICIO" && !esPack) throw new DatosInvalidos("Solo se corrige quién hizo un servicio o a quién le corresponde un pack");
    const actual = asignacion(item);
    const de = actual.profesionalId;
    if (de !== (datos.figuraId || null)) throw new DatosInvalidos("Alguien ya corrigió este servicio: recargá la página para ver cómo quedó");
    if (de === datos.profesionalId) throw new DatosInvalidos("El servicio ya está a nombre de esa persona");
    // Puede estar inactiva: quien lo hizo quizás ya no trabaja en la sede.
    const nueva = await tx.profesional.findFirst({ where: { id: datos.profesionalId, organizacionId, sedes: { some: { sedeId } } }, select: { nombre: true, apellido: true } });
    if (!nueva) throw new DatosInvalidos("Esa persona no es del staff de la sede");
    // Una liquidación que se esté cargando termina antes, o ve la corrección.
    await bloquearLiquidacionesDe(tx, sedeId, de ? [de, datos.profesionalId] : [datos.profesionalId]);
    const congelado = item.precioEfectivo === null ? null
      : datos.profesionalId === item.profesionalId || esPack || item.sesionPack ? item.comisionPct?.toFixed(2) ?? null
      : await congelarComisiones(tx, organizacionId, sedeId, [{ servicioId: item.servicioId!, profesionalId: datos.profesionalId, precioLista: item.precioLista ? centavos(item.precioLista) : null }])
        .then(([c]) => c!.comisionPct === null ? null : porcentajeDecimal(c!.comisionPct));
    const liquidada = await tx.lineaLiquidacion.findFirst({ where: { organizacionId, ventaItemId: datos.ventaItemId, tipo: "COMISION", vigente: true, correccionId: actual.correccion?.id ?? null }, select: { liquidacion: { select: { estado: true } } } });
    if (esPack && liquidada) throw new DatosInvalidos("La comisión de este pack ya está en una liquidación: no se puede cambiar a quién le corresponde");
    if (actual.correccion) await tx.correccionProfesional.update({ where: { id: actual.correccion.id }, data: { vigente: false } });
    const { id } = await tx.correccionProfesional.create({
      data: { organizacionId, sedeId, ventaItemId: datos.ventaItemId, numero: item.correcciones.length + 1, deProfesionalId: de, aProfesionalId: datos.profesionalId, comisionPct: congelado, motivo: m.motivo, corregidaPorId: actorId },
      select: { id: true },
    });
    const nombres = { de: nombrePersona(actual.correccion?.aProfesional ?? item.profesional) || "Nadie", a: nombrePersona(nueva) };
    const liquidacion = liquidada?.liquidacion.estado ?? null;
    await auditar(tx, organizacionId, actorId, "venta.corregirProfesional", "Venta", ventaId, {
      correccionId: id, ventaItemId: datos.ventaItemId, servicio: item.servicio?.nombre ?? item.descripcion, ...nombres, deProfesionalId: de, aProfesionalId: datos.profesionalId,
      motivo: m.motivo, comisionPctAnterior: actual.comisionPct?.toFixed(2) ?? null, comisionPct: congelado, liquidacion,
    });
    return { id, ventaId, ...nombres, conComision: congelado !== null, liquidacion };
  }));
}

/**
 * Quién hizo cada servicio de una venta y lo que se corrigió. Lo ve quien ve la venta; `opciones` (el staff al que se
 * puede pasar) viene solo si puede corregir.
 */
export async function quienHizoVenta(db: Database, actorId: string, organizacionId: string, ventaId: string) {
  exigirIds(ventaId);
  const v = await db.venta.findFirst({
    where: { id: ventaId, organizacionId },
    select: { sedeId: true, estado: true, pack: { select: { servicioId: true } }, items: { where: { tipo: { in: ["SERVICIO", "PACK"] } }, orderBy: { posicion: "asc" }, select: { id: true, tipo: true, servicioId: true, descripcion: true, profesionalId: true, comisionPct: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } }, correcciones: conCorrecciones } } },
  });
  if (!v) throw new AccesoDenegado();
  await exigirSedeVenta(db, actorId, organizacionId, v.sedeId, "venta:leer");
  const puedeCorregir = v.estado !== "ANULADA" && v.items.length > 0 && await puedeEnSede(db, actorId, organizacionId, v.sedeId, "comision:configurar");
  const [usuarios, staff] = await Promise.all([
    db.usuario.findMany({ where: { id: { in: v.items.flatMap(i => i.correcciones.map(c => c.corregidaPorId)) } }, select: { id: true, nombre: true } }),
    puedeCorregir ? db.profesional.findMany({
      where: { organizacionId, sedes: { some: { sedeId: v.sedeId } } }, orderBy: [{ nombre: "asc" }, { apellido: "asc" }],
      select: { id: true, nombre: true, apellido: true, activo: true, atiendeTurnos: true, sedes: { where: { sedeId: v.sedeId }, select: { activo: true } }, servicios: { select: { servicioId: true } } },
    }) : [],
  ]);
  const quien = new Map(usuarios.map(u => [u.id, u.nombre]));
  return {
    puedeCorregir,
    servicios: v.items.map(i => {
      const a = asignacion(i);
      return {
        ventaItemId: i.id, servicio: i.servicio?.nombre ?? i.descripcion, profesionalId: a.profesionalId, profesional: nombrePersona(a.correccion?.aProfesional ?? i.profesional),
        /** La venta de un pack (doc 69): la persona es a quien le corresponde la comisión, no quien hizo un servicio. */
        esPack: i.tipo === "PACK",
        correcciones: i.correcciones.map(c => ({ id: c.id, de: nombrePersona(c.deProfesional) || "Nadie", a: nombrePersona(c.aProfesional), motivo: c.motivo, por: quien.get(c.corregidaPorId) ?? "—", en: c.createdAt })),
        opciones: staff.filter(p => p.id !== a.profesionalId).map(p => ({
          id: p.id, nombre: nombrePersona(p), enSede: p.activo && p.sedes.some(s => s.activo), habilitada: p.atiendeTurnos && p.servicios.some(s => s.servicioId === (i.servicioId ?? v.pack?.servicioId)),
        })),
      };
    }),
  };
}

export type OrigenCambio = "AL_COBRAR" | "QUITADO_Y_AGREGADO" | "CORRECCION";
type Auditado = { servicioId?: string; servicio?: string; descripcion?: string; profesionalId?: string; de?: string; a?: string; motivo?: string };
const lista = (datos: Prisma.JsonValue, clave: string) => {
  const x = datos && typeof datos === "object" && !Array.isArray(datos) ? datos[clave] : null;
  return (Array.isArray(x) ? x : []) as Auditado[];
};

/**
 * Todo lo que cambió quién hizo un servicio en la sede, por la fecha del cambio: lo que recepción cobró a nombre de
 * alguien distinto del turno (también quitando el servicio y agregándolo a otro nombre, que no pide motivo) y lo que
 * corrigió la administración después. `porPersona`: cuántos hizo cada usuario.
 */
export async function cambiosProfesionalSede(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; desde: string; hasta: string }) {
  exigirIds(filtro.sedeId);
  if (!await puedeEnSede(db, actorId, organizacionId, filtro.sedeId, "comision:configurar")) throw new AccesoDenegado();
  const p = validarPeriodo(filtro.desde, filtro.hasta);
  if ("error" in p) throw new DatosInvalidos(p.error);
  const { timezone } = await db.sede.findUniqueOrThrow({ where: { id: filtro.sedeId }, select: { timezone: true } });
  const createdAt = { gte: aUtc(p.desde, 0, timezone), lt: aUtc(diaSiguiente(p.hasta), 0, timezone) };
  const [registros, correcciones] = await Promise.all([
    db.auditLog.findMany({
      where: { organizacionId, createdAt, accion: "venta.registrar", OR: ["cambiosProfesional", "serviciosQuitados"].map(k => ({ datos: { path: [k], not: Prisma.AnyNull } })) },
      select: { entidadId: true, actorId: true, createdAt: true, datos: true },
    }),
    db.correccionProfesional.findMany({
      where: { organizacionId, sedeId: filtro.sedeId, createdAt },
      select: { createdAt: true, corregidaPorId: true, motivo: true, deProfesional: { select: { nombre: true, apellido: true } }, aProfesional: { select: { nombre: true, apellido: true } }, ventaItem: { select: { ventaId: true, descripcion: true, servicio: { select: { nombre: true } } } } },
    }),
  ]);
  const estados = new Map((await db.venta.findMany({ where: { organizacionId, sedeId: filtro.sedeId, id: { in: [...new Set([...registros.map(r => r.entidadId), ...correcciones.map(c => c.ventaItem.ventaId)])] } }, select: { id: true, estado: true } })).map(v => [v.id, v.estado]));
  // En las líneas quitadas y agregadas el nombre viene en la descripción («Semi · Ana Pérez»).
  const partes = (x: Auditado) => { const d = x.descripcion ?? "", n = d.lastIndexOf(" · "); return n < 0 ? [d, ""] : [d.slice(0, n), d.slice(n + 3)]; };
  const cambios = [
    ...registros.filter(r => estados.has(r.entidadId)).flatMap(r => {
      const base = { en: r.createdAt, ventaId: r.entidadId, porId: r.actorId };
      const agregados = lista(r.datos, "serviciosAgregados");
      return [
        // Al cambiar el precio la venta se rehace: el cambio ya figura en la venta original.
        ...lista(r.datos, "cambiosProfesional").filter(c => !c.motivo?.startsWith(MOTIVO_VENTA_REHECHA)).map(c => ({ ...base, origen: "AL_COBRAR" as OrigenCambio, servicio: c.servicio ?? "", de: c.de ?? "", a: c.a ?? "", motivo: c.motivo ?? null })),
        ...lista(r.datos, "serviciosQuitados").flatMap(q => {
          const n = agregados.findIndex(x => x.servicioId === q.servicioId && x.profesionalId !== q.profesionalId);
          if (n < 0) return [];
          const [nuevo] = agregados.splice(n, 1);
          return [{ ...base, origen: "QUITADO_Y_AGREGADO" as OrigenCambio, servicio: partes(q)[0]!, de: partes(q)[1]!, a: partes(nuevo!)[1]!, motivo: null as string | null }];
        }),
      ];
    }),
    ...correcciones.map(c => ({ en: c.createdAt, ventaId: c.ventaItem.ventaId, porId: c.corregidaPorId as string | null, origen: "CORRECCION" as OrigenCambio, servicio: c.ventaItem.servicio?.nombre ?? c.ventaItem.descripcion, de: nombrePersona(c.deProfesional) || "Nadie", a: nombrePersona(c.aProfesional), motivo: c.motivo as string | null })),
  ].sort((x, y) => y.en.getTime() - x.en.getTime());
  const usuarios = new Map((await db.usuario.findMany({ where: { id: { in: [...new Set(cambios.flatMap(c => c.porId ? [c.porId] : []))] } }, select: { id: true, nombre: true } })).map(u => [u.id, u.nombre]));
  const porPersona = new Map<string, { nombre: string; alCobrar: number; correcciones: number }>();
  for (const c of cambios) {
    const f = porPersona.get(c.porId ?? "") ?? { nombre: usuarios.get(c.porId ?? "") ?? "—", alCobrar: 0, correcciones: 0 };
    if (c.origen === "CORRECCION") f.correcciones++; else f.alCobrar++;
    porPersona.set(c.porId ?? "", f);
  }
  return {
    ...p,
    cambios: cambios.map(({ porId, ...c }) => ({ ...c, fecha: aLocal(c.en, timezone).fecha, ventaAnulada: estados.get(c.ventaId) === "ANULADA", por: usuarios.get(porId ?? "") ?? "—" })),
    porPersona: [...porPersona.values()].sort((x, y) => y.alCobrar + y.correcciones - x.alCobrar - x.correcciones || x.nombre.localeCompare(y.nombre, "es")),
  };
}

// L01 · Comisiones de las profesionales (doc 33). Reglas por profesional y servicio o categoría, lo que se
// congela en cada ítem de venta al cobrar, y las consultas del período: la de una profesional (la ve ella
// misma o la administración de sus sedes) y el resumen de una sede.
//
// Autorización en el repositorio, como el resto: la administración (`comision:leer`/`comision:configurar`)
// ve a las profesionales de las sedes de su alcance y solo las ventas de esas sedes; la profesional
// (`comision:propia`) ve las suyas en todas las sedes, por la ficha vinculada a su usuario.
import { AccesoDenegado, administraAccesoProfesional, cubreSede, tienePermiso, type PermisoComision } from "@nailnet/domain";
import type { Llavero } from "@nailnet/domain/secretos";
import { aLocal } from "@nailnet/domain/agenda";
import { MAX_REGLAS_PROFESIONAL, aPorcentajeComision, comisionServicio, desdePorcentajeDecimal, estadoComision, porcentajeAplicable, porcentajeDecimal, resumirComisiones, validarPeriodo, type ReglaComision, type ServicioRealizado } from "@nailnet/domain/comisiones";
import { aAjuste, precioDelMedio } from "@nailnet/domain/medios-pago";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, bloquearOrganizacion, exigirIds, mapaSedes, sedesConPermiso } from "./access.ts";
import { asignacion, conCorrecciones, leCorresponde, nombrePersona } from "./asignacion-venta.ts";
import { centavos } from "./caja.ts";
import { redondeoSede } from "./medios-pago.ts";
import { crearUsuarioEn, emitirInvitacionEn, otorgarRolEn, solicitarRestablecimientoEn, validarEmail } from "./usuarios.ts";

type Cliente = Database | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
const esUnico = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);
const nombreCompleto = (p: { nombre: string; apellido: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(" ");
/** La clienta para la profesional: nombre e inicial del apellido. */
const clientaCorta = (c: { nombre: string; apellido: string | null } | null | undefined, provisional: string | null | undefined) =>
  c ? `${c.nombre}${c.apellido ? ` ${c.apellido[0]}.` : ""}` : provisional ?? "Clienta sin ficha";

// ─── Alcance ──────────────────────────────────────────────────────────────────

type Alcance = {
  profesional: { id: string; nombre: string; apellido: string | null; usuarioId: string | null; activo: boolean };
  /** Sedes cuyas ventas se ven. null: todas (la propia profesional o el alcance de organización). */
  sedes: Set<string> | null;
  propia: boolean;
  configurable: boolean;
};

/**
 * Quién mira a qué profesional. Sin `profesionalId`: la ficha vinculada al usuario del actor (comision:propia).
 * Con `profesionalId`: la administración de alguna de sus sedes, o la propia profesional si es la suya.
 */
async function alcanceProfesional(db: Cliente, actorId: string, organizacionId: string, profesionalId: string | null, permiso: Extract<PermisoComision, "comision:leer" | "comision:configurar">): Promise<Alcance> {
  exigirIds(profesionalId);
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const propia = actor.some(a => tienePermiso(a, "comision:propia"))
    ? await db.profesional.findFirst({ where: { organizacionId, usuarioId: actorId }, select: { id: true, nombre: true, apellido: true, usuarioId: true, activo: true } })
    : null;
  if (propia && (!profesionalId || profesionalId === propia.id) && permiso === "comision:leer") return { profesional: propia, sedes: null, propia: true, configurable: false };
  if (!profesionalId) throw new AccesoDenegado();
  const prof = await db.profesional.findFirst({ where: { id: profesionalId, organizacionId }, select: { id: true, nombre: true, apellido: true, usuarioId: true, activo: true, sedes: { select: { sedeId: true } } } });
  if (!prof) throw new AccesoDenegado();
  const lectura = await sedesConPermiso(db, actorId, organizacionId, permiso);
  if (!lectura.organizacional && !prof.sedes.some(s => lectura.ids.has(s.sedeId))) throw new AccesoDenegado();
  const config = permiso === "comision:configurar" ? lectura : await sedesConPermiso(db, actorId, organizacionId, "comision:configurar");
  return {
    profesional: { id: prof.id, nombre: prof.nombre, apellido: prof.apellido, usuarioId: prof.usuarioId, activo: prof.activo },
    propia: false,
    sedes: lectura.organizacional ? null : lectura.ids,
    configurable: config.organizacional || prof.sedes.some(s => config.ids.has(s.sedeId)),
  };
}

// ─── Reglas ───────────────────────────────────────────────────────────────────

/** Reglas de una profesional, con lo necesario para editarlas: categorías con sus servicios. */
export async function obtenerReglasComision(db: Database, actorId: string, organizacionId: string, profesionalId: string) {
  const a = await alcanceProfesional(db, actorId, organizacionId, profesionalId, "comision:leer");
  const [reglas, categorias, habilitados] = await Promise.all([
    db.reglaComision.findMany({ where: { organizacionId, profesionalId: a.profesional.id }, select: { id: true, servicioId: true, categoriaId: true, porcentaje: true, servicio: { select: { nombre: true } }, categoria: { select: { nombre: true } } } }),
    db.categoriaServicio.findMany({ where: { organizacionId, activo: true }, orderBy: [{ orden: "asc" }, { nombre: "asc" }], select: { id: true, nombre: true, servicios: { where: { activo: true }, orderBy: { nombre: "asc" }, select: { id: true, nombre: true } } } }),
    db.profesionalServicio.findMany({ where: { organizacionId, profesionalId: a.profesional.id }, select: { servicioId: true } }),
  ]);
  const usuario = a.profesional.usuarioId && !a.propia ? await db.usuario.findUnique({ where: { id: a.profesional.usuarioId }, select: { id: true, email: true, passwordHash: true } }) : null;
  // Orden del catálogo: cada categoría seguida de sus servicios.
  const orden = new Map<string, number>();
  categorias.forEach((c, i) => { orden.set(c.id, i * 1000); c.servicios.forEach((s, j) => orden.set(s.id, i * 1000 + j + 1)); });
  return {
    profesional: { id: a.profesional.id, nombre: nombreCompleto(a.profesional) },
    editable: a.configurable,
    reglas: reglas.map(r => ({
      id: r.id, servicioId: r.servicioId, categoriaId: r.categoriaId,
      nombre: r.servicio?.nombre ?? r.categoria?.nombre ?? "",
      tipo: r.servicioId ? "servicio" as const : "categoria" as const,
      porcentaje: desdePorcentajeDecimal(r.porcentaje.toFixed(2)),
    })).sort((x, y) => (orden.get(x.servicioId ?? x.categoriaId ?? "") ?? 1e9) - (orden.get(y.servicioId ?? y.categoriaId ?? "") ?? 1e9)),
    categorias: categorias.map(c => ({ id: c.id, nombre: c.nombre, servicios: c.servicios })),
    serviciosHabilitados: habilitados.map(h => h.servicioId),
    // El usuario con que la profesional entra a ver sus comisiones (solo para la administración).
    usuario: usuario ? { id: usuario.id, email: usuario.email, activado: !!usuario.passwordHash } : null,
    // ¿Puede dar o quitar ese acceso y mandar la invitación? (master, o quien administra todas sus sedes)
    acceso: a.configurable && !a.propia && await puedeAccesoProfesional(db, actorId, organizacionId, a.profesional.id),
  };
}

/** «servicio:<id>» o «categoria:<id>», como lo manda el formulario. */
function objetivoDe(texto: string): { servicioId: string; categoriaId: null } | { servicioId: null; categoriaId: string } {
  const [tipo, id] = texto.split(":");
  if (!id) throw new DatosInvalidos("Elegí un servicio o una categoría");
  exigirIds(id);
  if (tipo === "servicio") return { servicioId: id, categoriaId: null };
  if (tipo === "categoria") return { servicioId: null, categoriaId: id };
  throw new DatosInvalidos("Elegí un servicio o una categoría");
}

/**
 * Agrega o actualiza la regla de una profesional para un servicio o una categoría. Lo ya vendido no cambia:
 * el porcentaje se congela en cada venta.
 */
export async function guardarReglaComision(db: Database, actorId: string, organizacionId: string, profesionalId: string, datos: { objetivo: string; porcentaje: string }) {
  const objetivo = objetivoDe(datos.objetivo);
  const porcentaje = aPorcentajeComision(datos.porcentaje);
  if (porcentaje === null) throw new DatosInvalidos("Porcentaje inválido: mayor a 0 y hasta 100, con hasta 2 decimales");
  try {
    return await db.$transaction(async tx => {
      const a = await alcanceProfesional(tx, actorId, organizacionId, profesionalId, "comision:configurar");
      if (!a.configurable) throw new AccesoDenegado();
      if (objetivo.servicioId && !await tx.servicio.count({ where: { id: objetivo.servicioId, organizacionId } })) throw new AccesoDenegado();
      if (objetivo.categoriaId && !await tx.categoriaServicio.count({ where: { id: objetivo.categoriaId, organizacionId } })) throw new AccesoDenegado();
      const previa = await tx.reglaComision.findFirst({ where: { organizacionId, profesionalId, ...objetivo }, select: { id: true } });
      if (!previa && await tx.reglaComision.count({ where: { organizacionId, profesionalId } }) >= MAX_REGLAS_PROFESIONAL) throw new DatosInvalidos(`Hasta ${MAX_REGLAS_PROFESIONAL} reglas por persona del staff`);
      const valor = porcentajeDecimal(porcentaje);
      const regla = previa
        ? await tx.reglaComision.update({ where: { id: previa.id }, data: { porcentaje: valor }, select: { id: true } })
        : await tx.reglaComision.create({ data: { organizacionId, profesionalId, ...objetivo, porcentaje: valor }, select: { id: true } });
      await auditar(tx, organizacionId, actorId, previa ? "comision.regla.editar" : "comision.regla.crear", "ReglaComision", regla.id, { profesionalId, ...objetivo, porcentaje: valor });
      return { id: regla.id, nueva: !previa };
    });
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos("Esa regla ya existe: recargá la página");
    throw e;
  }
}

export async function eliminarReglaComision(db: Database, actorId: string, organizacionId: string, reglaId: string) {
  exigirIds(reglaId);
  await db.$transaction(async tx => {
    const regla = await tx.reglaComision.findFirst({ where: { id: reglaId, organizacionId }, select: { profesionalId: true, servicioId: true, categoriaId: true } });
    if (!regla) throw new AccesoDenegado();
    const a = await alcanceProfesional(tx, actorId, organizacionId, regla.profesionalId, "comision:configurar");
    if (!a.configurable) throw new AccesoDenegado();
    await tx.reglaComision.delete({ where: { id: reglaId } });
    await auditar(tx, organizacionId, actorId, "comision.regla.eliminar", "ReglaComision", reglaId, regla);
  });
}

/**
 * Reemplaza todas las reglas de la profesional de una vez (reunión con Sicurella, 2026-12-02: la tabla por
 * categoría de su ficha guarda servicios y comisiones juntos). Un objetivo repetido o un porcentaje inválido
 * rechazan todo; lo ya vendido no cambia porque el porcentaje se congela en cada venta.
 *
 * `vistos` son los objetivos que mostraba la pantalla (doc 59): las reglas de los demás (un servicio inactivo o de
 * otra sede) quedan como estaban. Sin el dato, se reemplazan todas.
 */
export async function reemplazarReglasComision(db: Database, actorId: string, organizacionId: string, profesionalId: string, reglas: { objetivo: string; porcentaje: string }[], vistos?: string[]) {
  if (reglas.length > MAX_REGLAS_PROFESIONAL) throw new DatosInvalidos(`Hasta ${MAX_REGLAS_PROFESIONAL} reglas por persona del staff`);
  const nuevas = reglas.map(r => {
    const porcentaje = aPorcentajeComision(r.porcentaje);
    if (porcentaje === null) throw new DatosInvalidos("Porcentaje inválido: mayor a 0 y hasta 100, con hasta 2 decimales");
    return { ...objetivoDe(r.objetivo), porcentaje: porcentajeDecimal(porcentaje) };
  });
  if (new Set(nuevas.map(n => n.servicioId ?? n.categoriaId)).size !== nuevas.length) throw new DatosInvalidos("Hay una comisión repetida");
  const alcance = vistos && [...vistos.map(objetivoDe), ...nuevas];
  await db.$transaction(async tx => {
    const a = await alcanceProfesional(tx, actorId, organizacionId, profesionalId, "comision:configurar");
    if (!a.configurable) throw new AccesoDenegado();
    const servicios = nuevas.flatMap(n => (n.servicioId ? [n.servicioId] : [])), categorias = nuevas.flatMap(n => (n.categoriaId ? [n.categoriaId] : []));
    if (await tx.servicio.count({ where: { organizacionId, id: { in: servicios } } }) !== servicios.length) throw new AccesoDenegado();
    if (await tx.categoriaServicio.count({ where: { organizacionId, id: { in: categorias } } }) !== categorias.length) throw new AccesoDenegado();
    await tx.reglaComision.deleteMany({ where: { organizacionId, profesionalId, ...(alcance ? { OR: [
      { servicioId: { in: alcance.flatMap(x => x.servicioId ?? []) } }, { categoriaId: { in: alcance.flatMap(x => x.categoriaId ?? []) } },
    ] } : {}) } });
    if (await tx.reglaComision.count({ where: { organizacionId, profesionalId } }) + nuevas.length > MAX_REGLAS_PROFESIONAL) throw new DatosInvalidos(`Hasta ${MAX_REGLAS_PROFESIONAL} reglas por persona del staff`);
    await tx.reglaComision.createMany({ data: nuevas.map(n => ({ organizacionId, profesionalId, ...n })) });
    await auditar(tx, organizacionId, actorId, "comision.reglas.reemplazar", "Profesional", profesionalId, { reglas: nuevas.map(n => ({ ...n, porcentaje: n.porcentaje.toString() })) });
  });
}

// ─── Lo que se congela al vender ──────────────────────────────────────────────

export type LineaComisionable = { servicioId: string; profesionalId: string; precioLista: bigint | null };
export type Congelado = { precioEfectivo: bigint | null; comisionPct: bigint | null };

/**
 * Base y porcentaje de cada servicio de una venta, en la transacción que la registra (quien llama ya
 * autorizó). Base: el precio en efectivo del servicio en la sede ahora (precio fijo del medio de efectivo
 * o la lista de la sede con su ajuste y redondeo); si el servicio no tiene lista en la sede, el precio
 * propuesto de la línea con el mismo ajuste. Porcentaje: la regla de la profesional para el servicio o su
 * categoría. Un bonificado (precio 0 para la clienta) guarda igual la base y el porcentaje: quien lo
 * hizo cobra su comisión normal (2026-12-22).
 */
export async function congelarComisiones(tx: Tx, organizacionId: string, sedeId: string, lineas: readonly LineaComisionable[]): Promise<Congelado[]> {
  if (!lineas.length) return [];
  const servicioIds = [...new Set(lineas.map(l => l.servicioId))];
  const profesionalIds = [...new Set(lineas.map(l => l.profesionalId))];
  // El medio de efectivo de la sede: el primero habilitado; si están todos deshabilitados, el primero.
  const efectivo = await tx.medioPagoSede.findFirst({ where: { organizacionId, sedeId, tipo: "EFECTIVO" }, orderBy: [{ habilitado: "desc" }, { orden: "asc" }, { createdAt: "asc" }], select: { id: true, ajustePct: true } });
  const [redondeo, servicios, reglas] = await Promise.all([
    redondeoSede(tx, organizacionId, sedeId),
    tx.servicio.findMany({
      where: { organizacionId, id: { in: servicioIds } },
      select: { id: true, categoriaId: true, sedes: { where: { sedeId }, select: { precio: true, preciosMedio: { where: { medioPagoId: efectivo?.id ?? sedeId }, select: { precio: true } } } } },
    }),
    tx.reglaComision.findMany({ where: { organizacionId, profesionalId: { in: profesionalIds } }, select: { profesionalId: true, servicioId: true, categoriaId: true, porcentaje: true } }),
  ]);
  const ajuste = efectivo ? aAjuste(efectivo.ajustePct.toFixed(2)) ?? 0n : 0n;
  const porServicio = new Map(servicios.map(s => [s.id, s]));
  const reglasDe = new Map<string, ReglaComision[]>();
  for (const r of reglas) {
    const lista = reglasDe.get(r.profesionalId) ?? [];
    lista.push({ servicioId: r.servicioId, categoriaId: r.categoriaId, porcentaje: desdePorcentajeDecimal(r.porcentaje.toFixed(2)) });
    reglasDe.set(r.profesionalId, lista);
  }
  return lineas.map(l => {
    const s = porServicio.get(l.servicioId);
    const enSede = s?.sedes[0];
    const lista = enSede?.precio ? centavos(enSede.precio) : l.precioLista;
    const fijo = enSede?.preciosMedio[0] ? centavos(enSede.preciosMedio[0].precio) : null;
    const precioEfectivo = lista === null && fijo === null ? null : precioDelMedio(lista ?? 0n, ajuste, redondeo, fijo);
    return { precioEfectivo, comisionPct: porcentajeAplicable(reglasDe.get(l.profesionalId) ?? [], l.servicioId, s?.categoriaId ?? null) };
  });
}

// ─── Consultas del período ────────────────────────────────────────────────────

/**
 * Servicios de ventas no anuladas del período, a nombre de quien los hizo (con las correcciones, doc 57), y las ventas
 * de packs que le corresponden a alguien (doc 69).
 */
async function itemsDelPeriodo(db: Cliente, organizacionId: string, filtro: { profesionalIds?: string[]; sedes: Set<string> | null; desde: string; hasta: string }) {
  const items = await db.ventaItem.findMany({
    where: {
      organizacionId, tipo: { in: ["SERVICIO", "PACK"] },
      ...filtro.profesionalIds ? leCorresponde(filtro.profesionalIds) : {},
      venta: { estado: { in: ["PENDIENTE", "COMPLETADA"] }, fecha: { gte: fechaDb(filtro.desde), lte: fechaDb(filtro.hasta) }, ...filtro.sedes ? { sedeId: { in: [...filtro.sedes] } } : {} },
    },
    orderBy: [{ venta: { fecha: "desc" } }, { venta: { createdAt: "desc" } }, { posicion: "asc" }],
    select: {
      id: true, tipo: true, descripcion: true, profesionalId: true, precioEfectivo: true, comisionPct: true, bonificado: true, motivoBonificacion: true,
      servicio: { select: { nombre: true } }, bonificaA: { select: { nombre: true, apellido: true } }, correcciones: conCorrecciones,
      venta: { select: { id: true, fecha: true, estado: true, sede: { select: { nombre: true } }, reserva: { select: { clienteProvisional: true, cliente: { select: { nombre: true, apellido: true } } } }, pack: { select: { cliente: { select: { nombre: true, apellido: true } } } } } },
    },
  });
  return items.map(i => ({ ...i, ...asignacion(i) })).filter(i => i.profesionalId);
}

const DIA_MS = 86_400_000;

/**
 * Las correcciones (doc 57) que le sumaron o le sacaron un servicio a la persona, si la venta o la corrección son del
 * período: quien lo perdió ya no lo ve entre los suyos y tiene que saber por qué.
 */
async function correccionesDe(db: Cliente, organizacionId: string, filtro: { profesionalId: string; sedes: Set<string> | null; desde: string; hasta: string }) {
  const filas = await db.correccionProfesional.findMany({
    where: {
      organizacionId, ...filtro.sedes ? { sedeId: { in: [...filtro.sedes] } } : {},
      AND: [
        { OR: [{ deProfesionalId: filtro.profesionalId }, { aProfesionalId: filtro.profesionalId }] },
        // Un día de margen: la fecha local de la corrección se compara abajo, con la zona de la sede.
        { OR: [{ createdAt: { gte: new Date(fechaDb(filtro.desde).getTime() - DIA_MS), lte: new Date(fechaDb(filtro.hasta).getTime() + 2 * DIA_MS) } }, { ventaItem: { venta: { fecha: { gte: fechaDb(filtro.desde), lte: fechaDb(filtro.hasta) } } } }] },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { numero: "desc" }], take: 200,
    select: {
      id: true, createdAt: true, motivo: true, aProfesionalId: true, deProfesional: { select: { nombre: true, apellido: true } }, aProfesional: { select: { nombre: true, apellido: true } }, sede: { select: { nombre: true, timezone: true } },
      ventaItem: { select: { descripcion: true, servicio: { select: { nombre: true } }, venta: { select: { id: true, fecha: true, reserva: { select: { clienteProvisional: true, cliente: { select: { nombre: true, apellido: true } } } }, pack: { select: { cliente: { select: { nombre: true, apellido: true } } } } } } } },
    },
  });
  const dentro = (f: string) => f >= filtro.desde && f <= filtro.hasta;
  return filas.map(c => ({
    id: c.id, corregidaEl: aLocal(c.createdAt, c.sede.timezone).fecha, fecha: fechaTexto(c.ventaItem.venta.fecha), sede: c.sede.nombre, ventaId: c.ventaItem.venta.id,
    servicio: c.ventaItem.servicio?.nombre ?? c.ventaItem.descripcion, clienta: clientaCorta(c.ventaItem.venta.reserva?.cliente ?? c.ventaItem.venta.pack?.cliente, c.ventaItem.venta.reserva?.clienteProvisional),
    /** true: el servicio pasó a ser suyo; false: pasó a otra persona. */
    suma: c.aProfesionalId === filtro.profesionalId, de: nombrePersona(c.deProfesional) || "Nadie", a: nombrePersona(c.aProfesional), motivo: c.motivo,
  })).filter(c => dentro(c.fecha) || dentro(c.corregidaEl));
}

const comoRealizado = (i: { tipo: string; precioEfectivo: Prisma.Decimal | null; comisionPct: Prisma.Decimal | null; bonificado: boolean; venta: { estado: string } }): ServicioRealizado => ({
  estadoVenta: i.venta.estado as "PENDIENTE" | "COMPLETADA",
  bonificado: i.bonificado, ventaPack: i.tipo === "PACK",
  base: i.precioEfectivo === null ? null : centavos(i.precioEfectivo),
  porcentaje: i.comisionPct === null ? null : desdePorcentajeDecimal(i.comisionPct.toFixed(2)),
});

function periodo(desde: string, hasta: string) {
  const p = validarPeriodo(desde, hasta);
  if ("error" in p) throw new DatosInvalidos(p.error);
  return p;
}

/**
 * Comisiones de una profesional en un período (fechas locales de la venta, ambas incluidas). Sin
 * `profesionalId`, las del actor (la profesional que entró con su usuario). Las ventas anuladas no
 * cuentan; las pendientes de cobro se muestran aparte.
 */
export async function comisionesProfesional(db: Database, actorId: string, organizacionId: string, filtro: { profesionalId?: string | null; desde: string; hasta: string }) {
  const { desde, hasta } = periodo(filtro.desde, filtro.hasta);
  const a = await alcanceProfesional(db, actorId, organizacionId, filtro.profesionalId ?? null, "comision:leer");
  const [items, correcciones] = await Promise.all([
    itemsDelPeriodo(db, organizacionId, { profesionalIds: [a.profesional.id], sedes: a.sedes, desde, hasta }),
    correccionesDe(db, organizacionId, { profesionalId: a.profesional.id, sedes: a.sedes, desde, hasta }),
  ]);
  const realizados = items.map(comoRealizado);
  // Doc 42: la liquidación vigente de cada servicio. Lo que ya se pagó en una liquidación no se vuelve a «cobrar».
  const lineas = items.length ? await db.lineaLiquidacion.findMany({
    where: { organizacionId, tipo: "COMISION", vigente: true, ventaItemId: { in: items.map(i => i.id) } },
    select: { ventaItemId: true, correccionId: true, liquidacion: { select: { estado: true } } },
  }) : [];
  // Solo la liquidación de quien lo tiene hoy: si se corrigió, la anterior es de otra persona.
  const vigente = new Map(items.map(i => [i.id, i.correccion?.id ?? null]));
  const liquidacionDe = new Map(lineas.filter(l => l.correccionId === vigente.get(l.ventaItemId!)).map(l => [l.ventaItemId!, l.liquidacion.estado]));
  const resumen = resumirComisiones(realizados);
  const pagado = { servicios: 0, comision: 0n };
  items.forEach((i, n) => {
    const r = realizados[n]!;
    if (liquidacionDe.get(i.id) === "PAGADA" && estadoComision(r) === "A_COBRAR") { pagado.servicios++; pagado.comision += comisionServicio(r); }
  });
  return {
    profesional: { id: a.profesional.id, nombre: nombreCompleto(a.profesional) },
    propia: a.propia, desde, hasta,
    // `porCobrar`: lo ya cobrado a la clienta que todavía no se le pagó a la persona (sin liquidar o en una liquidación sin pagar).
    resumen: { ...resumen, pagado, porCobrar: { servicios: resumen.aCobrar.servicios - pagado.servicios, comision: resumen.aCobrar.comision - pagado.comision } },
    servicios: items.map((i, n) => {
      const r = realizados[n]!;
      return {
        liquidacion: liquidacionDe.get(i.id) ?? null,
        id: i.id,
        // El detalle de la venta es de la administración; la profesional no lo abre.
        ventaId: a.propia ? null : i.venta.id,
        fecha: fechaTexto(i.venta.fecha), sede: i.venta.sede.nombre, servicio: i.servicio?.nombre ?? i.descripcion,
        clienta: clientaCorta(i.venta.reserva?.cliente ?? i.venta.pack?.cliente, i.venta.reserva?.clienteProvisional),
        estado: estadoComision(r), base: r.base, porcentaje: r.porcentaje, comision: comisionServicio(r),
        bonificado: i.bonificado, motivo: i.motivoBonificacion, trabajoDe: i.bonificaA ? nombreCompleto(i.bonificaA) : null,
      };
    }),
    // El detalle de la venta es de la administración.
    correcciones: correcciones.map(c => ({ ...c, ventaId: a.propia ? null : c.ventaId })),
  };
}

/** Resumen de una sede: por profesional, servicios hechos, a cobrar, pendientes y bonificados. */
export async function resumenComisionesSede(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; desde: string; hasta: string }) {
  exigirIds(filtro.sedeId);
  const { desde, hasta } = periodo(filtro.desde, filtro.hasta);
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const franquiciadoDe = await mapaSedes(db, organizacionId);
  if (!actor.some(a => tienePermiso(a, "comision:leer") && cubreSede(a, filtro.sedeId, franquiciadoDe))) throw new AccesoDenegado();
  const [items, conReglas] = await Promise.all([
    itemsDelPeriodo(db, organizacionId, { sedes: new Set([filtro.sedeId]), desde, hasta }),
    // Quienes van a comisión o tienen modalidad de pago en la sede (doc 42) aparecen aunque no hayan hecho servicios.
    db.profesional.findMany({ where: { organizacionId, activo: true, sedes: { some: { sedeId: filtro.sedeId, activo: true } }, OR: [{ reglasComision: { some: {} } }, { modalidadesPago: { some: { sedeId: filtro.sedeId } } }] }, select: { id: true } }),
  ]);
  const ids = [...new Set([...items.map(i => i.profesionalId!), ...conReglas.map(p => p.id)])];
  const profesionales = await db.profesional.findMany({ where: { organizacionId, id: { in: ids } }, select: { id: true, nombre: true, apellido: true, usuarioId: true, _count: { select: { reglasComision: true, modalidadesPago: { where: { sedeId: filtro.sedeId } } } } } });
  const filas = profesionales.map(p => ({
    id: p.id, nombre: nombreCompleto(p), conUsuario: !!p.usuarioId, reglas: p._count.reglasComision, conModalidad: p._count.modalidadesPago > 0,
    resumen: resumirComisiones(items.filter(i => i.profesionalId === p.id).map(comoRealizado)),
  })).sort((x, y) => x.resumen.aCobrar.comision === y.resumen.aCobrar.comision ? x.nombre.localeCompare(y.nombre, "es") : y.resumen.aCobrar.comision > x.resumen.aCobrar.comision ? 1 : -1);
  const total = filas.reduce((s, f) => ({ aCobrar: s.aCobrar + f.resumen.aCobrar.comision, pendiente: s.pendiente + f.resumen.pendientes.comision, bonificados: s.bonificados + f.resumen.bonificados }), { aCobrar: 0n, pendiente: 0n, bonificados: 0 });
  return { desde, hasta, profesionales: filas, total };
}

// ─── Usuario de la profesional ────────────────────────────────────────────────

/**
 * Vincula la ficha de la profesional con un usuario para que vea sus comisiones. Si el email no está en la
 * organización, se crea el usuario con el rol Profesional; si está, se le agrega ese rol si no lo tiene.
 * Dar el rol Profesional sigue la regla de delegación de roles (hoy, solo el master). La invitación para
 * que elija su contraseña se genera después desde su ficha de usuario.
 */
const ROL_PROFESIONAL = { rol: "PROFESIONAL" as const, alcance: "PROPIO" as const, franquiciadoId: null, sedeId: null };
const SIN_ACCESO_PROFESIONAL = "Solo quien administra todas las sedes de esta persona del staff (o el master) puede dar o quitar su acceso";

/**
 * Quien da o quita el acceso de una profesional (decisión del usuario del 2026-12-05): el master, o el franquiciado
 * y la administración de sede que cubren todas sus sedes. Bloquea la organización, como los cambios de roles.
 */
async function exigirAccesoProfesional(tx: Tx, actorId: string, organizacionId: string, profesionalId: string) {
  await bloquearOrganizacion(tx, organizacionId);
  const a = await alcanceProfesional(tx, actorId, organizacionId, profesionalId, "comision:configurar");
  if (!a.configurable) throw new AccesoDenegado();
  const [actor, franquiciadoDe, sedes] = await Promise.all([
    asignacionesActor(tx, actorId, organizacionId), mapaSedes(tx, organizacionId),
    tx.profesionalSede.findMany({ where: { organizacionId, profesionalId, activo: true }, select: { sedeId: true } }),
  ]);
  if (!administraAccesoProfesional(actor, sedes.map(s => s.sedeId), franquiciadoDe)) throw new DatosInvalidos(SIN_ACCESO_PROFESIONAL);
  return a;
}

/** ¿El actor administra el acceso de la profesional? (para mostrar u ocultar los controles) */
async function puedeAccesoProfesional(db: Cliente, actorId: string, organizacionId: string, profesionalId: string) {
  const [actor, franquiciadoDe, sedes] = await Promise.all([
    asignacionesActor(db, actorId, organizacionId), mapaSedes(db, organizacionId),
    db.profesionalSede.findMany({ where: { organizacionId, profesionalId, activo: true }, select: { sedeId: true } }),
  ]);
  return administraAccesoProfesional(actor, sedes.map(s => s.sedeId), franquiciadoDe);
}

/**
 * Vincula la ficha de la profesional con un usuario para que vea sus comisiones. Si el email no está en la
 * organización, se crea el usuario con el rol Profesional; si está, se le agrega ese rol si no lo tiene. Todo en
 * una transacción. La invitación para que elija su contraseña se manda después (`invitarProfesional`).
 */
export async function vincularUsuarioProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string, email: string) {
  const correo = validarEmail(email);
  exigirIds(profesionalId);
  try {
    return await db.$transaction(async tx => {
      const a = await exigirAccesoProfesional(tx, actorId, organizacionId, profesionalId);
      const existente = await tx.usuario.findUnique({ where: { email: correo }, select: { id: true, membresias: { where: { organizacionId }, select: { asignaciones: { select: { rol: true } } } } } });
      let usuarioId: string;
      if (existente?.membresias.length) {
        usuarioId = existente.id;
        const otra = await tx.profesional.findFirst({ where: { organizacionId, usuarioId, id: { not: profesionalId } }, select: { nombre: true, apellido: true } });
        if (otra) throw new DatosInvalidos(`Ese usuario ya está vinculado a ${nombreCompleto(otra)}`);
        if (!existente.membresias[0]!.asignaciones.some(x => x.rol === "PROFESIONAL")) await otorgarRolEn(tx, actorId, organizacionId, usuarioId, ROL_PROFESIONAL);
      } else {
        usuarioId = (await crearUsuarioEn(tx, actorId, organizacionId, { email: correo, nombre: nombreCompleto(a.profesional), asignacion: ROL_PROFESIONAL })).usuarioId;
      }
      await tx.profesional.update({ where: { id: profesionalId }, data: { usuarioId } });
      await auditar(tx, organizacionId, actorId, "profesional.vincular_usuario", "Profesional", profesionalId, { usuarioId });
      return { usuarioId };
    });
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos("Ese usuario ya está vinculado a otra persona del staff");
    throw e;
  }
}

/**
 * Manda la invitación (enlace para elegir la contraseña) al usuario vinculado a la profesional. Solo si ese usuario
 * no tiene otros roles en la organización: una cuenta con más permisos se invita desde Usuarios. Con `envio` el
 * enlace va solo a su email; sin él (envío apagado, desarrollo) vuelve el token para mostrarlo una vez.
 */
export async function invitarProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string, envio?: { enlace: (token: string) => string; llavero: Llavero }) {
  exigirIds(profesionalId);
  return db.$transaction(async tx => {
    const a = await exigirAccesoProfesional(tx, actorId, organizacionId, profesionalId);
    if (!a.profesional.usuarioId) throw new DatosInvalidos("Todavía no tiene acceso: dáselo con su email");
    const roles = await tx.asignacionRol.findMany({ where: { organizacionId, usuarioId: a.profesional.usuarioId }, select: { rol: true } });
    if (roles.some(r => r.rol !== "PROFESIONAL")) throw new DatosInvalidos("Ese usuario tiene otros roles: la invitación se genera desde Usuarios");
    return emitirInvitacionEn(tx, actorId, organizacionId, a.profesional.usuarioId, envio);
  });
}

/**
 * Restablece la contraseña de una profesional que ya activó su cuenta (decisión del usuario del 2026-12-15): quien
 * le da el acceso también puede mandarle el enlace, sin depender del master. Mismas reglas que en Usuarios: el
 * enlace va solo a su email (quien lo pide nunca lo ve), su contraseña actual sigue valiendo hasta que elija otra y
 * comparte el límite de pedidos con «Recuperar acceso». Como la invitación, solo si su único rol es Profesional.
 * Sin `envio` (desarrollo sin llavero) devuelve el token para la consola del servidor.
 */
export async function restablecerProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string, envio?: { enlace: (token: string) => string; llavero: Llavero }) {
  exigirIds(profesionalId);
  return db.$transaction(async tx => {
    const a = await exigirAccesoProfesional(tx, actorId, organizacionId, profesionalId);
    if (!a.profesional.usuarioId) throw new DatosInvalidos("Todavía no tiene acceso: dáselo con su email");
    const roles = await tx.asignacionRol.findMany({ where: { organizacionId, usuarioId: a.profesional.usuarioId }, select: { rol: true } });
    if (roles.some(r => r.rol !== "PROFESIONAL")) throw new DatosInvalidos("Ese usuario tiene otros roles: la contraseña se restablece desde Usuarios");
    return solicitarRestablecimientoEn(tx, actorId, organizacionId, a.profesional.usuarioId, envio);
  });
}

/**
 * Quita el acceso: desvincula la ficha y le revoca el rol Profesional al usuario (si tiene otros roles, los
 * conserva). El usuario no se borra.
 */
export async function desvincularUsuarioProfesional(db: Database, actorId: string, organizacionId: string, profesionalId: string) {
  exigirIds(profesionalId);
  await db.$transaction(async tx => {
    const a = await exigirAccesoProfesional(tx, actorId, organizacionId, profesionalId);
    const usuarioId = a.profesional.usuarioId;
    await tx.profesional.update({ where: { id: profesionalId }, data: { usuarioId: null } });
    if (usuarioId) {
      const roles = await tx.asignacionRol.findMany({ where: { organizacionId, usuarioId, rol: "PROFESIONAL" }, select: { id: true } });
      for (const r of roles) {
        await tx.asignacionRol.delete({ where: { id: r.id } });
        await auditar(tx, organizacionId, actorId, "rol.revocar", "AsignacionRol", r.id, { usuarioId, rol: "PROFESIONAL", sedeId: null, franquiciadoId: null });
      }
    }
    await auditar(tx, organizacionId, actorId, "profesional.desvincular_usuario", "Profesional", profesionalId, { usuarioId });
  });
}

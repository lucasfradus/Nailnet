import { AccesoDenegado, cubreSede, tienePermiso, type Permiso } from "@nailnet/domain";
import { aCentavos, esUniverso, importe, servicioEfectivo, validarBuffer, validarDuracion, validarSena, type Sena, type TipoSena, type Universo } from "@nailnet/domain/catalogo";
import { aAjuste, gruposPrecioFijo, precioConAjuste, textoAjuste } from "@nailnet/domain/medios-pago";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, bloquearOrganizacion, exigirIds, mapaSedes } from "./access.ts";
import { borrarImagenHuerfana, insertarImagen, procesarImagen } from "./imagenes.ts";
import { redondeoSede } from "./medios-pago.ts";

type Tx = Prisma.TransactionClient;
const TIPOS_SENA: readonly TipoSena[] = ["NINGUNA", "FIJA", "PORCENTAJE"];

function nombreValido(nombre: string, max = 120) {
  const n = nombre.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!n || n.length > max) throw new DatosInvalidos(`Nombre inválido: entre 1 y ${max} caracteres`);
  return n;
}
function unico(e: unknown, mensaje: string): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new DatosInvalidos(mensaje);
  throw e;
}
async function exigirOrganizacional(tx: Tx | Database, actorId: string, organizacionId: string, permiso: Permiso) {
  const actor = await asignacionesActor(tx, actorId, organizacionId);
  if (!actor.some(a => tienePermiso(a, permiso))) throw new AccesoDenegado();
}
async function exigirSede(db: Tx | Database, actorId: string, organizacionId: string, sedeId: string, permiso: Permiso) {
  exigirIds(sedeId);
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const franquiciadoDe = await mapaSedes(db, organizacionId);
  if (!actor.some(a => tienePermiso(a, permiso) && cubreSede(a, sedeId, franquiciadoDe))) throw new AccesoDenegado();
}

/** Sena desde columnas: Decimal → cadena exacta con 2 decimales (porcentaje sin decimales). */
function senaDe(tipo: TipoSena | null, valor: Prisma.Decimal | null): Sena {
  if (!tipo) return null;
  return { tipo, valor: valor === null ? null : tipo === "PORCENTAJE" ? valor.toFixed(0) : valor.toFixed(2) };
}
function senaAColumnas(sena: Sena) {
  if (sena && !TIPOS_SENA.includes(sena.tipo)) throw new DatosInvalidos("Tipo de seña inválido");
  const valor = sena?.valor ? (sena.tipo === "FIJA" ? importe(aCentavos(sena.valor) ?? -1n) : sena.valor.trim()) : null;
  return { senaTipo: sena?.tipo ?? null, senaValor: valor };
}

// ─── Catálogo global (solo master: propuesta D12) ─────────────────────────────

export async function listarCatalogo(db: Database, actorId: string, organizacionId: string) {
  await exigirOrganizacional(db, actorId, organizacionId, "sede:leer");
  const [categorias, skills, tiposRecurso, claves] = await Promise.all([
    db.categoriaServicio.findMany({
      where: { organizacionId }, orderBy: [{ orden: "asc" }, { nombre: "asc" }],
      include: { servicios: { orderBy: { nombre: "asc" }, include: { skills: { select: { skillId: true } }, recursos: { select: { tipoRecursoId: true, cantidad: true } }, consentimientos: { select: { clave: true } } } } },
    }),
    db.skill.findMany({ where: { organizacionId }, orderBy: { nombre: "asc" }, include: { servicios: { select: { servicioId: true } }, _count: { select: { profesionales: true } } } }),
    db.tipoRecurso.findMany({ where: { organizacionId }, orderBy: { nombre: "asc" }, include: { requisitos: { select: { servicioId: true, cantidad: true } }, _count: { select: { recursos: true } } } }),
    db.consentimientoVersion.findMany({ where: { organizacionId, tipo: "PRACTICA" }, distinct: ["clave"], select: { clave: true, titulo: true }, orderBy: [{ clave: "asc" }, { version: "desc" }] }),
  ]);
  const pares = await paresSimultaneos(db, organizacionId);
  return {
    categorias: categorias.map(c => ({ ...c, servicios: c.servicios.map(s => ({ ...s, sena: senaDe(s.senaTipo, s.senaValor), senaValor: undefined, senaTipo: undefined, simultaneos: [...(pares.get(s.id) ?? [])] })) })),
    skills, tiposRecurso, consentimientos: claves,
  };
}

/**
 * Alta (sin id) o edición. El orden define cómo se listan las categorías (menor primero). El universo
 * (doc 31) dice en qué tablero de recepción aparecen sus servicios: sin indicarlo, una categoría nueva
 * nace en Manos y pies y una existente conserva el suyo.
 */
export async function guardarCategoria(db: Database, actorId: string, organizacionId: string, datos: { nombre: string; orden?: number; universo?: Universo | null }, categoriaId?: string) {
  exigirIds(categoriaId);
  if (datos.universo != null && !esUniverso(datos.universo)) throw new DatosInvalidos("Elegí el universo de la categoría: Manos y pies o Tratamientos");
  const data = { nombre: nombreValido(datos.nombre, 60), orden: Math.trunc(datos.orden ?? 0) || 0, ...(datos.universo ? { universo: datos.universo } : {}) };
  if (Math.abs(data.orden) > 9999) throw new DatosInvalidos("El orden va de -9999 a 9999");
  try {
    return await db.$transaction(async tx => {
      await exigirOrganizacional(tx, actorId, organizacionId, "catalogo:administrar");
      if (categoriaId && !await tx.categoriaServicio.count({ where: { id: categoriaId, organizacionId } })) throw new AccesoDenegado();
      const c = categoriaId
        ? await tx.categoriaServicio.update({ where: { id: categoriaId }, data, select: { id: true } })
        : await tx.categoriaServicio.create({ data: { organizacionId, ...data }, select: { id: true } });
      await auditar(tx, organizacionId, actorId, categoriaId ? "catalogo.categoria.editar" : "catalogo.categoria", "CategoriaServicio", c.id, data);
      return c;
    });
  } catch (e) { unico(e, "Ya existe una categoría con ese nombre"); }
}
export const crearCategoria = (db: Database, actorId: string, organizacionId: string, nombre: string, orden = 0, universo?: Universo) => guardarCategoria(db, actorId, organizacionId, { nombre, orden, universo });

/** Alta o edición. servicioIds reemplaza el conjunto de servicios que exigen esta habilidad. */
export async function guardarSkill(db: Database, actorId: string, organizacionId: string, datos: { nombre: string; servicioIds?: string[] }, skillId?: string) {
  const servicioIds = [...new Set(datos.servicioIds ?? [])];
  exigirIds(skillId, ...servicioIds);
  const nombre = nombreValido(datos.nombre, 60);
  try {
    return await db.$transaction(async tx => {
      await exigirOrganizacional(tx, actorId, organizacionId, "catalogo:administrar");
      if (skillId && !await tx.skill.count({ where: { id: skillId, organizacionId } })) throw new AccesoDenegado();
      const s = skillId
        ? await tx.skill.update({ where: { id: skillId }, data: { nombre }, select: { id: true } })
        : await tx.skill.create({ data: { organizacionId, nombre }, select: { id: true } });
      if (datos.servicioIds) {
        // La FK compuesta (organización, servicio) rechaza servicios de otra organización.
        await tx.servicioSkill.deleteMany({ where: { skillId: s.id } });
        await tx.servicioSkill.createMany({ data: servicioIds.map(servicioId => ({ organizacionId, servicioId, skillId: s.id })) });
      }
      await auditar(tx, organizacionId, actorId, skillId ? "catalogo.skill.editar" : "catalogo.skill", "Skill", s.id, { nombre, servicioIds });
      return s;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new AccesoDenegado();
    unico(e, "Ya existe una habilidad con ese nombre");
  }
}
export const crearSkill = (db: Database, actorId: string, organizacionId: string, nombre: string) => guardarSkill(db, actorId, organizacionId, { nombre });

/** Alta o edición. servicios reemplaza qué servicios ocupan este tipo y cuántas unidades (1 a 10). */
export async function guardarTipoRecurso(db: Database, actorId: string, organizacionId: string, datos: { nombre: string; servicios?: { servicioId: string; cantidad: number }[] }, tipoRecursoId?: string) {
  const servicios = datos.servicios ?? [];
  exigirIds(tipoRecursoId, ...servicios.map(s => s.servicioId));
  const nombre = nombreValido(datos.nombre, 60);
  if (servicios.some(s => !Number.isInteger(s.cantidad) || s.cantidad < 1 || s.cantidad > 10)) throw new DatosInvalidos("Cantidad de recursos entre 1 y 10");
  if (new Set(servicios.map(s => s.servicioId)).size !== servicios.length) throw new DatosInvalidos("Servicio repetido");
  try {
    return await db.$transaction(async tx => {
      await exigirOrganizacional(tx, actorId, organizacionId, "catalogo:administrar");
      if (tipoRecursoId && !await tx.tipoRecurso.count({ where: { id: tipoRecursoId, organizacionId } })) throw new AccesoDenegado();
      const t = tipoRecursoId
        ? await tx.tipoRecurso.update({ where: { id: tipoRecursoId }, data: { nombre }, select: { id: true } })
        : await tx.tipoRecurso.create({ data: { organizacionId, nombre }, select: { id: true } });
      if (datos.servicios) {
        await tx.servicioRequisitoRecurso.deleteMany({ where: { tipoRecursoId: t.id } });
        await tx.servicioRequisitoRecurso.createMany({ data: servicios.map(s => ({ organizacionId, tipoRecursoId: t.id, ...s })) });
      }
      await auditar(tx, organizacionId, actorId, tipoRecursoId ? "catalogo.tipoRecurso.editar" : "catalogo.tipoRecurso", "TipoRecurso", t.id, { nombre, servicios });
      return t;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new AccesoDenegado();
    unico(e, "Ya existe un tipo de recurso con ese nombre");
  }
}
export const crearTipoRecurso = (db: Database, actorId: string, organizacionId: string, nombre: string) => guardarTipoRecurso(db, actorId, organizacionId, { nombre });

export type DatosServicio = {
  categoriaId: string; nombre: string; descripcion?: string | null;
  duracionMinutos: number; bufferAntesMinutos: number; bufferDespuesMinutos: number;
  sena: Sena; activo: boolean;
  skillIds: string[]; recursos: { tipoRecursoId: string; cantidad: number }[]; consentimientos: string[];
};

/** Alta (sin id) o edición completa. Cambios de duración o precio no alteran reservas ya tomadas (snapshots). */
export async function guardarServicio(db: Database, actorId: string, organizacionId: string, datos: DatosServicio, servicioId?: string) {
  exigirIds(servicioId, datos.categoriaId, ...datos.skillIds, ...datos.recursos.map(r => r.tipoRecursoId));
  const nombre = nombreValido(datos.nombre);
  for (const error of [validarDuracion(datos.duracionMinutos), validarBuffer(datos.bufferAntesMinutos), validarBuffer(datos.bufferDespuesMinutos), validarSena(datos.sena, null)]) if (error) throw new DatosInvalidos(error);
  if (datos.recursos.some(r => !Number.isInteger(r.cantidad) || r.cantidad < 1 || r.cantidad > 10)) throw new DatosInvalidos("Cantidad de recursos entre 1 y 10");
  if (new Set(datos.recursos.map(r => r.tipoRecursoId)).size !== datos.recursos.length) throw new DatosInvalidos("Tipo de recurso repetido");
  const base = {
    categoriaId: datos.categoriaId, nombre, descripcion: datos.descripcion?.trim().slice(0, 1000) || null,
    duracionMinutos: datos.duracionMinutos, bufferAntesMinutos: datos.bufferAntesMinutos, bufferDespuesMinutos: datos.bufferDespuesMinutos,
    ...senaAColumnas(datos.sena), activo: datos.activo,
  };
  try {
    return await db.$transaction(async tx => {
      await bloquearOrganizacion(tx, organizacionId);
      await exigirOrganizacional(tx, actorId, organizacionId, "catalogo:administrar");
      const claves = [...new Set(datos.consentimientos)];
      const existentes = await tx.consentimientoVersion.findMany({ where: { organizacionId, clave: { in: claves }, tipo: "PRACTICA" }, distinct: ["clave"], select: { clave: true } });
      if (existentes.length !== claves.length) throw new DatosInvalidos("Consentimiento inexistente o que no es de práctica");
      // Las FK compuestas (organización, id) rechazan categorías, skills o tipos de otra organización.
      if (servicioId && !await tx.servicio.count({ where: { id: servicioId, organizacionId } })) throw new AccesoDenegado();
      const s = servicioId
        ? await tx.servicio.update({ where: { id: servicioId }, data: base, select: { id: true } })
        : await tx.servicio.create({ data: { organizacionId, ...base }, select: { id: true } });
      await tx.servicioSkill.deleteMany({ where: { servicioId: s.id } });
      await tx.servicioRequisitoRecurso.deleteMany({ where: { servicioId: s.id } });
      await tx.servicioConsentimiento.deleteMany({ where: { servicioId: s.id } });
      await tx.servicioSkill.createMany({ data: [...new Set(datos.skillIds)].map(skillId => ({ organizacionId, servicioId: s.id, skillId })) });
      await tx.servicioRequisitoRecurso.createMany({ data: datos.recursos.map(r => ({ organizacionId, servicioId: s.id, ...r })) });
      await tx.servicioConsentimiento.createMany({ data: claves.map(clave => ({ organizacionId, servicioId: s.id, clave })) });
      await auditar(tx, organizacionId, actorId, servicioId ? "catalogo.servicio.editar" : "catalogo.servicio.crear", "Servicio", s.id, { nombre, duracionMinutos: datos.duracionMinutos });
      return s;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new AccesoDenegado();
    unico(e, "Ya existe un servicio con ese nombre");
  }
}

/**
 * Servicios en simultáneo (reunión con Sicurella, 2026-12-02): con qué otros servicios se puede hacer este
 * a la vez (dos profesionales sobre la misma clienta). Reemplaza todos los pares del servicio. El par no
 * tiene orden: se guarda con el menor id primero.
 */
export async function guardarSimultaneos(db: Database, actorId: string, organizacionId: string, servicioId: string, otros: string[]) {
  const ids = [...new Set(otros)].filter(id => id !== servicioId);
  exigirIds(servicioId, ...ids);
  await db.$transaction(async tx => {
    await exigirOrganizacional(tx, actorId, organizacionId, "catalogo:administrar");
    if (await tx.servicio.count({ where: { organizacionId, id: { in: [servicioId, ...ids] } } }) !== ids.length + 1) throw new AccesoDenegado();
    await tx.servicioSimultaneo.deleteMany({ where: { organizacionId, OR: [{ servicioAId: servicioId }, { servicioBId: servicioId }] } });
    await tx.servicioSimultaneo.createMany({ data: ids.map(id => (id < servicioId ? { organizacionId, servicioAId: id, servicioBId: servicioId } : { organizacionId, servicioAId: servicioId, servicioBId: id })) });
    await auditar(tx, organizacionId, actorId, "catalogo.servicio.simultaneos", "Servicio", servicioId, { con: ids });
  });
}

/** Pares de servicios simultáneos de la organización, como mapa servicio → servicios con los que combina. */
export async function paresSimultaneos(db: Database | Tx, organizacionId: string): Promise<Map<string, Set<string>>> {
  const pares = await db.servicioSimultaneo.findMany({ where: { organizacionId }, select: { servicioAId: true, servicioBId: true } });
  const mapa = new Map<string, Set<string>>();
  const sumar = (a: string, b: string) => { if (!mapa.has(a)) mapa.set(a, new Set()); mapa.get(a)!.add(b); };
  for (const p of pares) { sumar(p.servicioAId, p.servicioBId); sumar(p.servicioBId, p.servicioAId); }
  return mapa;
}

/** Reemplaza (o quita, con null) la imagen del servicio. Se procesa antes de abrir la transacción. */
export async function guardarImagenServicio(db: Database, actorId: string, organizacionId: string, servicioId: string, archivo: Uint8Array | null) {
  exigirIds(servicioId);
  const imagen = archivo ? await procesarImagen(archivo, "SERVICIO") : null;
  await db.$transaction(async tx => {
    await exigirOrganizacional(tx, actorId, organizacionId, "catalogo:administrar");
    const servicio = await tx.servicio.findFirst({ where: { id: servicioId, organizacionId }, select: { imagenId: true } });
    if (!servicio) throw new AccesoDenegado();
    const imagenId = imagen ? await insertarImagen(tx, organizacionId, actorId, imagen) : null;
    await tx.servicio.update({ where: { id: servicioId }, data: { imagenId } });
    await borrarImagenHuerfana(tx, servicio.imagenId);
    await auditar(tx, organizacionId, actorId, imagen ? "catalogo.servicio.imagen" : "catalogo.servicio.imagen.quitar", "Servicio", servicioId, imagenId ? { imagenId } : undefined);
  });
}

// ─── Condiciones por sede ─────────────────────────────────────────────────────

/**
 * Catálogo de una sede con precio, duración y seña efectivos, y por qué no se ofrece online. `preciosMedio`:
 * los medios con ajuste agrupados como en el cobro, con el precio que sale del ajuste y el fijo del servicio.
 */
export async function catalogoSede(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  await exigirSede(db, actorId, organizacionId, sedeId, "sede:leer");
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const franquiciadoDe = await mapaSedes(db, organizacionId);
  const [servicios, medios, redondeo] = await Promise.all([
    db.servicio.findMany({
      where: { organizacionId },
      include: { categoria: { select: { nombre: true, orden: true, universo: true } }, sedes: { where: { sedeId }, include: { preciosMedio: { select: { medioPagoId: true, precio: true } } } } },
      orderBy: [{ categoria: { orden: "asc" } }, { nombre: "asc" }],
    }),
    db.medioPagoSede.findMany({ where: { organizacionId, sedeId }, orderBy: [{ orden: "asc" }, { createdAt: "asc" }], select: { id: true, nombre: true, ajustePct: true, habilitado: true } }),
    redondeoSede(db, organizacionId, sedeId),
  ]);
  const mediosPrecio = medios.map(m => ({ id: m.id, nombre: m.nombre, ajuste: aAjuste(m.ajustePct.toFixed(2))!, habilitado: m.habilitado }));
  return {
    puedeEditar: actor.some(a => tienePermiso(a, "catalogo:precios") && cubreSede(a, sedeId, franquiciadoDe)),
    servicios: servicios.map(s => {
      const ss = s.sedes[0];
      const enSede = ss ? { habilitado: ss.habilitado, precio: ss.precio?.toFixed(2) ?? null, duracionMinutos: ss.duracionMinutos, sena: senaDe(ss.senaTipo, ss.senaValor), reservableOnline: ss.reservableOnline } : null;
      const lista = ss?.precio ? aCentavos(ss.precio.toFixed(2)) : null;
      const fijos = new Map((ss?.preciosMedio ?? []).map(p => [p.medioPagoId, aCentavos(p.precio.toFixed(2))!]));
      const preciosMedio = gruposPrecioFijo(mediosPrecio, fijos).map(g => ({
        medioIds: g.medios.map(m => m.id),
        nombres: g.medios.map(m => m.nombre).join(" · "),
        ajuste: textoAjuste(g.ajuste),
        calculado: lista === null ? null : importe(precioConAjuste(lista, g.ajuste, redondeo)),
        fijo: g.fijo === null ? null : importe(g.fijo),
      }));
      return {
        id: s.id, nombre: s.nombre, categoria: s.categoria.nombre, universo: s.categoria.universo, activo: s.activo, duracionBase: s.duracionMinutos, senaBase: senaDe(s.senaTipo, s.senaValor),
        enSede, preciosMedio, efectivo: servicioEfectivo({ duracionMinutos: s.duracionMinutos, bufferAntesMinutos: s.bufferAntesMinutos, bufferDespuesMinutos: s.bufferDespuesMinutos, sena: senaDe(s.senaTipo, s.senaValor), activo: s.activo }, enSede),
      };
    }),
  };
}

/** Precio fijo de un servicio para un medio de la sede. `precio` null o vacío = sin fijo (rige el ajuste). */
export type PrecioMedioEntrada = { medioPagoId: string; precio: string | null };

/**
 * duracionMinutos y sena en null = usar los del servicio. El precio es solo de la sede. `preciosMedio`: los
 * medios que vienen se fijan o se liberan; los que no vienen quedan como estaban.
 */
export async function guardarServicioSede(db: Database, actorId: string, organizacionId: string, sedeId: string, servicioId: string, datos: { habilitado: boolean; precio: string | null; duracionMinutos: number | null; sena: Sena; reservableOnline: boolean; preciosMedio?: PrecioMedioEntrada[] }) {
  exigirIds(servicioId);
  const precio = datos.precio?.trim() ? aCentavos(datos.precio) : null;
  if (datos.precio?.trim() && precio === null) throw new DatosInvalidos("Precio inválido");
  const fijos = (datos.preciosMedio ?? []).map(p => {
    exigirIds(p.medioPagoId);
    const v = p.precio?.trim() ? aCentavos(p.precio) : null;
    if (p.precio?.trim() && (v === null || v <= 0n)) throw new DatosInvalidos("Precio por medio de pago inválido");
    return { medioPagoId: p.medioPagoId, precio: v };
  });
  if (precio === null && fijos.some(f => f.precio !== null)) throw new DatosInvalidos("Para fijar un precio por medio de pago indicá el precio de lista");
  if (new Set(fijos.map(f => f.medioPagoId)).size !== fijos.length) throw new DatosInvalidos("Medio de pago repetido");
  if (datos.habilitado && precio === null) throw new DatosInvalidos("Para habilitar el servicio indicá el precio");
  if (datos.duracionMinutos !== null) { const e = validarDuracion(datos.duracionMinutos); if (e) throw new DatosInvalidos(e); }
  const errorSena = validarSena(datos.sena, precio);
  if (errorSena) throw new DatosInvalidos(errorSena);
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    await exigirSede(tx, actorId, organizacionId, sedeId, "catalogo:precios");
    const servicio = await tx.servicio.findFirst({ where: { id: servicioId, organizacionId }, select: { senaTipo: true, senaValor: true } });
    if (!servicio) throw new AccesoDenegado();
    // La seña heredada también debe caber en el precio de esta sede.
    const heredada = datos.sena ? null : senaDe(servicio.senaTipo, servicio.senaValor);
    if (heredada && precio !== null) { const e = validarSena(heredada, precio); if (e) throw new DatosInvalidos(`${e} (seña del servicio)`); }
    const valores = { habilitado: datos.habilitado, precio: precio === null ? null : importe(precio), duracionMinutos: datos.duracionMinutos, ...senaAColumnas(datos.sena), reservableOnline: datos.reservableOnline };
    await tx.servicioSede.upsert({ where: { servicioId_sedeId: { servicioId, sedeId } }, create: { organizacionId, servicioId, sedeId, ...valores }, update: valores });
    if (fijos.length) {
      const deLaSede = await tx.medioPagoSede.count({ where: { organizacionId, sedeId, id: { in: fijos.map(f => f.medioPagoId) } } });
      if (deLaSede !== fijos.length) throw new DatosInvalidos("Medio de pago de otra sede");
      for (const f of fijos) {
        if (f.precio === null) await tx.servicioSedePrecioMedio.deleteMany({ where: { organizacionId, servicioId, sedeId, medioPagoId: f.medioPagoId } });
        else await tx.servicioSedePrecioMedio.upsert({
          where: { servicioId_sedeId_medioPagoId: { servicioId, sedeId, medioPagoId: f.medioPagoId } },
          create: { organizacionId, servicioId, sedeId, medioPagoId: f.medioPagoId, precio: importe(f.precio) },
          update: { precio: importe(f.precio) },
        });
      }
    }
    const preciosMedio = fijos.length ? fijos.map(f => ({ medioPagoId: f.medioPagoId, precio: f.precio === null ? null : importe(f.precio) })) : undefined;
    await auditar(tx, organizacionId, actorId, "catalogo.sede", "Servicio", servicioId, { sedeId, ...valores, ...preciosMedio && { preciosMedio } });
  });
}

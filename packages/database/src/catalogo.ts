import { AccesoDenegado, cubreSede, tienePermiso, type Permiso } from "@nailnet/domain";
import { aCentavos, esUniverso, importe, servicioEfectivo, validarBuffer, validarDuracion, validarSena, type Sena, type TipoSena, type Universo } from "@nailnet/domain/catalogo";
import { aAjuste, gruposPrecioFijo, precioConAjuste, textoAjuste } from "@nailnet/domain/medios-pago";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, bloquearOrganizacion, diferencias, exigirIds, mapaSedes, sedesConPermiso } from "./access.ts";
import { borrarImagenHuerfana, insertarImagen, procesarImagen } from "./imagenes.ts";
import { redondeoSede } from "./medios-pago.ts";
import { paresSimultaneos } from "./simultaneos.ts";
import { PREGUNTAS_SERVICIO, type PreguntaServicio } from "@nailnet/contracts/publico";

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

// ─── Catálogo: global (master, D12) y propio de cada sede (D23, doc 37) ───────

/**
 * Servicio global: `catalogo:administrar` (master). Propio de una sede: `catalogo:sede` sobre esa sede
 * (franquiciado en sus sedes, admin en la suya, master en todas).
 */
async function exigirAlcanceServicio(tx: Tx | Database, actorId: string, organizacionId: string, sedeId: string | null) {
  if (sedeId === null) return exigirOrganizacional(tx, actorId, organizacionId, "catalogo:administrar");
  return exigirSede(tx, actorId, organizacionId, sedeId, "catalogo:sede");
}
/** Lee el servicio y exige el permiso de su alcance. */
async function servicioEditable(tx: Tx, actorId: string, organizacionId: string, servicioId: string) {
  const s = await tx.servicio.findFirst({ where: { id: servicioId, organizacionId }, select: { sedeId: true, imagenId: true } });
  if (!s) throw new AccesoDenegado();
  await exigirAlcanceServicio(tx, actorId, organizacionId, s.sedeId);
  return s;
}
/**
 * Nombre único entre lo que ve cada sede: un global no repite ningún nombre de la organización; un propio
 * no repite un global ni otro propio de su sede. El trigger `servicio_alcance` es el respaldo en la base.
 */
async function exigirNombreLibre(tx: Tx, organizacionId: string, sedeId: string | null, nombre: string, servicioId?: string) {
  const choca = await tx.servicio.findFirst({
    where: { organizacionId, nombre, ...(servicioId ? { id: { not: servicioId } } : {}), ...(sedeId ? { OR: [{ sedeId: null }, { sedeId }] } : {}) },
    select: { sedeId: true, sede: { select: { nombre: true } } },
  });
  if (!choca) return;
  throw new DatosInvalidos(choca.sede && !sedeId ? `Ya existe un servicio con ese nombre en la sede ${choca.sede.nombre}` : "Ya existe un servicio con ese nombre");
}

/**
 * Globales y propios de las sedes que el actor ve. `alcances`: dónde puede dar de alta servicios
 * (`global` solo el master; `sedes`, las activas en las que tiene `catalogo:sede`).
 */
export async function listarCatalogo(db: Database, actorId: string, organizacionId: string) {
  await exigirOrganizacional(db, actorId, organizacionId, "sede:leer");
  const actor = await asignacionesActor(db, actorId, organizacionId);
  const franquiciadoDe = await mapaSedes(db, organizacionId);
  const ve = (sedeId: string | null) => sedeId === null || actor.some(a => tienePermiso(a, "sede:leer") && cubreSede(a, sedeId, franquiciadoDe));
  const edita = (sedeId: string | null) => sedeId === null ? actor.some(a => tienePermiso(a, "catalogo:administrar")) : actor.some(a => tienePermiso(a, "catalogo:sede") && cubreSede(a, sedeId, franquiciadoDe));
  const [categorias, skills, tiposRecurso, claves, sedes] = await Promise.all([
    db.categoriaServicio.findMany({
      where: { organizacionId }, orderBy: [{ orden: "asc" }, { nombre: "asc" }],
      include: { servicios: { orderBy: { nombre: "asc" }, include: { sede: { select: { nombre: true } }, skills: { select: { skillId: true } }, recursos: { select: { tipoRecursoId: true, cantidad: true } }, consentimientos: { select: { clave: true } } } } },
    }),
    db.skill.findMany({ where: { organizacionId }, orderBy: { nombre: "asc" }, include: { servicios: { select: { servicioId: true } }, _count: { select: { profesionales: true } } } }),
    db.tipoRecurso.findMany({ where: { organizacionId }, orderBy: { nombre: "asc" }, include: { requisitos: { select: { servicioId: true, cantidad: true } }, _count: { select: { recursos: true } } } }),
    db.consentimientoVersion.findMany({ where: { organizacionId, tipo: "PRACTICA" }, distinct: ["clave"], select: { clave: true, titulo: true }, orderBy: [{ clave: "asc" }, { version: "desc" }] }),
    sedesConPermiso(db, actorId, organizacionId, "catalogo:sede"),
  ]);
  const pares = await paresSimultaneos(db, organizacionId);
  // Los propios de sedes que el actor no ve no se listan ni se nombran (tampoco por id en skills o recursos).
  const visibles = new Set(categorias.flatMap(c => c.servicios.filter(s => ve(s.sedeId)).map(s => s.id)));
  return {
    categorias: categorias.map(c => ({
      ...c,
      servicios: c.servicios.filter(s => visibles.has(s.id)).map(s => ({
        ...s, sena: senaDe(s.senaTipo, s.senaValor), senaValor: undefined, senaTipo: undefined, editable: edita(s.sedeId),
        simultaneos: [...(pares.get(s.id) ?? [])].filter(id => visibles.has(id)),
      })),
    })),
    skills: skills.map(k => ({ ...k, servicios: k.servicios.filter(x => visibles.has(x.servicioId)) })),
    tiposRecurso: tiposRecurso.map(t => ({ ...t, requisitos: t.requisitos.filter(x => visibles.has(x.servicioId)) })),
    consentimientos: claves,
    alcances: { global: edita(null), sedes: sedes.sedes.map(s => ({ id: s.id, nombre: s.nombre })) },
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
  /** Solo en el alta: null o ausente = global; con valor = propio de esa sede (D23). En la edición se ignora. */
  sedeId?: string | null;
  /** Qué pregunta el portal al reservarlo (doc 40). Ausente = conserva las que tenía (alta: ninguna). */
  preguntas?: string[];
};

/**
 * Alta (sin id) o edición completa. Cambios de duración o precio no alteran reservas ya tomadas (snapshots).
 * El alcance (global o propio de una sede) se fija en el alta y no cambia; define quién puede editarlo.
 */
export async function guardarServicio(db: Database, actorId: string, organizacionId: string, datos: DatosServicio, servicioId?: string) {
  exigirIds(servicioId, datos.categoriaId, ...datos.skillIds, ...datos.recursos.map(r => r.tipoRecursoId), ...(servicioId || !datos.sedeId ? [] : [datos.sedeId]));
  const nombre = nombreValido(datos.nombre);
  for (const error of [validarDuracion(datos.duracionMinutos), validarBuffer(datos.bufferAntesMinutos), validarBuffer(datos.bufferDespuesMinutos), validarSena(datos.sena, null)]) if (error) throw new DatosInvalidos(error);
  if (datos.recursos.some(r => !Number.isInteger(r.cantidad) || r.cantidad < 1 || r.cantidad > 10)) throw new DatosInvalidos("Cantidad de recursos entre 1 y 10");
  if (new Set(datos.recursos.map(r => r.tipoRecursoId)).size !== datos.recursos.length) throw new DatosInvalidos("Tipo de recurso repetido");
  const base = {
    categoriaId: datos.categoriaId, nombre, descripcion: datos.descripcion?.trim().slice(0, 1000) || null,
    duracionMinutos: datos.duracionMinutos, bufferAntesMinutos: datos.bufferAntesMinutos, bufferDespuesMinutos: datos.bufferDespuesMinutos,
    ...senaAColumnas(datos.sena), activo: datos.activo,
    // Lista cerrada, en el orden de PREGUNTAS_SERVICIO; lo desconocido se descarta.
    ...(datos.preguntas ? { preguntas: (Object.keys(PREGUNTAS_SERVICIO) as PreguntaServicio[]).filter(p => datos.preguntas!.includes(p)) } : {}),
  };
  try {
    return await db.$transaction(async tx => {
      await bloquearOrganizacion(tx, organizacionId);
      let sedeId: string | null;
      if (servicioId) sedeId = (await servicioEditable(tx, actorId, organizacionId, servicioId)).sedeId;
      else {
        sedeId = datos.sedeId ?? null;
        await exigirAlcanceServicio(tx, actorId, organizacionId, sedeId);
        // Un propio nace en una sede activa (las inactivas no operan ni se cubren en sedesConPermiso).
        if (sedeId && !await tx.sede.count({ where: { id: sedeId, organizacionId, activo: true } })) throw new AccesoDenegado();
      }
      await exigirNombreLibre(tx, organizacionId, sedeId, nombre, servicioId);
      const claves = [...new Set(datos.consentimientos)];
      const existentes = await tx.consentimientoVersion.findMany({ where: { organizacionId, clave: { in: claves }, tipo: "PRACTICA" }, distinct: ["clave"], select: { clave: true } });
      if (existentes.length !== claves.length) throw new DatosInvalidos("Consentimiento inexistente o que no es de práctica");
      // Lo que había, para auditar el antes y el después de una edición.
      const previo = servicioId ? await tx.servicio.findUnique({ where: { id: servicioId }, include: { skills: true, recursos: true, consentimientos: true } }) : null;
      const porTipo = (r: { tipoRecursoId: string; cantidad: number }[]) => r.map(x => ({ tipoRecursoId: x.tipoRecursoId, cantidad: x.cantidad })).sort((a, b) => a.tipoRecursoId.localeCompare(b.tipoRecursoId));
      const antes = previo && {
        ...previo, skillIds: previo.skills.map(x => x.skillId).sort(), recursos: porTipo(previo.recursos), consentimientos: previo.consentimientos.map(x => x.clave).sort(),
      };
      const despues = { ...base, skillIds: [...new Set(datos.skillIds)].sort(), recursos: porTipo(datos.recursos), consentimientos: [...claves].sort() };
      // Las FK compuestas (organización, id) rechazan categorías, skills o tipos de otra organización.
      const s = servicioId
        ? await tx.servicio.update({ where: { id: servicioId }, data: base, select: { id: true } })
        : await tx.servicio.create({ data: { organizacionId, sedeId, ...base }, select: { id: true } });
      await tx.servicioSkill.deleteMany({ where: { servicioId: s.id } });
      await tx.servicioRequisitoRecurso.deleteMany({ where: { servicioId: s.id } });
      await tx.servicioConsentimiento.deleteMany({ where: { servicioId: s.id } });
      await tx.servicioSkill.createMany({ data: [...new Set(datos.skillIds)].map(skillId => ({ organizacionId, servicioId: s.id, skillId })) });
      await tx.servicioRequisitoRecurso.createMany({ data: datos.recursos.map(r => ({ organizacionId, servicioId: s.id, ...r })) });
      await tx.servicioConsentimiento.createMany({ data: claves.map(clave => ({ organizacionId, servicioId: s.id, clave })) });
      await auditar(tx, organizacionId, actorId, servicioId ? "catalogo.servicio.editar" : "catalogo.servicio.crear", "Servicio", s.id, { nombre, duracionMinutos: datos.duracionMinutos, ...(sedeId ? { sedeId } : {}), ...(antes ? { cambios: diferencias(antes, despues) } : {}) });
      return s;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new AccesoDenegado();
    unico(e, "Ya existe un servicio con ese nombre");
  }
}

/**
 * Cambia solo el nombre (pedido de Sicurella, 2026-12-15). Un global lo renombra quien tiene
 * `catalogo:renombrar` (master, franquiciado y administración de sede) o `catalogo:administrar`: el nombre es
 * uno solo para todas las sedes. Un propio sigue la regla de su alcance (`catalogo:sede` sobre su sede).
 * Agenda, reservas y ventas leen el nombre actual; las gift cards ya emitidas conservan el suyo (servicioNombre).
 */
export async function renombrarServicio(db: Database, actorId: string, organizacionId: string, servicioId: string, nombre: string) {
  exigirIds(servicioId);
  const nuevo = nombreValido(nombre);
  try {
    await db.$transaction(async tx => {
      await bloquearOrganizacion(tx, organizacionId);
      const s = await tx.servicio.findFirst({ where: { id: servicioId, organizacionId }, select: { sedeId: true, nombre: true } });
      if (!s) throw new AccesoDenegado();
      if (s.sedeId) await exigirSede(tx, actorId, organizacionId, s.sedeId, "catalogo:sede");
      else {
        const actor = await asignacionesActor(tx, actorId, organizacionId);
        if (!actor.some(a => tienePermiso(a, "catalogo:renombrar") || tienePermiso(a, "catalogo:administrar"))) throw new AccesoDenegado();
      }
      if (s.nombre === nuevo) return;
      await exigirNombreLibre(tx, organizacionId, s.sedeId, nuevo, servicioId);
      await tx.servicio.update({ where: { id: servicioId }, data: { nombre: nuevo } });
      await auditar(tx, organizacionId, actorId, "catalogo.servicio.renombrar", "Servicio", servicioId, { antes: s.nombre, nombre: nuevo });
    });
  } catch (e) {
    unico(e, "Ya existe un servicio con ese nombre");
  }
}

/**
 * Servicios en simultáneo (reunión con Sicurella, 2026-12-02): con qué otros servicios se puede hacer este
 * a la vez (dos profesionales sobre la misma clienta). Reemplaza todos los pares del servicio. El par no
 * tiene orden: se guarda con el menor id primero.
 * Un servicio propio de una sede solo se combina con globales o con propios de la misma sede (D23).
 */
export async function guardarSimultaneos(db: Database, actorId: string, organizacionId: string, servicioId: string, otros: string[]) {
  const ids = [...new Set(otros)].filter(id => id !== servicioId);
  exigirIds(servicioId, ...ids);
  await db.$transaction(async tx => {
    const { sedeId } = await servicioEditable(tx, actorId, organizacionId, servicioId);
    const compatibles = sedeId ? { OR: [{ sedeId: null }, { sedeId }] } : {};
    if (await tx.servicio.count({ where: { organizacionId, id: { in: ids }, ...compatibles } }) !== ids.length) throw new AccesoDenegado();
    await tx.servicioSimultaneo.deleteMany({ where: { organizacionId, OR: [{ servicioAId: servicioId }, { servicioBId: servicioId }] } });
    await tx.servicioSimultaneo.createMany({ data: ids.map(id => (id < servicioId ? { organizacionId, servicioAId: id, servicioBId: servicioId } : { organizacionId, servicioAId: servicioId, servicioBId: id })) });
    await auditar(tx, organizacionId, actorId, "catalogo.servicio.simultaneos", "Servicio", servicioId, { con: ids });
  });
}

// En su propio módulo para que la disponibilidad y el portal no carguen este (ver simultaneos.ts).
export { paresSimultaneos };

/** Reemplaza (o quita, con null) la imagen del servicio. Se procesa antes de abrir la transacción. */
export async function guardarImagenServicio(db: Database, actorId: string, organizacionId: string, servicioId: string, archivo: Uint8Array | null) {
  exigirIds(servicioId);
  const imagen = archivo ? await procesarImagen(archivo, "SERVICIO") : null;
  await db.$transaction(async tx => {
    const servicio = await servicioEditable(tx, actorId, organizacionId, servicioId);
    const imagenId = imagen ? await insertarImagen(tx, organizacionId, actorId, imagen) : null;
    await tx.servicio.update({ where: { id: servicioId }, data: { imagenId } });
    await borrarImagenHuerfana(tx, servicio.imagenId);
    await auditar(tx, organizacionId, actorId, imagen ? "catalogo.servicio.imagen" : "catalogo.servicio.imagen.quitar", "Servicio", servicioId, imagenId ? { imagenId } : undefined);
  });
}

/**
 * Imagen propia de una sede para un servicio global (D23, doc 37, etapa 3): reemplaza (o quita, con null) la
 * que se ve en esa sede sin tocar la del resto. Exige `catalogo:sede` sobre la sede. Sin imagen propia, la
 * sede muestra la del servicio. Un servicio propio no la usa: su imagen ya es solo de su sede.
 */
export async function guardarImagenServicioSede(db: Database, actorId: string, organizacionId: string, sedeId: string, servicioId: string, archivo: Uint8Array | null) {
  exigirIds(sedeId, servicioId);
  const imagen = archivo ? await procesarImagen(archivo, "SERVICIO") : null;
  await db.$transaction(async tx => {
    await exigirSede(tx, actorId, organizacionId, sedeId, "catalogo:sede");
    const servicio = await tx.servicio.findFirst({ where: { id: servicioId, organizacionId, OR: [{ sedeId: null }, { sedeId }] }, select: { sedeId: true } });
    if (!servicio) throw new AccesoDenegado();
    if (servicio.sedeId) throw new DatosInvalidos("Es un servicio propio de la sede: su imagen se cambia en el servicio");
    const anterior = (await tx.servicioSede.findUnique({ where: { servicioId_sedeId: { servicioId, sedeId } }, select: { imagenId: true } }))?.imagenId ?? null;
    if (!imagen && !anterior) return;
    const imagenId = imagen ? await insertarImagen(tx, organizacionId, actorId, imagen) : null;
    // Sin fila, nace como hasta ahora: no habilitada (el resto queda en los valores por defecto).
    await tx.servicioSede.upsert({ where: { servicioId_sedeId: { servicioId, sedeId } }, create: { organizacionId, servicioId, sedeId, imagenId }, update: { imagenId } });
    await borrarImagenHuerfana(tx, anterior);
    await auditar(tx, organizacionId, actorId, imagen ? "catalogo.sede.imagen" : "catalogo.sede.imagen.quitar", "Servicio", servicioId, { sedeId, ...(imagenId ? { imagenId } : {}) });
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
      // Globales y propios de esta sede: los propios de otras no existen acá (D23).
      where: { organizacionId, OR: [{ sedeId: null }, { sedeId }] },
      include: { categoria: { select: { nombre: true, orden: true, universo: true } }, sedes: { where: { sedeId }, include: { preciosMedio: { select: { medioPagoId: true, precio: true } } } } },
      orderBy: [{ categoria: { orden: "asc" } }, { nombre: "asc" }],
    }),
    db.medioPagoSede.findMany({ where: { organizacionId, sedeId }, orderBy: [{ orden: "asc" }, { createdAt: "asc" }], select: { id: true, nombre: true, ajustePct: true, habilitado: true } }),
    redondeoSede(db, organizacionId, sedeId),
  ]);
  const mediosPrecio = medios.map(m => ({ id: m.id, nombre: m.nombre, ajuste: aAjuste(m.ajustePct.toFixed(2))!, habilitado: m.habilitado }));
  return {
    puedeEditar: actor.some(a => tienePermiso(a, "catalogo:precios") && cubreSede(a, sedeId, franquiciadoDe)),
    // Imagen en la sede: la propia de un global (guardarImagenServicioSede) o la del servicio propio.
    puedeEditarImagen: actor.some(a => tienePermiso(a, "catalogo:sede") && cubreSede(a, sedeId, franquiciadoDe)),
    // Nombre de un global (renombrarServicio); el de un propio va con puedeEditarImagen (`catalogo:sede`).
    puedeRenombrar: actor.some(a => tienePermiso(a, "catalogo:renombrar") || tienePermiso(a, "catalogo:administrar")),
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
        id: s.id, nombre: s.nombre, propio: s.sedeId !== null, categoria: s.categoria.nombre, universo: s.categoria.universo, activo: s.activo, duracionBase: s.duracionMinutos, senaBase: senaDe(s.senaTipo, s.senaValor),
        // La que se ve en la sede (la propia o, si no hay, la del servicio), y de dónde sale.
        imagenId: ss?.imagenId ?? s.imagenId, imagenServicioId: s.imagenId, imagenSedeId: ss?.imagenId ?? null,
        enSede, preciosMedio, efectivo: servicioEfectivo({ duracionMinutos: s.duracionMinutos, bufferAntesMinutos: s.bufferAntesMinutos, bufferDespuesMinutos: s.bufferDespuesMinutos, sena: senaDe(s.senaTipo, s.senaValor), activo: s.activo }, enSede),
      };
    }),
  };
}

/** Un precio del cambio masivo: el de lista que se vio en la vista previa (null = sin precio) y el nuevo. */
export type CambioPrecio = { servicioId: string; anterior: string | null; nuevo: string };

/**
 * Cambio de precios de lista de varios servicios en una sede, todo o nada (conector MCP, doc 38, etapa 4).
 * Si el precio de alguno ya no es el que se vio (`anterior`), no aplica ninguno. La seña de cada servicio
 * (propia de la sede o heredada) tiene que seguir cabiendo en el precio nuevo. Los precios fijos por medio
 * de pago no se tocan. `enLaTransaccion` corre antes de confirmar, para marcar la vista previa como usada.
 */
export async function guardarPreciosSede(db: Database, actorId: string, organizacionId: string, sedeId: string, cambios: CambioPrecio[], enLaTransaccion?: (tx: Tx) => Promise<void>) {
  exigirIds(sedeId, ...cambios.map(c => c.servicioId));
  if (!cambios.length) throw new DatosInvalidos("No hay precios para cambiar");
  if (cambios.length > 500) throw new DatosInvalidos("Demasiados servicios en un solo cambio");
  if (new Set(cambios.map(c => c.servicioId)).size !== cambios.length) throw new DatosInvalidos("Servicio repetido");
  const nuevos = cambios.map(c => {
    const v = aCentavos(c.nuevo);
    if (v === null || v <= 0n) throw new DatosInvalidos("Precio inválido");
    return { ...c, centavos: v, anteriorCentavos: c.anterior === null ? null : aCentavos(c.anterior) };
  });
  await db.$transaction(async tx => {
    await bloquearOrganizacion(tx, organizacionId);
    await exigirSede(tx, actorId, organizacionId, sedeId, "catalogo:precios");
    const actuales = await tx.servicio.findMany({
      where: { organizacionId, id: { in: nuevos.map(c => c.servicioId) }, OR: [{ sedeId: null }, { sedeId }] },
      select: { id: true, nombre: true, senaTipo: true, senaValor: true, sedes: { where: { sedeId }, select: { precio: true, senaTipo: true, senaValor: true } } },
    });
    if (actuales.length !== nuevos.length) throw new AccesoDenegado();
    const porId = new Map(actuales.map(s => [s.id, s]));
    const cambiados: string[] = [];
    for (const c of nuevos) {
      const s = porId.get(c.servicioId)!;
      const ss = s.sedes[0];
      const hoy = ss?.precio ? aCentavos(ss.precio.toFixed(2)) : null;
      if (hoy !== c.anteriorCentavos) { cambiados.push(s.nombre); continue; }
      const sena = ss && ss.senaTipo ? senaDe(ss.senaTipo, ss.senaValor) : senaDe(s.senaTipo, s.senaValor);
      const error = validarSena(sena, c.centavos);
      if (error) throw new DatosInvalidos(`${s.nombre}: ${error}`);
    }
    if (cambiados.length) throw new DatosInvalidos(`El precio cambió desde la vista previa en: ${cambiados.join(", ")}. No se aplicó ningún cambio; prepará uno nuevo.`);
    for (const c of nuevos) {
      await tx.servicioSede.upsert({
        where: { servicioId_sedeId: { servicioId: c.servicioId, sedeId } },
        create: { organizacionId, servicioId: c.servicioId, sedeId, habilitado: false, precio: importe(c.centavos), reservableOnline: false },
        update: { precio: importe(c.centavos) },
      });
    }
    await auditar(tx, organizacionId, actorId, "catalogo.precios.masivo", "Sede", sedeId, { cambios: nuevos.map(c => ({ servicioId: c.servicioId, anterior: c.anterior, nuevo: importe(c.centavos) })) });
    await enLaTransaccion?.(tx);
  });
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
    // Un propio de otra sede no existe acá (también lo frena el trigger ServicioSede_coherente).
    const servicio = await tx.servicio.findFirst({ where: { id: servicioId, organizacionId, OR: [{ sedeId: null }, { sedeId }] }, select: { senaTipo: true, senaValor: true } });
    if (!servicio) throw new AccesoDenegado();
    // La seña heredada también debe caber en el precio de esta sede.
    const heredada = datos.sena ? null : senaDe(servicio.senaTipo, servicio.senaValor);
    if (heredada && precio !== null) { const e = validarSena(heredada, precio); if (e) throw new DatosInvalidos(`${e} (seña del servicio)`); }
    const valores = { habilitado: datos.habilitado, precio: precio === null ? null : importe(precio), duracionMinutos: datos.duracionMinutos, ...senaAColumnas(datos.sena), reservableOnline: datos.reservableOnline };
    const previo = await tx.servicioSede.findUnique({ where: { servicioId_sedeId: { servicioId, sedeId } }, include: { preciosMedio: true } });
    const fijosAntes = Object.fromEntries((previo?.preciosMedio ?? []).filter(p => fijos.some(f => f.medioPagoId === p.medioPagoId)).map(p => [p.medioPagoId, p.precio]));
    const fijosDespues = Object.fromEntries(fijos.map(f => [f.medioPagoId, f.precio === null ? null : importe(f.precio)]));
    const cambios = diferencias(previo && { ...previo, ...(fijos.length ? { preciosMedio: fijosAntes } : {}) }, { ...valores, ...(fijos.length ? { preciosMedio: fijosDespues } : {}) });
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
    await auditar(tx, organizacionId, actorId, "catalogo.sede", "Servicio", servicioId, { sedeId, ...valores, ...preciosMedio && { preciosMedio }, cambios });
  });
}

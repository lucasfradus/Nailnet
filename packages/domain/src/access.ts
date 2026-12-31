export type Rol = "MASTER_FRANQUICIADOR" | "FRANQUICIADO" | "ADMIN_SEDE" | "RECEPCIONISTA" | "PROFESIONAL";
export type Permiso = "sede:leer" | "sede:administrar" | "sede:crear" | "sede:credenciales" | "franquiciado:administrar" | "organizacion:configurar" | "usuario:leer" | "usuario:administrar" | "cliente:leer" | "cliente:editar" | "consentimiento:administrar" | "catalogo:administrar" | "catalogo:precios" | "profesional:administrar" | "reserva:gestionar"
  // Catálogo por sede (D23, doc 37): "catalogo:administrar" es el catálogo global (solo master);
  // "catalogo:sede" son los servicios propios de una sede, y siempre va junto con cubreSede.
  | "catalogo:sede"
  // Solo el nombre de un servicio global (pedido de Sicurella, 2026-12-15): la administración corrige cómo
  // se llama sin tocar el resto del catálogo. El nombre es uno solo para todas las sedes.
  | "catalogo:renombrar"
  // Incidencias (M04): bandeja de trabajos, pagos y emails con problemas, y acciones sobre ellos.
  | "incidencia:gestionar"
  // Stock (O03): productos globales; saldos y movimientos por sede.
  | "producto:administrar" | "stock:leer" | "stock:consumir" | "stock:gestionar"
  // Productos propios de una sede (doc 39): como "catalogo:sede", siempre va junto con cubreSede.
  // "producto:administrar" sigue siendo el de los productos globales (solo master).
  | "producto:sede";
export type Asignacion = {
  rol: Rol;
  alcance: "ORGANIZACION" | "FRANQUICIADO" | "SEDE" | "PROPIO";
  franquiciadoId: string | null;
  sedeId: string | null;
};
const permisos: Record<Rol, readonly Permiso[]> = {
  MASTER_FRANQUICIADOR: ["sede:leer", "sede:administrar", "sede:crear", "sede:credenciales", "franquiciado:administrar", "organizacion:configurar", "usuario:leer", "usuario:administrar", "cliente:leer", "cliente:editar", "consentimiento:administrar", "catalogo:administrar", "catalogo:precios", "catalogo:sede", "catalogo:renombrar", "profesional:administrar", "reserva:gestionar", "producto:administrar", "producto:sede", "stock:leer", "stock:consumir", "stock:gestionar"],
  // Credenciales de proveedores: solo quien es dueño comercial de la sede (o el master), no la operación diaria.
  FRANQUICIADO: ["sede:leer", "sede:administrar", "sede:crear", "sede:credenciales", "usuario:leer", "usuario:administrar", "cliente:leer", "cliente:editar", "catalogo:precios", "catalogo:sede", "catalogo:renombrar", "profesional:administrar", "reserva:gestionar", "producto:sede", "stock:leer", "stock:consumir", "stock:gestionar"],
  ADMIN_SEDE: ["sede:leer", "sede:administrar", "usuario:leer", "cliente:leer", "cliente:editar", "catalogo:precios", "catalogo:sede", "catalogo:renombrar", "profesional:administrar", "reserva:gestionar", "producto:sede", "stock:leer", "stock:consumir", "stock:gestionar"],
  // Stock: recepción ve saldos y registra consumo interno (y ventas, con O01). Compras, ajustes y
  // transferencias quedan para administración de sede, franquiciado o master.
  RECEPCIONISTA: ["sede:leer", "cliente:leer", "cliente:editar", "reserva:gestionar", "stock:leer", "stock:consumir"],
  PROFESIONAL: [],
};
// Incidencias (M04, doc 28): master, franquiciado, administración de sede y recepción, cada uno en su alcance.
// Recepción, solo las de sus sedes (decisión de Lucas, 2026-12-17: la operan recepción y administración). Va aparte de
// la tabla principal para que sumar permisos de otros módulos no la toque.
const permisosIncidencias: Partial<Record<Rol, readonly Permiso[]>> = {
  MASTER_FRANQUICIADOR: ["incidencia:gestionar"], FRANQUICIADO: ["incidencia:gestionar"], ADMIN_SEDE: ["incidencia:gestionar"], RECEPCIONISTA: ["incidencia:gestionar"],
};
/**
 * O04 · Gastos de sede. Tabla propia para no mezclar el módulo con los permisos de estructura.
 * Recepción (confirmado por Sicurella el 2026-10-14, D19): ve los gastos de su sede y registra solo
 * gastos pagados en efectivo con la caja abierta (`gasto:registrar_caja`); no los anula ni administra
 * categorías. Ver 25-gastos.md y 27-ventas-caja.md.
 * Las categorías globales (sin sede) son solo del alcance de organización: ver puedeAdministrarCategoriaGasto.
 */
export type PermisoGasto = "gasto:leer" | "gasto:registrar" | "gasto:registrar_caja" | "gasto:anular" | "gasto:categorias";
const GASTOS_COMPLETO: readonly PermisoGasto[] = ["gasto:leer", "gasto:registrar", "gasto:registrar_caja", "gasto:anular", "gasto:categorias"];
const permisosGasto: Record<Rol, readonly PermisoGasto[]> = {
  MASTER_FRANQUICIADOR: GASTOS_COMPLETO,
  FRANQUICIADO: GASTOS_COMPLETO,
  ADMIN_SEDE: GASTOS_COMPLETO,
  RECEPCIONISTA: ["gasto:leer", "gasto:registrar_caja"],
  PROFESIONAL: [],
};
/**
 * O01/O02 · Ventas y caja. Tabla propia, como gastos. Recepción registra ventas, cobra, anula ventas
 * (confirmado por Sicurella el 2026-10-14) y opera la caja de sus sedes. Ver 27-ventas-caja.md.
 */
export type PermisoVenta = "venta:leer" | "venta:registrar" | "venta:anular" | "caja:leer" | "caja:operar";
const VENTAS_COMPLETO: readonly PermisoVenta[] = ["venta:leer", "venta:registrar", "venta:anular", "caja:leer", "caja:operar"];
const permisosVenta: Record<Rol, readonly PermisoVenta[]> = {
  MASTER_FRANQUICIADOR: VENTAS_COMPLETO,
  FRANQUICIADO: VENTAS_COMPLETO,
  ADMIN_SEDE: VENTAS_COMPLETO,
  RECEPCIONISTA: VENTAS_COMPLETO,
  PROFESIONAL: [],
};
/**
 * Cajas de la sede (D42, doc 66). Saldos, aportes, pases y condiciones de cada caja: solo el dueño (franquiciado y
 * master). [SUPUESTO] Recepción y administración pueden hacer el alivio: pasar efectivo de Recepción a Oficina.
 */
export type PermisoCuenta = "cuenta:leer" | "cuenta:operar" | "cuenta:alivio";
const CUENTAS_DUENIO: readonly PermisoCuenta[] = ["cuenta:leer", "cuenta:operar", "cuenta:alivio"];
const permisosCuenta: Partial<Record<Rol, readonly PermisoCuenta[]>> = {
  MASTER_FRANQUICIADOR: CUENTAS_DUENIO, FRANQUICIADO: CUENTAS_DUENIO, ADMIN_SEDE: ["cuenta:alivio"], RECEPCIONISTA: ["cuenta:alivio"],
};
/**
 * L03 · Reportes del período (ventas, cobros, turnos, ocupación, clientes y base comisionable). Tabla
 * propia, como ventas. Recepción no: opera ventas y caja del día, pero no ve totales del período ni
 * comisiones (confirmado por el usuario el 2026-10-22). Ver 30-reportes.md.
 * Los financieros (resultado, cashflow, posición de cajas y gastos previstos; doc 70) son solo del dueño.
 */
export type PermisoReporte = "reporte:leer" | "reporte:financiero";
const permisosReporte: Partial<Record<Rol, readonly PermisoReporte[]>> = {
  MASTER_FRANQUICIADOR: ["reporte:leer", "reporte:financiero"], FRANQUICIADO: ["reporte:leer", "reporte:financiero"], ADMIN_SEDE: ["reporte:leer"],
};
/**
 * L01 · Comisiones de las profesionales (doc 33). Tabla propia, como reportes. Las de las profesionales
 * de sus sedes las ven y configuran el master, el franquiciado y la administración de sede (los mismos
 * que administran profesionales). La profesional ve solo las suyas (`comision:propia`, alcance PROPIO, por
 * su ficha vinculada al usuario). Recepción no: no ve totales del período.
 */
export type PermisoComision = "comision:leer" | "comision:configurar" | "comision:propia";
const COMISIONES_ADMIN: readonly PermisoComision[] = ["comision:leer", "comision:configurar"];
const permisosComision: Partial<Record<Rol, readonly PermisoComision[]>> = {
  MASTER_FRANQUICIADOR: COMISIONES_ADMIN, FRANQUICIADO: COMISIONES_ADMIN, ADMIN_SEDE: COMISIONES_ADMIN, PROFESIONAL: ["comision:propia"],
};
/**
 * Mis turnos (doc 42): el staff ve sus próximos turnos, los de su ficha vinculada al usuario, sin datos de
 * contacto de la clienta. Solo el rol Staff (PROFESIONAL, alcance PROPIO); la agenda de la sede es reserva:gestionar.
 */
export type PermisoAgenda = "agenda:propia";
const permisosAgenda: Partial<Record<Rol, readonly PermisoAgenda[]>> = { PROFESIONAL: ["agenda:propia"] };
/**
 * Aprobación de liquidaciones (doc 42, etapa 3; D28, definido con el usuario el 2026-12-16). La administración de
 * la sede carga la liquidación; el dueño la aprueba o la rechaza con motivo, y la paga. Dueño: el franquiciado en
 * sus sedes y el master en todas. Desde el 2026-12-28 (doc 62) una aprobada también la paga la administración de la
 * sede. Siempre van junto con cubreSede.
 */
export type PermisoLiquidacion = "liquidacion:cargar" | "liquidacion:aprobar" | "liquidacion:pagar";
const LIQUIDACION_DUENIO: readonly PermisoLiquidacion[] = ["liquidacion:cargar", "liquidacion:aprobar", "liquidacion:pagar"];
const permisosLiquidacion: Partial<Record<Rol, readonly PermisoLiquidacion[]>> = {
  MASTER_FRANQUICIADOR: LIQUIDACION_DUENIO, FRANQUICIADO: LIQUIDACION_DUENIO, ADMIN_SEDE: ["liquidacion:cargar", "liquidacion:pagar"],
};
export function asignacionValida(a: Asignacion): boolean {
  switch (a.rol) {
    case "MASTER_FRANQUICIADOR": return a.alcance === "ORGANIZACION" && a.franquiciadoId === null && a.sedeId === null;
    case "FRANQUICIADO": return a.alcance === "FRANQUICIADO" && !!a.franquiciadoId && a.sedeId === null;
    case "ADMIN_SEDE":
    case "RECEPCIONISTA": return a.alcance === "SEDE" && !!a.sedeId && a.franquiciadoId === null;
    case "PROFESIONAL": return a.alcance === "PROPIO" && a.franquiciadoId === null && a.sedeId === null;
    default: return false;
  }
}
export function tienePermiso(a: Asignacion, permiso: Permiso | PermisoGasto | PermisoVenta | PermisoReporte | PermisoComision | PermisoAgenda | PermisoLiquidacion | PermisoCuenta): boolean {
  if (!asignacionValida(a)) return false;
  if (permiso.startsWith("liquidacion:")) return permisosLiquidacion[a.rol]?.includes(permiso as PermisoLiquidacion) ?? false;
  if (permiso.startsWith("cuenta:")) return permisosCuenta[a.rol]?.includes(permiso as PermisoCuenta) ?? false;
  if (permiso.startsWith("agenda:")) return permisosAgenda[a.rol]?.includes(permiso as PermisoAgenda) ?? false;
  if (permiso.startsWith("comision:")) return permisosComision[a.rol]?.includes(permiso as PermisoComision) ?? false;
  if (permiso.startsWith("reporte:")) return permisosReporte[a.rol]?.includes(permiso as PermisoReporte) ?? false;
  if (permiso.startsWith("gasto:")) return permisosGasto[a.rol]?.includes(permiso as PermisoGasto) ?? false;
  if (permiso.startsWith("venta:") || permiso.startsWith("caja:")) return permisosVenta[a.rol]?.includes(permiso as PermisoVenta) ?? false;
  if (permisosIncidencias[a.rol]?.includes(permiso as Permiso)) return true;
  return permisos[a.rol]?.includes(permiso as Permiso) ?? false;
}
export class AccesoDenegado extends Error {
  constructor() { super("Acceso denegado"); this.name = "AccesoDenegado"; }
}

/** Resuelve a qué franquiciado pertenece una sede de la organización (undefined si no es de ella). */
export type FranquiciadoDeSede = (sedeId: string) => string | undefined;

/** ¿El alcance de la asignación del actor contiene la sede indicada? */
export function cubreSede(actor: Asignacion, sedeId: string, franquiciadoDe: FranquiciadoDeSede): boolean {
  if (!asignacionValida(actor)) return false;
  const franquiciado = franquiciadoDe(sedeId);
  if (franquiciado === undefined) return false;
  if (actor.alcance === "ORGANIZACION") return true;
  if (actor.alcance === "FRANQUICIADO") return actor.franquiciadoId === franquiciado;
  if (actor.alcance === "SEDE") return actor.sedeId === sedeId;
  return false;
}

/**
 * Delegación de roles. Nadie concede más de lo que alcanza:
 * - MASTER_FRANQUICIADOR concede cualquier rol de su organización.
 * - FRANQUICIADO concede ADMIN_SEDE y RECEPCIONISTA solo en sedes propias.
 * - PROFESIONAL tiene alcance PROPIO, sin sede: en Usuarios solo lo concede el master. Desde la ficha
 *   de la profesional también lo dan el franquiciado y la administración de sede que cubren todas sus
 *   sedes (ver administraAccesoProfesional).
 * - ADMIN_SEDE y RECEPCIONISTA no conceden roles.
 * La misma regla rige para revocar.
 */
export function puedeOtorgar(actores: readonly Asignacion[], objetivo: Asignacion, franquiciadoDe: FranquiciadoDeSede): boolean {
  if (!asignacionValida(objetivo)) return false;
  if (objetivo.alcance === "SEDE" && franquiciadoDe(objetivo.sedeId!) === undefined) return false;
  return actores.some(a => {
    if (!tienePermiso(a, "usuario:administrar")) return false;
    if (a.rol === "MASTER_FRANQUICIADOR") return true;
    if (a.rol === "FRANQUICIADO") return (objetivo.rol === "ADMIN_SEDE" || objetivo.rol === "RECEPCIONISTA") && cubreSede(a, objetivo.sedeId!, franquiciadoDe);
    return false;
  });
}

/**
 * L01 etapa 2 (definido con el usuario el 2026-12-05): ¿puede el actor dar o quitar a una profesional el acceso a
 * «Mis comisiones» (el rol Profesional vinculado a su ficha) y mandarle la invitación? El master, siempre. El
 * franquiciado y la administración de sede (comision:configurar), solo si cubren **todas** las sedes de la
 * profesional: así nadie le quita el acceso a una profesional que también trabaja en una sede ajena.
 */
export function administraAccesoProfesional(actores: readonly Asignacion[], sedesProfesional: readonly string[], franquiciadoDe: FranquiciadoDeSede): boolean {
  if (actores.some(a => a.rol === "MASTER_FRANQUICIADOR" && tienePermiso(a, "usuario:administrar") && asignacionValida(a))) return true;
  if (!sedesProfesional.length) return false;
  return sedesProfesional.every(sedeId => actores.some(a => (a.rol === "FRANQUICIADO" || a.rol === "ADMIN_SEDE") && tienePermiso(a, "comision:configurar") && cubreSede(a, sedeId, franquiciadoDe)));
}

/**
 * Un usuario solo puede administrarse (desactivar, invitar) si TODAS sus asignaciones están
 * dentro de lo que el actor puede conceder. Sin asignaciones, solo el master lo administra.
 */
export function administraUsuario(actores: readonly Asignacion[], objetivo: readonly Asignacion[], franquiciadoDe: FranquiciadoDeSede): boolean {
  if (!objetivo.length) return actores.some(a => a.rol === "MASTER_FRANQUICIADOR" && tienePermiso(a, "usuario:administrar"));
  return objetivo.every(o => puedeOtorgar(actores, o, franquiciadoDe));
}

/** Visibilidad de un usuario en listados: alguna de sus asignaciones cae en el alcance de lectura del actor. */
export function veUsuario(actores: readonly Asignacion[], objetivo: readonly Asignacion[], franquiciadoDe: FranquiciadoDeSede): boolean {
  return actores.some(a => {
    if (!tienePermiso(a, "usuario:leer")) return false;
    if (a.alcance === "ORGANIZACION") return true;
    return objetivo.some(o => {
      if (o.alcance === "SEDE") return cubreSede(a, o.sedeId!, franquiciadoDe);
      if (o.alcance === "FRANQUICIADO") return a.alcance === "FRANQUICIADO" && a.franquiciadoId === o.franquiciadoId;
      return false;
    });
  });
}

/** Crear sedes o cambiar su estado exige alcance sobre el franquiciado propietario. */
export function puedeCrearSede(actores: readonly Asignacion[], franquiciadoId: string): boolean {
  return actores.some(a => tienePermiso(a, "sede:crear") && (a.alcance === "ORGANIZACION" || a.franquiciadoId === franquiciadoId));
}

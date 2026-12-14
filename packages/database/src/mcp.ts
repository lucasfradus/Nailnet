import { tienePermiso, type Permiso, type PermisoComision, type PermisoGasto, type PermisoReporte, type PermisoVenta, type Rol } from "@nailnet/domain";
import type { Database } from "./client.ts";
import { asignacionesActor, sedesConPermiso } from "./access.ts";

// Datos de las tools del conector MCP (D24, doc 38). Ninguna decide permisos: leen lo que ya da access.ts.

const ROLES: Record<Rol, string> = { MASTER_FRANQUICIADOR: "Master franquiciador", FRANQUICIADO: "Franquiciado", ADMIN_SEDE: "Administración de sede", RECEPCIONISTA: "Recepción", PROFESIONAL: "Profesional" };

// Qué se puede hacer en el sistema, en el lenguaje del manual. El orden es el de la operación del día.
const CAPACIDADES: readonly [Permiso | PermisoGasto | PermisoVenta | PermisoReporte | PermisoComision, string][] = [
  ["sede:leer", "Ver las sedes, el catálogo, las profesionales y la agenda"],
  ["reserva:gestionar", "Dar, mover y cancelar turnos"],
  ["caja:operar", "Abrir y cerrar la caja"],
  ["venta:registrar", "Cobrar y registrar ventas"],
  ["venta:anular", "Anular ventas"],
  ["cliente:leer", "Ver las fichas de las clientas"],
  ["cliente:editar", "Editar datos de contacto y observaciones de las clientas"],
  ["gasto:registrar", "Registrar gastos de la sede"],
  ["stock:consumir", "Registrar consumo interno de productos"],
  ["stock:gestionar", "Registrar compras, ajustes y transferencias de stock"],
  ["catalogo:precios", "Cambiar precio, duración y seña de los servicios en la sede"],
  ["catalogo:sede", "Crear servicios propios de la sede"],
  ["catalogo:administrar", "Administrar el catálogo general de servicios"],
  ["profesional:administrar", "Cargar francos, licencias, vacaciones y jornadas de las profesionales"],
  ["sede:administrar", "Cambiar datos, horarios y feriados de la sede"],
  ["reporte:leer", "Ver los reportes"],
  ["comision:leer", "Ver las comisiones de las profesionales"],
  ["comision:propia", "Ver tus propias comisiones"],
  ["incidencia:gestionar", "Revisar incidencias de pagos, emails y trabajos"],
  ["usuario:administrar", "Dar de alta personas del equipo y asignarles roles"],
];

/**
 * `mis_permisos`: rol, sedes y qué puede hacer el usuario en la organización de la conexión. Lanza
 * AccesoDenegado si la membresía ya no vale.
 */
export async function misPermisos(db: Database, usuarioId: string, organizacionId: string) {
  const actor = await asignacionesActor(db, usuarioId, organizacionId);
  const [organizacion, asignaciones, { sedes }] = await Promise.all([
    db.organizacion.findUniqueOrThrow({ where: { id: organizacionId }, select: { nombre: true } }),
    db.asignacionRol.findMany({ where: { usuarioId, organizacionId }, select: { rol: true, alcance: true, sede: { select: { nombre: true } }, franquiciado: { select: { nombre: true } } }, orderBy: { rol: "asc" } }),
    sedesConPermiso(db, usuarioId, organizacionId, "sede:leer"),
  ]);
  const roles = asignaciones.map(a => ({
    rol: ROLES[a.rol],
    alcance: a.alcance === "ORGANIZACION" ? "toda la organización" : a.alcance === "FRANQUICIADO" ? `las sedes de ${a.franquiciado?.nombre ?? "su franquiciado"}` : a.alcance === "SEDE" ? `la sede ${a.sede?.nombre ?? ""}`.trim() : "lo propio",
  }));
  const puede: string[] = [];
  const noPuede: string[] = [];
  for (const [permiso, texto] of CAPACIDADES) (actor.some(a => tienePermiso(a, permiso)) ? puede : noPuede).push(texto);
  return { organizacion: organizacion.nombre, roles, sedes: sedes.map(s => s.nombre).sort((a, b) => a.localeCompare(b, "es")), puede, noPuede };
}

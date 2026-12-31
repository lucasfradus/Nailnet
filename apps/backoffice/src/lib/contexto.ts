import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AccesoDenegado, puedeCrearSede, tienePermiso } from "@nailnet/domain";
import { asignacionesActor, listarSedes } from "@nailnet/database/access";
import { resumenAcceso } from "@nailnet/database/auth";
import { ingresoStaffPendiente } from "@nailnet/database/consentimiento-staff";
import { db } from "./db";
import { requerirSesion } from "./sesion";

export const COOKIE_ORGANIZACION = "nailnet_organizacion";
export const COOKIE_SEDE = "nailnet_sede";
export const RUTA_FIRMAR_CONSENTIMIENTO = "/firmar-consentimiento";

/** La organización elegida (cookie) o la primera, sin pasar por el resto del contexto. Para pantallas fuera del panel. */
export async function organizacionElegida(usuarioId: string) {
  const membresias = await resumenAcceso(db(), usuarioId);
  const pedida = (await cookies()).get(COOKIE_ORGANIZACION)?.value;
  return (membresias.find(m => m.organizacion.id === pedida) ?? membresias[0])?.organizacion ?? null;
}
const ROLES_ASISTENTE = new Set<string>(["MASTER_FRANQUICIADOR", "FRANQUICIADO", "ADMIN_SEDE"]);

/**
 * Contexto del panel. Organización y sede elegidas son solo filtros visuales: se validan contra el
 * alcance en cada request y un valor que ya no corresponde se ignora, nunca amplía resultados. Cada
 * operación vuelve a autorizar en el repositorio. Siempre hay una sede elegida si el usuario tiene
 * alguna: sin cookie válida se usa la primera (activas, por nombre), y todas las pantallas filtran por ella.
 */
export const contextoPanel = cache(async () => {
  const sesion = await requerirSesion();
  const usuarioId = sesion.usuario.id;
  const membresias = await resumenAcceso(db(), usuarioId);
  const almacen = await cookies();
  const pedida = almacen.get(COOKIE_ORGANIZACION)?.value;
  const organizacion = (membresias.find(m => m.organizacion.id === pedida) ?? membresias[0])?.organizacion;
  if (!organizacion) return { sesion, organizaciones: [], organizacion: null, sedes: [], sede: null, puede: sinPermisos };
  // Doc 47: el staff no usa el panel hasta firmar el consentimiento vigente y subir las fotos del DNI (doc 56). Va acá y no solo en el layout porque
  // pantallas y Server Actions pasan todas por este contexto: un POST directo a una acción también queda frenado.
  if (await ingresoStaffPendiente(db(), usuarioId, organizacion.id)) redirect(RUTA_FIRMAR_CONSENTIMIENTO);

  const actor = await asignacionesActor(db(), usuarioId, organizacion.id);
  const sedes = await listarSedes(db(), usuarioId, organizacion.id).catch(e => { if (e instanceof AccesoDenegado) return []; throw e; });
  const sede = sedes.find(s => s.id === almacen.get(COOKIE_SEDE)?.value) ?? sedes[0] ?? null;
  const ficha = await db().profesional.findFirst({ where: { organizacionId: organizacion.id, usuarioId }, select: { atiendeTurnos: true } });
  // Doc 42: a quien está marcado como «no atiende turnos» no se le muestra «Mis turnos» (siempre estaría vacío).
  const conAgendaPropia = actor.some(a => tienePermiso(a, "agenda:propia")) && ficha?.atiendeTurnos !== false;
  const puede = {
    verSedes: actor.some(a => tienePermiso(a, "sede:leer")),
    editarSedes: actor.some(a => tienePermiso(a, "sede:administrar")),
    crearSedes: actor.some(a => tienePermiso(a, "sede:crear")),
    administrarFranquiciados: actor.some(a => tienePermiso(a, "franquiciado:administrar")),
    verUsuarios: actor.some(a => tienePermiso(a, "usuario:leer")),
    administrarUsuarios: actor.some(a => tienePermiso(a, "usuario:administrar")),
    verClientes: actor.some(a => tienePermiso(a, "cliente:leer")),
    editarClientes: actor.some(a => tienePermiso(a, "cliente:editar")),
    administrarConsentimientos: actor.some(a => tienePermiso(a, "consentimiento:administrar")),
    administrarCatalogo: actor.some(a => tienePermiso(a, "catalogo:administrar")),
    verGastos: actor.some(a => tienePermiso(a, "gasto:leer")),
    verStock: actor.some(a => tienePermiso(a, "stock:leer")),
    verVentas: actor.some(a => tienePermiso(a, "venta:leer")),
    verCaja: actor.some(a => tienePermiso(a, "caja:leer")),
    // Doc 66: los saldos de todas las cajas, solo el dueño.
    verCajas: actor.some(a => tienePermiso(a, "cuenta:leer")),
    verReportes: actor.some(a => tienePermiso(a, "reporte:leer")),
    // Doc 70: resultado, cashflow y posición de cajas, solo el dueño.
    verFinanzas: actor.some(a => tienePermiso(a, "reporte:financiero")),
    // L01 (doc 33): la administración ve las comisiones de su sede; la profesional, las suyas.
    verComisiones: actor.some(a => tienePermiso(a, "comision:leer")),
    misComisiones: actor.some(a => tienePermiso(a, "comision:propia")),
    // Doc 42: el staff ve sus próximos turnos.
    misTurnos: conAgendaPropia,
    // Doc 63: el staff le deja notas a la administración; a ella le llegan como incidencias.
    misNotas: actor.some(a => tienePermiso(a, "comision:propia")),
    // Doc 61: los uniformes de la sede, quien administra las fichas; el propio, quien tiene una ficha con su usuario.
    verUniformes: actor.some(a => tienePermiso(a, "profesional:administrar")),
    miUniforme: !!ficha,
    administrarPrendas: actor.some(a => tienePermiso(a, "producto:administrar")),
    // Página «Asistente» (doc 38): solo la administración; recepción y staff pueden conectarlo desde Mi cuenta.
    usarAsistente: actor.some(a => ROLES_ASISTENTE.has(a.rol)),
    crearSedeEn: (franquiciadoId: string) => puedeCrearSede(actor, franquiciadoId),
  };
  return { sesion, organizaciones: membresias.map(m => m.organizacion), organizacion, sedes, sede, puede, asignaciones: membresias.find(m => m.organizacion.id === organizacion.id)?.asignaciones ?? [] };
});

const sinPermisos = { verSedes: false, editarSedes: false, crearSedes: false, administrarFranquiciados: false, verUsuarios: false, administrarUsuarios: false, verClientes: false, editarClientes: false, administrarConsentimientos: false, administrarCatalogo: false, verGastos: false, verStock: false, verVentas: false, verCaja: false, verCajas: false, verReportes: false, verFinanzas: false, verComisiones: false, misComisiones: false, misTurnos: false, misNotas: false, verUniformes: false, miUniforme: false, administrarPrendas: false, usarAsistente: false, crearSedeEn: () => false };

export async function requerirOrganizacion() {
  const ctx = await contextoPanel();
  if (!ctx.organizacion) throw new AccesoDenegado();
  return { ...ctx, organizacion: ctx.organizacion };
}

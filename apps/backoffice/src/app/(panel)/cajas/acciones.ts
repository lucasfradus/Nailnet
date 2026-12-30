"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { actualizarCuenta, crearCuenta, guardarCondicionCuenta, guardarCondicionMedio, registrarAjuste, registrarAporte, registrarPase, revertirMovimientoCuenta, revertirPase } from "@nailnet/database/cuentas";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

// Doc 66. Acciones delgadas: actor y organización salen de la sesión; los IDs del formulario solo indican el objetivo
// y el repositorio vuelve a autorizarlos contra el alcance.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

async function ejecutar(fn: (actorId: string, organizacionId: string) => Promise<unknown>, exito: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await fn(sesion.usuario.id, organizacion.id);
    revalidatePath("/cajas", "layout");
    revalidatePath("/caja", "layout");
    return { ok: exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

export async function accionPase(_: Estado, f: FormData) {
  return ejecutar((a, o) => registrarPase(db(), a, o, { sedeId: texto(f, "sedeId"), origenId: texto(f, "origenId"), destinoId: texto(f, "destinoId"), monto: texto(f, "monto"), motivo: texto(f, "motivo") }), "Pase registrado");
}
export async function accionAnularPase(_: Estado, f: FormData) {
  return ejecutar((a, o) => revertirPase(db(), a, o, texto(f, "paseId"), texto(f, "motivo")), "Pase anulado");
}
export async function accionAporte(_: Estado, f: FormData) {
  return ejecutar((a, o) => registrarAporte(db(), a, o, { cuentaId: texto(f, "cuentaId"), monto: texto(f, "monto"), aportante: texto(f, "aportante"), motivo: texto(f, "motivo") }), "Aporte registrado");
}
export async function accionAjuste(_: Estado, f: FormData) {
  return ejecutar((a, o) => registrarAjuste(db(), a, o, { cuentaId: texto(f, "cuentaId"), monto: texto(f, "monto"), motivo: texto(f, "motivo") }), "Ajuste registrado");
}
export async function accionAnularMovimiento(_: Estado, f: FormData) {
  return ejecutar((a, o) => revertirMovimientoCuenta(db(), a, o, texto(f, "movimientoId"), texto(f, "motivo")), "Movimiento anulado");
}
export async function accionCrearCuenta(_: Estado, f: FormData) {
  return ejecutar((a, o) => crearCuenta(db(), a, o, { sedeId: texto(f, "sedeId"), nombre: texto(f, "nombre"), tipo: texto(f, "tipo") }), "Caja creada");
}
export async function accionRenombrarCuenta(_: Estado, f: FormData) {
  return ejecutar((a, o) => actualizarCuenta(db(), a, o, texto(f, "cuentaId"), { nombre: texto(f, "nombre") }), "Nombre guardado");
}
export async function accionEstadoCuenta(_: Estado, f: FormData) {
  const activa = texto(f, "activa") === "true";
  return ejecutar((a, o) => actualizarCuenta(db(), a, o, texto(f, "cuentaId"), { activa }), activa ? "Caja reactivada" : "Caja desactivada");
}
export async function accionCondicionMedio(_: Estado, f: FormData) {
  return ejecutar((a, o) => guardarCondicionMedio(db(), a, o, { medioPagoId: texto(f, "medioPagoId"), cuentaId: texto(f, "cuentaId") || null, comision: texto(f, "comision"), dias: texto(f, "dias"), desde: texto(f, "desde") }), "Guardado");
}
export async function accionCondicionCuenta(_: Estado, f: FormData) {
  return ejecutar((a, o) => guardarCondicionCuenta(db(), a, o, { cuentaId: texto(f, "cuentaId"), cashback: texto(f, "cashback"), sobre: texto(f, "sobre"), desde: texto(f, "desde") }), "Cashback guardado");
}

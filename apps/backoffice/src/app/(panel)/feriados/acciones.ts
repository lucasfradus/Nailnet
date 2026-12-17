"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { aMinutos } from "@nailnet/domain/agenda";
import { DatosInvalidos } from "@nailnet/database/access";
import { TurnosAfectados, crearExcepcion, eliminarExcepcion, type TurnoAfectado } from "@nailnet/database/profesionales";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";

// Configuración › Feriados (doc 15). Acciones delgadas: actor y organización salen de la sesión; el
// repositorio vuelve a autorizar la sede (sede:administrar).
export type EstadoFeriado = { ok?: string; error?: string; turnos?: TurnoAfectado[] } | undefined;
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

async function ejecutar(fn: (actorId: string, organizacionId: string) => Promise<void>, exito: string): Promise<EstadoFeriado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await fn(sesion.usuario.id, organizacion.id);
    revalidatePath("/feriados");
    return { ok: exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    // Los turnos que pisa el feriado vuelven en la respuesta para reprogramarlos desde la misma pantalla.
    if (e instanceof TurnosAfectados) return { error: `El feriado pisa ${e.turnos.length === 1 ? "un turno tomado" : `${e.turnos.length} turnos tomados`}. Reprogramalos o cancelalos y volvé a cargarlo.`, turnos: e.turnos };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

/** Tipos: «todo» (cerrado todo el día), «desde» (cerrado desde HH:MM), «hasta» (cerrado hasta HH:MM). */
export async function accionCrearFeriado(_: EstadoFeriado, form: FormData): Promise<EstadoFeriado> {
  const tipo = texto(form, "tipo");
  const hora = aMinutos(texto(form, "hora"));
  return ejecutar(async (actor, org) => {
    if (tipo !== "todo" && tipo !== "desde" && tipo !== "hasta") throw new DatosInvalidos("Elegí el tipo de feriado");
    if (tipo !== "todo" && hora === null) throw new DatosInvalidos("Indicá la hora");
    const rango = tipo === "todo" ? null : tipo === "desde" ? { inicio: hora!, fin: 1440 } : { inicio: 0, fin: hora! };
    if (rango && rango.inicio >= rango.fin) throw new DatosInvalidos(tipo === "desde" ? "Para cerrar desde las 00:00 elegí «Cerrado todo el día»" : "Indicá una hora mayor a 00:00");
    await crearExcepcion(db(), actor, org, { sedeId: texto(form, "sedeId"), fecha: texto(form, "fecha"), rango, cierreParcial: rango !== null, motivo: texto(form, "motivo") });
  }, "Feriado cargado");
}

export async function accionQuitarFeriado(_: EstadoFeriado, form: FormData): Promise<EstadoFeriado> {
  return ejecutar((actor, org) => eliminarExcepcion(db(), actor, org, texto(form, "excepcionId")), "Feriado quitado");
}

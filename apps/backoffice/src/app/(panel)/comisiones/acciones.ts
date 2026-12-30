"use server";
import { revalidatePath } from "next/cache";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { desvincularUsuarioProfesional, eliminarReglaComision, guardarReglaComision, invitarProfesional, restablecerProfesional, vincularUsuarioProfesional } from "@nailnet/database/comisiones";
import { llaveroEntorno } from "@nailnet/database/configuracion";
import { CifradoNoConfigurado, type Llavero } from "@nailnet/domain/secretos";
import { recuperacionPorEmail } from "@/lib/emails";
import { urlBackoffice } from "@/lib/red";
import { aprobarLiquidacion, cargarLiquidacion, pagarLiquidacion, rechazarLiquidacion } from "@nailnet/database/liquidaciones";
import { anularAdelanto, responderAdelanto } from "@nailnet/database/adelantos";
import { aprobarSolicitudAdelanto, cancelarSolicitudAdelanto, pagarSolicitudAdelanto, rechazarSolicitudAdelanto, solicitarAdelanto } from "@nailnet/database/solicitudes-adelanto";
import { corregirSalida, guardarConfiguracionLiquidacion, guardarModalidad } from "@nailnet/database/sueldos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";

// L01 (doc 33). Acciones delgadas: actor y organización salen de la sesión validada; los IDs del formulario
// solo indican el objetivo y el repositorio vuelve a autorizarlos contra el alcance.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

async function ejecutar(fn: (actorId: string, organizacionId: string) => Promise<unknown>, exito: string, profesionalId: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    await fn(sesion.usuario.id, organizacion.id);
    revalidatePath(`/profesionales/${profesionalId}`);
    revalidatePath("/comisiones", "layout");
    revalidatePath("/cajas", "layout");
    revalidatePath("/");
    return { ok: exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

export async function accionGuardarRegla(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => guardarReglaComision(db(), actor, org, profesionalId, { objetivo: texto(form, "objetivo"), porcentaje: texto(form, "porcentaje") }), "Comisión guardada", profesionalId);
}

export async function accionEliminarRegla(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => eliminarReglaComision(db(), actor, org, texto(form, "reglaId")), "Regla quitada", profesionalId);
}

export async function accionVincularUsuario(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => vincularUsuarioProfesional(db(), actor, org, profesionalId, texto(form, "email")), "Acceso creado. Mandale la invitación para que elija la contraseña.", profesionalId);
}

// ─── Liquidaciones (etapa 2; aprobación, doc 42) ───────────────────────────────

/** La administración carga la liquidación del período (queda pendiente de aprobación) y va a su detalle. */
export async function accionCargarLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  let id = "";
  const r = await ejecutar(async (actor, org) => { id = (await cargarLiquidacion(db(), actor, org, { sedeId: texto(form, "sedeId"), profesionalId, desde: texto(form, "desde"), hasta: texto(form, "hasta"), ajusteMonto: texto(form, "ajuste"), ajusteMotivo: texto(form, "motivo") })).id; }, "Liquidación cargada", profesionalId);
  if (r?.error) return r;
  redirect(`/comisiones/liquidaciones/${id}`);
}

/** Doc 66: entera o en partes, desde la caja elegida («» = ninguna). */
export async function accionPagarLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  let falta = 0n;
  const r = await ejecutar(async (actor, org) => { falta = (await pagarLiquidacion(db(), actor, org, texto(form, "liquidacionId"), { medioPago: texto(form, "medioPago"), cuentaId: texto(form, "cuentaId") || null, monto: texto(form, "monto") })).falta; },
    "Liquidación pagada: el gasto quedó registrado en la sede", texto(form, "profesionalId"));
  return r?.ok && falta > 0n ? { ok: `Pago registrado. Faltan ${formatoPesos(falta)}` } : r;
}

export async function accionAprobarLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => aprobarLiquidacion(db(), actor, org, texto(form, "liquidacionId")), "Liquidación aprobada: ya se puede pagar", texto(form, "profesionalId"));
}

export async function accionRechazarLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => rechazarLiquidacion(db(), actor, org, texto(form, "liquidacionId"), texto(form, "motivo")), "Liquidación rechazada: sus servicios se pueden volver a liquidar", texto(form, "profesionalId"));
}

// ─── Sueldo y horas (doc 42, etapa 5) ──────────────────────────────────────────

/** El dueño define la modalidad de pago de la persona en la sede desde una fecha. */
export async function accionGuardarModalidad(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => guardarModalidad(db(), actor, org, {
    sedeId: texto(form, "sedeId"), profesionalId, tipo: texto(form, "tipo"), sueldoMensual: texto(form, "sueldoMensual"), tarifaHora: texto(form, "tarifaHora"),
    importeSemanal: texto(form, "importeSemanal"), toleranciaMinutos: texto(form, "toleranciaMinutos"), desde: texto(form, "desde"), hasta: texto(form, "hasta"),
  }), "Modalidad de pago guardada", profesionalId);
}

/** El dueño define desde cuándo y cada cuánto se liquida en la sede (doc 62). */
export async function accionGuardarConfiguracionLiquidacion(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => guardarConfiguracionLiquidacion(db(), actor, org, { sedeId: texto(form, "sedeId"), arranque: texto(form, "arranque"), frecuencia: texto(form, "frecuencia") }), "Guardado", "");
}

/** Corrige la salida de una presencia que quedó sin marcar (o mal marcada) para poder liquidar las horas. */
export async function accionCorregirSalida(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => corregirSalida(db(), actor, org, texto(form, "presenciaId"), texto(form, "hora")), "Salida corregida", texto(form, "profesionalId"));
}

// ─── Adelantos (doc 42, etapa 4; pedidos, doc 55) ──────────────────────────────

/** Pide un adelanto: el staff para sí (sin `profesionalId`) o la administración por esa persona. Espera al dueño. */
export async function accionPedirAdelanto(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => solicitarAdelanto(db(), actor, org, { sedeId: texto(form, "sedeId"), profesionalId: profesionalId || null, monto: texto(form, "monto"), motivo: texto(form, "motivo") }),
    "Pedido enviado: falta que lo apruebe el dueño", profesionalId);
}

export async function accionAprobarAdelanto(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => aprobarSolicitudAdelanto(db(), actor, org, texto(form, "solicitudId")), "Aprobado: la administración ya lo puede pagar", texto(form, "profesionalId"));
}

export async function accionRechazarAdelanto(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => rechazarSolicitudAdelanto(db(), actor, org, texto(form, "solicitudId"), texto(form, "motivo")), "Pedido rechazado", texto(form, "profesionalId"));
}

export async function accionCancelarAdelanto(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => cancelarSolicitudAdelanto(db(), actor, org, texto(form, "solicitudId")), "Pedido cancelado", texto(form, "profesionalId"));
}

/** La administración paga un pedido aprobado: sale con su gasto, de la caja elegida (doc 66). */
export async function accionPagarAdelanto(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => pagarSolicitudAdelanto(db(), actor, org, texto(form, "solicitudId"), { medioPago: texto(form, "medioPago"), cuentaId: texto(form, "cuentaId") || null }),
    "Adelanto pagado, con su gasto en la sede", texto(form, "profesionalId"));
}

export async function accionAnularAdelanto(_: Estado, form: FormData): Promise<Estado> {
  return ejecutar((actor, org) => anularAdelanto(db(), actor, org, texto(form, "adelantoId"), texto(form, "motivo")), "Adelanto anulado, con su gasto", texto(form, "profesionalId"));
}

/** El staff confirma que recibió el adelanto, o avisa que no. */
export async function accionResponderAdelanto(_: Estado, form: FormData): Promise<Estado> {
  const recibido = texto(form, "recibido") === "si";
  return ejecutar((actor, org) => responderAdelanto(db(), actor, org, texto(form, "adelantoId"), recibido),
    recibido ? "Listo: se descuenta en tu próxima liquidación" : "Avisamos a la administración que no lo recibiste", "");
}

/**
 * Invitación de la profesional para que elija su contraseña. Igual que en Usuarios: con envío de emails el enlace
 * va solo a su email; sin envío (apagado, o desarrollo sin llavero) se muestra una vez a quien lo generó.
 */
export async function accionInvitarProfesional(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  let mensaje = "";
  const r = await ejecutar(async (actor, org) => {
    const enlace = (token: string) => `${urlBackoffice()}/restablecer#${token}`;
    let llavero: Llavero | null = null;
    if (recuperacionPorEmail()) try { llavero = llaveroEntorno(); } catch (e) { if (!(e instanceof CifradoNoConfigurado) || process.env.NODE_ENV === "production") throw e; }
    const inv = await invitarProfesional(db(), actor, org, profesionalId, llavero ? { enlace, llavero } : undefined);
    const vence = inv.expiraEn.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
    mensaje = inv.token ? `Enlace de activación (vence ${vence}): ${enlace(inv.token)}` : `Le enviamos a ${inv.email} el enlace para elegir su contraseña (vence ${vence}). Si generás otro, el anterior deja de valer.`;
  }, "", profesionalId);
  return r?.error ? r : { ok: mensaje };
}

/**
 * Restablecimiento de la contraseña de una profesional ya activada. Como en Usuarios, el enlace va solo a su email:
 * sin envío de emails no se ofrece (mostrárselo a quien lo pide le permitiría tomar la cuenta). Sin llavero en
 * desarrollo, va a la consola del servidor.
 */
export async function accionRestablecerProfesional(_: Estado, form: FormData): Promise<Estado> {
  if (!recuperacionPorEmail()) return { error: "El envío de emails no está habilitado; esa persona no recibiría el enlace" };
  const profesionalId = texto(form, "profesionalId");
  let mensaje = "";
  const r = await ejecutar(async (actor, org) => {
    const enlace = (token: string) => `${urlBackoffice()}/restablecer#${token}`;
    let llavero: Llavero | null = null;
    try { llavero = llaveroEntorno(); } catch (e) { if (!(e instanceof CifradoNoConfigurado) || process.env.NODE_ENV === "production") throw e; }
    const res = await restablecerProfesional(db(), actor, org, profesionalId, llavero ? { enlace, llavero } : undefined);
    if (res.token) console.info(`[desarrollo, sin NAILNET_CLAVES_CIFRADO] Enlace de restablecimiento para ${res.email}: ${enlace(res.token)}`);
    mensaje = `Le enviamos a ${res.email} un enlace para elegir una nueva contraseña (vence en 30 minutos). Su contraseña actual sigue valiendo hasta que la cambie.`;
  }, "", profesionalId);
  return r?.error ? r : { ok: mensaje };
}

export async function accionDesvincularUsuario(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  return ejecutar((actor, org) => desvincularUsuarioProfesional(db(), actor, org, profesionalId), "Acceso quitado", profesionalId);
}

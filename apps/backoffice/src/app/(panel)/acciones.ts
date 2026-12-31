"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { AccesoDenegado, type Asignacion } from "@nailnet/domain";
import { DatosInvalidos, actualizarSede, cambiarEstadoSede, crearFranquiciado, crearSede, listarSedes, zonaHorariaValida } from "@nailnet/database/access";
import { guardarPortadaSede } from "@nailnet/database/portada-sede";
import { cambiarEstadoUsuario, cambiarRol, crearUsuario, editarUsuario, emitirInvitacion, otorgarRol, revocarRol, solicitarRestablecimiento } from "@nailnet/database/usuarios";
import { llaveroEntorno } from "@nailnet/database/configuracion";
import type { Llavero } from "@nailnet/domain/secretos";
import { recuperacionPorEmail } from "@/lib/emails";
import { actualizarConfiguracionOrganizacion, actualizarConfiguracionSede, configurarCancelacionOnline, configurarSenaRecepcion, eliminarConfiguracionFiscal, eliminarCredencial, exigirGestionCredenciales, guardarConfiguracionFiscal, guardarCredencial, guardarFacturaAutomatica, probarCredencialFacturante } from "@nailnet/database/configuracion";
import { ErrorFacturante, probarConexion } from "@nailnet/integrations/facturante";
import { ambientePagos } from "@nailnet/database/pagos";
import { crearMedioPago, guardarMediosPago } from "@nailnet/database/medios-pago";
import { CifradoNoConfigurado } from "@nailnet/domain/secretos";
import { PARAMETROS, type Parametro } from "@nailnet/domain/configuracion";
import type { DatosCliente, TipoConsentimiento } from "@nailnet/domain/clientes";
import { actualizarAlergias, actualizarCliente, actualizarObservaciones, crearCliente, publicarConsentimiento, registrarConsentimiento, vincularCliente } from "@nailnet/database/clientes";
import { guardarNotaAtencion } from "@nailnet/database/historial-cliente";
import { anularFirmaStaff, publicarConsentimientoStaff } from "@nailnet/database/consentimiento-staff";
import type { Sena, TipoSena, Universo } from "@nailnet/domain/catalogo";
import { guardarCategoria, guardarSkill, guardarTipoRecurso, guardarImagenServicio, guardarImagenServicioSede, guardarServicio, guardarServicioSede, guardarSimultaneos, renombrarServicio } from "@nailnet/database/catalogo";
import { aMinutos, aUtc, validarFecha } from "@nailnet/domain/agenda";
import { CAMPOS_LEGAJO } from "@nailnet/domain/personal";
import { subirFotosDni } from "@nailnet/database/fotos-dni";
import { guardarLegajo } from "@nailnet/database/legajo-staff";
import { archivosDni } from "@/lib/fotos-dni";
import { actualizarProfesional, guardarFotoProfesional, cambiarEstadoRecurso, crearBloqueo, crearProfesional, crearRecurso, eliminarBloqueo, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos, vincularSede } from "@nailnet/database/profesionales";
import { ConfiguracionIncompleta } from "@nailnet/database/disponibilidad";
import { reemplazarReglasComision } from "@nailnet/database/comisiones";
import { TurnoNoDisponible, cancelarReserva, marcarAtendida, marcarAusente, reprogramarReserva, tomarTurno } from "@nailnet/database/reservas";
import { db } from "@/lib/db";
import { urlBackoffice } from "@/lib/red";
import { COOKIE_ORGANIZACION, COOKIE_SEDE, requerirOrganizacion } from "@/lib/contexto";
import { aplicacionMercadoPago, iniciarVinculacion } from "@/lib/mercadopago";
import type { Estado } from "@/components/formulario";

// Cada acción obtiene actor y organización de la sesión validada; los IDs del formulario solo
// indican el objetivo y el repositorio vuelve a autorizarlos.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };
const produccion = process.env.NODE_ENV === "production";

async function ejecutar(ruta: string, fn: (actorId: string, organizacionId: string) => Promise<string | void>, exito: string): Promise<Estado> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    const mensaje = await fn(sesion.usuario.id, organizacion.id);
    revalidatePath(ruta);
    return { ok: mensaje || exito };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

// Las acciones de usuarios se usan en la lista y en la ficha (/usuarios/[id]): se refrescan ambas.
function ejecutarUsuarios(fn: (actorId: string, organizacionId: string) => Promise<string | void>, exito: string) {
  return ejecutar("/usuarios", async (actor, org) => { const mensaje = await fn(actor, org); revalidatePath("/usuarios", "layout"); return mensaje; }, exito);
}

/** Codifica una asignación ofrecida en un <select>; el servidor la valida completa al recibirla. */
function leerAsignacion(valor: string): Asignacion {
  const [rol, alcance, franquiciadoId, sedeId] = valor.split("|");
  return { rol, alcance, franquiciadoId: franquiciadoId || null, sedeId: sedeId || null } as Asignacion;
}

export async function elegirContexto(form: FormData) {
  const { sesion, organizaciones } = await requerirOrganizacion();
  const almacen = await cookies();
  const opciones = { httpOnly: true, secure: produccion, sameSite: "lax" as const, path: "/" };
  const organizacionId = texto(form, "organizacionId");
  if (organizacionId) {
    if (!organizaciones.some(o => o.id === organizacionId)) throw new AccesoDenegado();
    almacen.set(COOKIE_ORGANIZACION, organizacionId, opciones);
    almacen.delete(COOKIE_SEDE);
  }
  const sedeId = texto(form, "sedeId");
  if (form.has("sedeId")) {
    if (!sedeId) almacen.delete(COOKIE_SEDE);
    else {
      // Rechaza una sede fuera de alcance en lugar de ignorarla en silencio.
      const actual = organizacionId || almacen.get(COOKIE_ORGANIZACION)?.value || organizaciones[0]!.id;
      await listarSedes(db(), sesion.usuario.id, actual, { sedeId });
      almacen.set(COOKIE_SEDE, sedeId, opciones);
    }
  }
  revalidatePath("/", "layout");
}

export async function accionCrearSede(_: Estado, form: FormData) {
  return ejecutar("/sedes", async (actor, org) => { await crearSede(db(), actor, org, { franquiciadoId: texto(form, "franquiciadoId"), nombre: texto(form, "nombre"), timezone: texto(form, "timezone") || undefined }); }, "Sede creada");
}
// La zona horaria se fija al crear la sede: cambiarla después corre los horarios de los turnos ya tomados.
export async function accionActualizarSede(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => actualizarSede(db(), actor, org, sedeId, { nombre: texto(form, "nombre") }), "Nombre actualizado");
}
/** Dirección de la sede en el portal de reservas (`/lomada`). */
export async function accionSlugSede(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => actualizarSede(db(), actor, org, sedeId, { slug: texto(form, "slug") }), "Dirección actualizada");
}
/** Dirección del local, su enlace a Google Maps y WhatsApp: se muestran a la clienta al confirmar el turno (portal y email). */
export async function accionContactoSede(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => actualizarSede(db(), actor, org, sedeId, { direccion: texto(form, "direccion"), mapsUrl: texto(form, "mapsUrl"), whatsapp: texto(form, "whatsapp") }), "Contacto actualizado");
}
/** Foto de portada de la sede en el portal de reservas. */
export async function accionPortadaSede(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId"), quitar = texto(form, "quitar") === "1";
  return ejecutar(`/sedes/${sedeId}`, async (actor, org) => guardarPortadaSede(db(), actor, org, sedeId, await archivoImagen(form)), quitar ? "Portada quitada" : "Portada guardada");
}
export async function accionEstadoSede(_: Estado, form: FormData) {
  const activo = texto(form, "activo") === "true";
  return ejecutar(`/sedes/${texto(form, "sedeId")}`,(actor, org) => cambiarEstadoSede(db(), actor, org, texto(form, "sedeId"), activo), activo ? "Sede reactivada" : "Sede desactivada");
}
export async function accionCrearFranquiciado(_: Estado, form: FormData) {
  return ejecutar("/sedes", async (actor, org) => { await crearFranquiciado(db(), actor, org, texto(form, "nombre")); }, "Franquiciado creado");
}

export async function accionCrearUsuario(_: Estado, form: FormData) {
  return ejecutarUsuarios(async (actor, org) => {
    const r = await crearUsuario(db(), actor, org, { email: texto(form, "email"), nombre: texto(form, "nombre"), asignacion: leerAsignacion(texto(form, "asignacion")) });
    return r.nuevo ? "Usuario creado. Generá su enlace de activación desde su ficha." : "El usuario ya existía en otra organización; se le dio acceso con su cuenta actual.";
  }, "Usuario creado");
}
export async function accionOtorgarRol(_: Estado, form: FormData) {
  return ejecutarUsuarios((actor, org) => otorgarRol(db(), actor, org, texto(form, "usuarioId"), leerAsignacion(texto(form, "asignacion"))), "Rol agregado");
}
export async function accionRevocarRol(_: Estado, form: FormData) {
  return ejecutarUsuarios((actor, org) => revocarRol(db(), actor, org, texto(form, "asignacionId")), "Rol quitado");
}
export async function accionEstadoUsuario(_: Estado, form: FormData) {
  const activo = texto(form, "activo") === "true";
  return ejecutarUsuarios((actor, org) => cambiarEstadoUsuario(db(), actor, org, texto(form, "usuarioId"), activo), activo ? "Usuario reactivado" : "Usuario desactivado");
}
export async function accionInvitar(_: Estado, form: FormData) {
  return ejecutarUsuarios(async (actor, org) => {
    const base = urlBackoffice();
    const enlace = (token: string) => `${base}/restablecer#${token}`;
    // Con envío de emails el enlace va solo al usuario. Sin envío (apagado, o desarrollo sin llavero) se
    // muestra una sola vez a quien lo generó; no se guarda ni se registra. En producción con envío y sin
    // llavero, falla cerrado como la recuperación.
    let llavero: Llavero | null = null;
    if (recuperacionPorEmail()) try { llavero = llaveroEntorno(); } catch (e) { if (!(e instanceof CifradoNoConfigurado) || produccion) throw e; }
    const r = await emitirInvitacion(db(), actor, org, texto(form, "usuarioId"), llavero ? { enlace, llavero } : undefined);
    const vence = r.expiraEn.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
    if (r.token) return `Enlace de activación (vence ${vence}): ${enlace(r.token)}`;
    return `Le enviamos a ${r.email} el enlace de activación (vence ${vence}). Si generás otro, el anterior deja de valer.`;
  }, "");
}
export async function accionRestablecer(_: Estado, form: FormData) {
  // Sin envío de emails no hay a dónde mandar el enlace (y mostrárselo al admin le permitiría tomar la cuenta).
  if (!recuperacionPorEmail()) return { error: "El envío de emails no está habilitado; el usuario no recibiría el enlace" };
  return ejecutarUsuarios(async (actor, org) => {
    const base = urlBackoffice();
    const enlace = (token: string) => `${base}/restablecer#${token}`;
    // Igual que «Recuperar acceso»: sin llavero (desarrollo fuera de Docker) el enlace va a la consola del servidor.
    let llavero: Llavero | null = null;
    try { llavero = llaveroEntorno(); } catch (e) { if (!(e instanceof CifradoNoConfigurado) || produccion) throw e; }
    const r = await solicitarRestablecimiento(db(), actor, org, texto(form, "usuarioId"), llavero ? { enlace, llavero } : undefined);
    if (r.token) console.info(`[desarrollo, sin NAILNET_CLAVES_CIFRADO] Enlace de restablecimiento para ${r.email}: ${enlace(r.token)}`);
    return `Le enviamos a ${r.email} un enlace para elegir una nueva contraseña (vence en 30 minutos). Su contraseña actual sigue valiendo hasta que la cambie.`;
  }, "");
}
export async function accionEditarUsuario(_: Estado, form: FormData) {
  return ejecutarUsuarios(async (actor, org) => {
    const r = await editarUsuario(db(), actor, org, texto(form, "usuarioId"), { nombre: texto(form, "nombre"), email: texto(form, "email") });
    if (!r.cambiaEmail && !r.cambiaNombre) return "No había cambios para guardar";
    return r.cambiaEmail ? "Datos guardados. Como cambió el email, se cerraron sus sesiones: tiene que volver a ingresar con el nuevo." : "Nombre actualizado";
  }, "");
}
export async function accionCambiarRol(_: Estado, form: FormData) {
  return ejecutarUsuarios(async (actor, org) => { await cambiarRol(db(), actor, org, texto(form, "asignacionId"), leerAsignacion(texto(form, "asignacion"))); }, "Rol cambiado");
}

// Configuración (A03). Vacío = heredar de la organización.
const numero = (f: FormData, k: string) => { const v = texto(f, k).trim(); return v === "" ? null : Number(v); };
const parametros = (f: FormData) => Object.fromEntries((Object.keys(PARAMETROS) as Parametro[]).map(p => [p, numero(f, p)]));

export async function accionConfiguracionSede(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => actualizarConfiguracionSede(db(), actor, org, sedeId, parametros(form)), "Configuración de la sede guardada");
}
export async function accionConfiguracionOrganizacion(_: Estado, form: FormData) {
  return ejecutar("/sedes", (actor, org) => actualizarConfiguracionOrganizacion(db(), actor, org, parametros(form)), "Valores de la organización guardados");
}
export async function accionGuardarCredencial(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  const campos = Object.fromEntries([...form.entries()].filter(([k, v]) => k.startsWith("c_") && typeof v === "string").map(([k, v]) => [k.slice(2), v as string]));
  try {
    return await ejecutar(`/sedes/${sedeId}`, (actor, org) => guardarCredencial(db(), actor, org, sedeId, texto(form, "proveedor"), texto(form, "ambiente"), campos), "Credencial guardada");
  } catch (e) {
    if (e instanceof CifradoNoConfigurado) return { error: e.message };
    throw e;
  }
}
export async function accionEliminarCredencial(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => eliminarCredencial(db(), actor, org, sedeId, texto(form, "proveedor"), texto(form, "ambiente")), "Credencial eliminada");
}
// Identidad fiscal de la sede (D8): CUIT emisor y punto de venta por ambiente.
export async function accionGuardarFiscal(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => guardarConfiguracionFiscal(db(), actor, org, sedeId, texto(form, "ambiente"), {
    cuit: texto(form, "cuit"), razonSocial: texto(form, "razonSocial"), puntoVenta: entero(form, "puntoVenta"),
  }), "Datos fiscales guardados");
}
export async function accionEliminarFiscal(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => eliminarConfiguracionFiscal(db(), actor, org, sedeId, texto(form, "ambiente")), "Datos fiscales quitados");
}
/**
 * Lleva a Mercado Pago para que la sede autorice su cuenta; vuelve por /api/mercadopago/callback.
 * Se vincula el ambiente de este despliegue (staging: cuenta de prueba; producción: la real).
 */
export async function accionConectarMercadoPago(form: FormData) {
  const sedeId = texto(form, "sedeId");
  const { sesion, organizacion } = await requerirOrganizacion();
  await exigirGestionCredenciales(db(), sesion.usuario.id, organizacion.id, sedeId);
  const app = aplicacionMercadoPago();
  if (!app) redirect(`/sedes/${sedeId}?mp=sin-configurar`);
  redirect(await iniciarVinculacion(app, { usuarioId: sesion.usuario.id, organizacionId: organizacion.id, sedeId, ambiente: ambientePagos() }));
}

// Clientes y consentimientos (C01).
const datosCliente = (f: FormData) => ({
  nombre: texto(f, "nombre"), apellido: texto(f, "apellido"), email: texto(f, "email"), telefono: texto(f, "telefono"),
  sexo: (texto(f, "sexo") || null) as DatosCliente["sexo"], tipoDocumento: (texto(f, "tipoDocumento") || null) as DatosCliente["tipoDocumento"], documento: texto(f, "documento"),
});
export async function accionCrearCliente(_: Estado, form: FormData) {
  let id = "";
  const r = await ejecutar("/clientes", async (actor, org) => { id = (await crearCliente(db(), actor, org, texto(form, "sedeId"), datosCliente(form))).id; }, "Cliente creado");
  // Desde «Nuevo turno» o «Atender ahora» se vuelve al flujo con el cliente ya elegido. Solo a esas rutas: no es un redirect abierto.
  const volver = texto(form, "volver");
  if (r?.ok && id) redirect(volver.startsWith("/agenda/nuevo?") || volver.startsWith("/agenda/ahora?") ? `${volver}&cliente=${id}` : `/clientes/${id}`);
  return r;
}
export async function accionVincularCliente(_: Estado, form: FormData) {
  const clienteId = texto(form, "clienteId");
  const r = await ejecutar("/clientes", (actor, org) => vincularCliente(db(), actor, org, clienteId, texto(form, "sedeId")), "Cliente vinculado a la sede");
  if (r?.ok) redirect(`/clientes/${clienteId}`);
  return r;
}
export async function accionActualizarCliente(_: Estado, form: FormData) {
  const clienteId = texto(form, "clienteId");
  return ejecutar(`/clientes/${clienteId}`, (actor, org) => actualizarCliente(db(), actor, org, clienteId, datosCliente(form)), "Datos actualizados");
}
/** Alergias y sensibilidades de la ficha: casillas (`alergias`, varias) y detalle libre. */
export async function accionAlergiasCliente(_: Estado, form: FormData) {
  const clienteId = texto(form, "clienteId");
  const alergias = form.getAll("alergias").filter((v): v is string => typeof v === "string");
  return ejecutar(`/clientes/${clienteId}`, (actor, org) => actualizarAlergias(db(), actor, org, clienteId, { alergias, detalle: texto(form, "alergiasDetalle") || null }), "Alergias guardadas");
}
export async function accionObservaciones(_: Estado, form: FormData) {
  const clienteId = texto(form, "clienteId");
  return ejecutar(`/clientes/${clienteId}`, (actor, org) => actualizarObservaciones(db(), actor, org, clienteId, texto(form, "sedeId"), texto(form, "observaciones")), "Observaciones guardadas");
}
/** Doc 65: qué se le hizo en un turno atendido. */
export async function accionNotaAtencion(_: Estado, form: FormData) {
  return ejecutar(`/clientes/${texto(form, "clienteId")}`, (actor, org) => guardarNotaAtencion(db(), actor, org, { reservaId: texto(form, "reservaId"), texto: texto(form, "texto"), anterior: texto(form, "anterior") }), "Nota guardada");
}
export async function accionConsentimiento(_: Estado, form: FormData) {
  const clienteId = texto(form, "clienteId");
  const accion = texto(form, "accion") === "REVOCA" ? "REVOCA" : "ACEPTA";
  return ejecutar(`/clientes/${clienteId}`, (actor, org) => registrarConsentimiento(db(), actor, org, { clienteId, versionId: texto(form, "versionId"), sedeId: texto(form, "sedeId"), accion }), accion === "ACEPTA" ? "Aceptación registrada" : "Revocación registrada");
}
/** Doc 47: nueva versión del consentimiento del staff (solo el master). Todo el staff la firma en su próximo ingreso. */
export async function accionPublicarConsentimientoStaff(_: Estado, form: FormData) {
  return ejecutar("/consentimientos", async (actor, org) => {
    const v = await publicarConsentimientoStaff(db(), actor, org, { titulo: texto(form, "titulo"), texto: texto(form, "texto") });
    return v.version === 1 ? "Publicado. El staff lo va a firmar la próxima vez que entre." : `Publicada la versión ${v.version}. El staff la va a firmar la próxima vez que entre.`;
  }, "");
}
export async function accionPublicarConsentimiento(_: Estado, form: FormData) {
  return ejecutar("/consentimientos", async (actor, org) => {
    const v = await publicarConsentimiento(db(), actor, org, { tipo: texto(form, "tipo") as TipoConsentimiento, clave: texto(form, "clave").trim(), titulo: texto(form, "titulo"), texto: texto(form, "texto") });
    return `Publicada la versión ${v.version}`;
  }, "");
}

// Catálogo (C02).
const marcado = (f: FormData, k: string) => f.get(k) === "on";
const entero = (f: FormData, k: string) => { const v = texto(f, k).trim(); return v === "" ? NaN : Number(v); };
function senaForm(f: FormData, prefijo = ""): Sena {
  const tipo = texto(f, `${prefijo}senaTipo`);
  const valor = texto(f, `${prefijo}senaValor`).trim();
  // Un valor sin tipo se descartaba en silencio: mejor pedir el tipo.
  if (!tipo) { if (valor) throw new DatosInvalidos("Elegí el tipo de seña (monto fijo o porcentaje) para ese valor"); return null; }
  return { tipo: tipo as TipoSena, valor: tipo === "NINGUNA" ? null : valor || null };
}
export async function accionGuardarCategoria(_: Estado, form: FormData) {
  const id = texto(form, "categoriaId") || undefined;
  const r = await ejecutar("/catalogo", async (actor, org) => { await guardarCategoria(db(), actor, org, { nombre: texto(form, "nombre"), orden: entero(form, "orden") || 0, universo: (texto(form, "universo") || undefined) as Universo | undefined }, id); }, id ? "Categoría actualizada" : "Categoría creada");
  if (r?.ok && !id) redirect("/catalogo/categorias");
  return r;
}
export async function accionGuardarSkill(_: Estado, form: FormData) {
  const id = texto(form, "skillId") || undefined;
  const r = await ejecutar("/catalogo", async (actor, org) => { await guardarSkill(db(), actor, org, { nombre: texto(form, "nombre"), servicioIds: form.getAll("servicioId").map(String) }, id); }, id ? "Habilidad actualizada" : "Habilidad creada");
  if (r?.ok && !id) redirect("/catalogo/habilidades");
  return r;
}
export async function accionGuardarTipoRecurso(_: Estado, form: FormData) {
  const id = texto(form, "tipoRecursoId") || undefined;
  const servicios = form.getAll("servicioId").map(String).map(s => ({ servicioId: s, cantidad: entero(form, `cantidad_${s}`) })).filter(s => s.cantidad > 0);
  const r = await ejecutar("/catalogo", async (actor, org) => { await guardarTipoRecurso(db(), actor, org, { nombre: texto(form, "nombre"), servicios }, id); }, id ? "Tipo de recurso actualizado" : "Tipo de recurso creado");
  if (r?.ok && !id) redirect("/catalogo/recursos");
  return r;
}
export async function accionGuardarServicio(_: Estado, form: FormData) {
  const servicioId = texto(form, "servicioId") || undefined;
  const recursos = form.getAll("tipoRecursoId").map(String).map(id => ({ tipoRecursoId: id, cantidad: entero(form, `cantidad_${id}`) })).filter(r => r.cantidad > 0);
  let id = "";
  const r = await ejecutar("/catalogo", async (actor, org) => {
    id = (await guardarServicio(db(), actor, org, {
      categoriaId: texto(form, "categoriaId"), nombre: texto(form, "nombre"), descripcion: texto(form, "descripcion"),
      duracionMinutos: entero(form, "duracionMinutos"), bufferAntesMinutos: entero(form, "bufferAntesMinutos") || 0, bufferDespuesMinutos: entero(form, "bufferDespuesMinutos") || 0,
      sena: senaForm(form), activo: servicioId ? marcado(form, "activo") : true,
      skillIds: form.getAll("skillId").map(String), recursos, consentimientos: form.getAll("consentimiento").map(String),
      preguntas: form.getAll("pregunta").map(String),
    }, servicioId))!.id;
  }, servicioId ? "Servicio actualizado" : "Servicio creado");
  // El alta sigue en la ficha del servicio, donde ya se puede subir la imagen.
  if (r?.ok && !servicioId && id) redirect(`/catalogo/servicios/${id}?creado=1`);
  return r;
}
/** Archivo subido o null si se pidió quitar la imagen. El repositorio la valida y la procesa. */
async function archivoImagen(form: FormData) {
  if (texto(form, "quitar") === "1") return null;
  const archivo = form.get("imagen");
  if (!(archivo instanceof File) || !archivo.size) throw new DatosInvalidos("Elegí una imagen");
  return new Uint8Array(await archivo.arrayBuffer());
}
/** Servicios que se pueden reservar online a la vez con este (pares simultáneos). */
export async function accionSimultaneos(_: Estado, form: FormData) {
  const servicioId = texto(form, "servicioId");
  const otros = form.getAll("simultaneos").filter((v): v is string => typeof v === "string");
  return ejecutar(`/catalogo/servicios/${servicioId}`, (actor, org) => guardarSimultaneos(db(), actor, org, servicioId, otros), "Guardado");
}
/** Solo el nombre (`catalogo:renombrar`): la administración de sede lo corrige desde la tabla de precios. */
export async function accionRenombrarServicio(_: Estado, form: FormData) {
  return ejecutar("/catalogo", (actor, org) => renombrarServicio(db(), actor, org, texto(form, "servicioId"), texto(form, "nombre")), "Nombre guardado");
}
export async function accionImagenServicio(_: Estado, form: FormData) {
  const quitar = texto(form, "quitar") === "1";
  return ejecutar("/catalogo", async (actor, org) => guardarImagenServicio(db(), actor, org, texto(form, "servicioId"), await archivoImagen(form)), quitar ? "Imagen quitada" : "Imagen guardada");
}
/** Imagen propia de la sede para un servicio global (D23, doc 37): solo cambia lo que se ve en esa sede. */
export async function accionImagenServicioSede(_: Estado, form: FormData) {
  const quitar = texto(form, "quitar") === "1";
  return ejecutar("/catalogo", async (actor, org) => guardarImagenServicioSede(db(), actor, org, texto(form, "sedeId"), texto(form, "servicioId"), await archivoImagen(form)), quitar ? "Imagen de la sede quitada" : "Imagen de la sede guardada");
}
/** Campos «precioMedio:<id>,<id>»: un precio fijo para cada medio del grupo (vacío = sin fijo). */
const preciosMedioForm = (f: FormData) => [...f.keys()].filter(k => k.startsWith("precioMedio:"))
  .flatMap(k => k.slice("precioMedio:".length).split(",").map(medioPagoId => ({ medioPagoId, precio: texto(f, k) || null })));
export async function accionServicioSede(_: Estado, form: FormData) {
  const duracion = entero(form, "duracionMinutos");
  return ejecutar("/catalogo", (actor, org) => guardarServicioSede(db(), actor, org, texto(form, "sedeId"), texto(form, "servicioId"), {
    habilitado: marcado(form, "habilitado"), precio: texto(form, "precio") || null, duracionMinutos: Number.isNaN(duracion) ? null : duracion,
    sena: senaForm(form), reservableOnline: marcado(form, "reservableOnline"), preciosMedio: preciosMedioForm(form),
  }), "Condiciones de la sede guardadas");
}

// Profesionales, calendario y recursos (C03).
const semanaForm = (f: FormData) => semanaDesdeTextos(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, texto(f, `dia${d}`)])));
/** datetime-local interpretado en la zona de la sede indicada. */
function instante(f: FormData, k: string): Date {
  const [fecha, hora] = texto(f, k).split("T");
  const tz = texto(f, "tz");
  const minutos = hora ? aMinutos(hora.slice(0, 5)) : null;
  if (!fecha || !validarFecha(fecha) || minutos === null || !zonaHorariaValida(tz)) return new Date(NaN);
  return aUtc(fecha, minutos, tz);
}
const legajoDe = (form: FormData) => Object.fromEntries(CAMPOS_LEGAJO.map(c => [c, texto(form, c)]));
export async function accionGuardarLegajo(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId");
  return ejecutar(`/profesionales/${id}`, (actor, org) => guardarLegajo(db(), actor, org, id, legajoDe(form)), "Legajo guardado");
}
export async function accionSubirFotosDni(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId");
  return ejecutar(`/profesionales/${id}`, async (actor, org) => subirFotosDni(db(), actor, org, id, await archivosDni(form)), "Fotos guardadas");
}
export async function accionCrearProfesional(_: Estado, form: FormData) {
  let id = "";
  const r = await ejecutar("/profesionales", async (actor, org) => { id = (await crearProfesional(db(), actor, org, texto(form, "sedeId"), {
    nombre: texto(form, "nombre"), apellido: texto(form, "apellido"), puesto: texto(form, "puesto"), atiendeTurnos: marcado(form, "atiendeTurnos"), legajo: legajoDe(form),
  })).id; }, "Sumado al staff");
  if (r?.ok && id) redirect(`/profesionales/${id}`);
  return r;
}
export async function accionActualizarProfesional(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId");
  return ejecutar(`/profesionales/${id}`, (actor, org) => actualizarProfesional(db(), actor, org, id, { nombre: texto(form, "nombre"), apellido: texto(form, "apellido"), activo: marcado(form, "activo"), atiendeTurnos: marcado(form, "atiendeTurnos"), puesto: texto(form, "puesto") }), "Datos guardados");
}
export async function accionFotoProfesional(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId"), quitar = texto(form, "quitar") === "1";
  return ejecutar(`/profesionales/${id}`, async (actor, org) => guardarFotoProfesional(db(), actor, org, id, await archivoImagen(form)), quitar ? "Foto quitada" : "Foto guardada");
}
export async function accionVincularSedeProfesional(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId");
  return ejecutar(`/profesionales/${id}`, (actor, org) => vincularSede(db(), actor, org, id, texto(form, "sedeId"), texto(form, "activo") !== "false"), "Sede actualizada");
}
/**
 * Habilidades, servicios y (si quien guarda configura comisiones) los % de la tabla por categoría
 * (reunión con Sicurella, 2026-12-02). Un % vacío no crea regla: quitarlo quita la comisión.
 */
export async function accionHabilidades(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId");
  return ejecutar(`/profesionales/${id}`, async (actor, org) => {
    // Los objetivos que mostraba la pantalla: lo que no conocía no se reemplaza (doc 59).
    const vistos = texto(form, "vistos").split(",").filter(Boolean);
    if (!form.has("vistos")) throw new DatosInvalidos("La página quedó desactualizada: recargala y volvé a guardar");
    await guardarHabilidades(db(), actor, org, id, { skillIds: form.getAll("skillId").map(String), servicioIds: form.getAll("servicioId").map(String), vistos: vistos.flatMap(o => o.startsWith("servicio:") ? [o.slice(9)] : []) });
    if (texto(form, "conComisiones") === "1") {
      const reglas = [...form.entries()].flatMap(([k, v]) => (k.startsWith("pct:") && typeof v === "string" && v.trim() ? [{ objetivo: k.slice(4), porcentaje: v.trim() }] : []));
      await reemplazarReglasComision(db(), actor, org, id, reglas, vistos);
      revalidatePath("/comisiones", "layout");
    }
  }, "Guardado");
}
/** Doc 58: anula la firma del consentimiento para que la persona complete sus datos y firme de nuevo. */
export async function accionAnularFirmaStaff(_: Estado, form: FormData) {
  return ejecutar(`/profesionales/${texto(form, "profesionalId")}`, (actor, org) => anularFirmaStaff(db(), actor, org, texto(form, "firmaId"), texto(form, "motivo")), "Listo: la próxima vez que use el sistema le pide completar y firmar de nuevo");
}
export async function accionHorarioProfesional(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId");
  return ejecutar(`/profesionales/${id}`, (actor, org) => guardarHorarioProfesional(db(), actor, org, id, texto(form, "sedeId"), semanaForm(form)), "Jornada guardada");
}
export async function accionCrearBloqueo(_: Estado, form: FormData) {
  const id = texto(form, "profesionalId");
  return ejecutar(`/profesionales/${id}`, async (actor, org) => { await crearBloqueo(db(), actor, org, id, { inicio: instante(form, "inicio"), fin: instante(form, "fin"), motivo: texto(form, "motivo") }); }, "Bloqueo agregado");
}
export async function accionEliminarBloqueo(_: Estado, form: FormData) {
  return ejecutar(`/profesionales/${texto(form, "profesionalId")}`, (actor, org) => eliminarBloqueo(db(), actor, org, texto(form, "bloqueoId")), "Bloqueo eliminado");
}
export async function accionHorarioSede(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => guardarHorarioSede(db(), actor, org, sedeId, semanaForm(form)), "Horario de la sede guardado");
}
export async function accionCrearRecurso(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, async (actor, org) => { await crearRecurso(db(), actor, org, sedeId, { tipoRecursoId: texto(form, "tipoRecursoId"), nombre: texto(form, "nombre") }); }, "Recurso agregado");
}
export async function accionEstadoRecurso(_: Estado, form: FormData) {
  return ejecutar(`/sedes/${texto(form, "sedeId")}`, (actor, org) => cambiarEstadoRecurso(db(), actor, org, texto(form, "recursoId"), texto(form, "activo") === "true"), "Recurso actualizado");
}

// Reservas (R01).
export async function accionReservar(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId"), fecha = texto(form, "fecha");
  const servicios = form.getAll("s").map(String), profesionales = form.getAll("p").map(String), juntos = form.getAll("j").map(String), packs = form.getAll("k").map(String);
  let ok = false;
  try {
    const r = await ejecutar("/agenda", async (actor, org) => {
      await tomarTurno(db(), actor, org, {
        sedeId, fecha, canal: "RECEPCION", clienteId: texto(form, "clienteId"), notas: texto(form, "notas"), vieneConOtra: texto(form, "vieneConOtra") === "1",
        // Doc 49: «a la vez que el anterior» (recepción combina cualquier par).
        items: servicios.map((servicioId, i) => ({ servicioId, profesionalId: profesionales[i] || null, conAnterior: i > 0 && juntos[i] === "1" })), inicio: new Date(texto(form, "inicio")),
        // Doc 69: la sesión del pack de la clienta que usa cada servicio.
        ...(packs.some(Boolean) ? { packs: servicios.map((_, i) => packs[i] ? { packClienteId: packs[i] } : null) } : {}),
      });
      ok = true;
    }, "Turno reservado");
    if (!ok) return r;
  } catch (e) {
    if (e instanceof TurnoNoDisponible) return { error: e.message };
    if (e instanceof ConfiguracionIncompleta) return { error: e.message };
    throw e;
  }
  redirect(`/agenda?${new URLSearchParams({ fecha, ok: "1" })}`);
}
export async function accionSenaRecepcion(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  const valor = texto(form, "valor");
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => configurarSenaRecepcion(db(), actor, org, texto(form, "nivel") === "organizacion" ? null : sedeId, valor === "" ? null : valor === "true"), "Política de seña en recepción guardada");
}

/** Plazo para que la clienta cancele online (doc 68), en minutos. Vacío = por defecto. */
export async function accionCancelacionOnline(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  const valor = texto(form, "minutos").trim();
  const minutos = valor === "" ? null : Number(valor);
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => configurarCancelacionOnline(db(), actor, org, minutos), "Plazo de cancelación online guardado");
}

// Operación del turno (R03).
async function operar(form: FormData, fn: (actor: string, org: string, reservaId: string) => Promise<unknown>, exito: string): Promise<Estado> {
  try {
    return await ejecutar("/agenda", async (actor, org) => { await fn(actor, org, texto(form, "reservaId")); }, exito);
  } catch (e) {
    if (e instanceof TurnoNoDisponible) return { error: e.message };
    throw e;
  }
}
export async function accionCancelarReserva(_: Estado, form: FormData) {
  return operar(form, (actor, org, id) => cancelarReserva(db(), actor, org, id, texto(form, "motivo")), "Turno cancelado. Si había seña, quedó a favor de la clienta.");
}
export async function accionAtendida(_: Estado, form: FormData) {
  return operar(form, (actor, org, id) => marcarAtendida(db(), actor, org, id), "Marcado como atendido");
}
export async function accionAusente(_: Estado, form: FormData) {
  return operar(form, (actor, org, id) => marcarAusente(db(), actor, org, id), "Marcado como ausente");
}
export async function accionReprogramar(_: Estado, form: FormData) {
  const fecha = texto(form, "fecha");
  let ok = false;
  const r = await operar(form, async (actor, org, id) => {
    await reprogramarReserva(db(), actor, org, id, { fecha, inicio: new Date(texto(form, "inicio")), profesionales: form.getAll("p").map(String).map(p => p || null) });
    ok = true;
  }, "Turno reprogramado");
  if (!ok) return r;
  redirect(`/agenda?${new URLSearchParams({ fecha, ok: "reprogramado" })}`);
}

// Medios de pago de la sede (D22, doc 32): todos los medios en un solo formulario, más el redondeo.
export async function accionGuardarMediosPago(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  const cantidad = Math.min(Number(texto(form, "cantidad")) || 0, 50);
  const medios = Array.from({ length: cantidad }, (_, i) => ({
    id: texto(form, `medio_${i}`), nombre: texto(form, `nombre_${i}`), ajuste: texto(form, `ajuste_${i}`),
    habilitado: marcado(form, `habilitado_${i}`), orden: entero(form, `orden_${i}`),
  }));
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => guardarMediosPago(db(), actor, org, sedeId, { medios, redondeo: { paso: texto(form, "paso"), sentido: texto(form, "sentido") } }), "Medios de pago guardados");
}
export async function accionCrearMedioPago(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  return ejecutar(`/sedes/${sedeId}`, async (actor, org) => { await crearMedioPago(db(), actor, org, sedeId, { nombre: texto(form, "nombre"), tipo: texto(form, "tipo"), ajuste: texto(form, "ajuste") }); }, "Medio de pago agregado");
}
// Doc 36: factura automática de los cobros por Mercado Pago (encendida por defecto) y prueba de la cuenta de Facturante.
export async function accionFacturaAutomatica(_: Estado, form: FormData) {
  const sedeId = texto(form, "sedeId");
  const activa = texto(form, "activa") === "si";
  return ejecutar(`/sedes/${sedeId}`, (actor, org) => guardarFacturaAutomatica(db(), actor, org, sedeId, activa), activa ? "Factura automática encendida: los cobros por Mercado Pago se facturan solos" : "Factura automática apagada: las ventas se facturan a mano desde cada venta");
}
export async function accionProbarFacturante(_: Estado, form: FormData): Promise<Estado> {
  const sedeId = texto(form, "sedeId");
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    const r = await probarCredencialFacturante(db(), sesion.usuario.id, organizacion.id, sedeId, texto(form, "ambiente"), (c, posId) => probarConexion(c, posId));
    const conC = r.libros.some(l => /\bC\b/.test(l));
    return { ok: `Conexión correcta. El punto de venta emite: ${r.libros.join(", ") || "sin libros informados"}.${conC ? "" : " No aparece Factura C: revisá en Facturante la condición frente al IVA y los libros del punto de venta."}` };
  } catch (e) {
    if (e instanceof ErrorFacturante || e instanceof DatosInvalidos) return { error: e.message };
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    throw e;
  }
}

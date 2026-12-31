/**
 * Contrato público v1 del portal (`/api/public/v1`). Sin dependencias: lo importan el portal y el
 * backend. Importes como cadenas decimales «12345.67»; instantes en ISO 8601 UTC. Las URLs de imágenes
 * son rutas relativas al origen de la API (`/api/public/v1/imagenes/{id}`), o null si no hay imagen.
 */
/**
 * `slug`: dirección de la sede en el portal (`/lomada`). `whatsapp`: contacto para consultas (botón flotante
 * del portal); null si la sede no lo cargó. `url` es el enlace wa.me, sin mensaje.
 */
/** `direccion`: la del local, para que la clienta reconozca la sede al reservar. Null si no se cargó.
 * `portadaUrl`: la foto de portada de la sede; null usa la general del portal. */
export type SedePublica = { id: string; slug: string; nombre: string; direccion: string | null; timezone: string; whatsapp: { texto: string; url: string } | null; portadaUrl: string | null };
/**
 * `precio` es el de lista. `preciosMedio`: los precios con descuento por medio de pago (D22, doc 32), uno
 * por precio distinto, con los medios que lo dan. Vacío si la sede no tiene descuentos.
 */
export type ServicioPublico = {
  id: string; nombre: string; categoria: string; descripcion: string | null; imagenUrl: string | null; duracionMinutos: number; precio: string; sena: string; preciosMedio: { precio: string; medios: string[] }[];
  /** Servicios de la misma sede que se pueden reservar a la vez con este (dos profesionales). Vacío si ninguno. */
  simultaneos: string[];
  /** Qué preguntarle a la clienta al reservarlo (doc 40). Vacío si nada. Un portal viejo lo ignora. */
  preguntas: PreguntaServicio[];
};
/**
 * Pack de sesiones que se puede empezar desde el portal (doc 69). Se reserva solo el primer turno, sin seña, y se paga
 * completo en el local ese día. `sesiones`: «4 + 1».
 */
export type PackPublico = { id: string; nombre: string; servicioId: string; sesiones: string; total: number; precio: string; preciosMedio: { precio: string; medios: string[] }[]; vigenciaDias: number };
/** Términos vigentes que el invitado acepta al reservar (uno por clave, última versión). */
export type TerminoPublico = { clave: string; version: number; titulo: string; texto: string };
export type ProfesionalPublico = { id: string; nombre: string; fotoUrl: string | null };
export type TurnoPublico = { inicio: string; fin: string; items: { servicioId: string; profesionalId: string; profesional: string; inicio: string; fin: string }[] };

// ─── Preferencias al reservar (reunión con Sicurella, 2026-12-02) ───────────

/** Alergias y sensibilidades frecuentes: casillas en el portal; lo demás va en el texto libre («otro»). */
export const ALERGIAS = {
  ACETONA: "Acetona o removedores",
  ACRILICO_GEL: "Acrílico o gel (metacrilatos)",
  ADHESIVO_PESTANAS: "Adhesivo de pestañas",
  LATEX: "Látex",
  FRAGANCIAS: "Fragancias o perfumes",
  CERA: "Cera depilatoria",
  NIQUEL: "Níquel o metales",
  PIEL_SENSIBLE: "Piel sensible",
} as const;
export type Alergia = keyof typeof ALERGIAS;
export const LARGO_MAXIMO_ALERGIAS_DETALLE = 300;
/** «Látex, acetona o removedores; me pica el esmalte rojo»: para mostrar al personal. Vacío si no declaró nada. */
export function textoAlergias(alergias: readonly string[], detalle: string | null | undefined): string {
  const lista = alergias.filter((a): a is Alergia => a in ALERGIAS).map((a, i) => (i === 0 ? ALERGIAS[a] : ALERGIAS[a].toLowerCase())).join(", ");
  return [lista, detalle?.trim()].filter(Boolean).join("; ");
}

/** Conversar o disfrutarlo en silencio. Se elige en cada turno; null = no indicó. */
export type Conversacion = "CONVERSAR" | "TRANQUILA";
export const CONVERSACION: Record<Conversacion, string> = { CONVERSAR: "Le gusta conversar", TRANQUILA: "Prefiere disfrutarlo en silencio" };

/**
 * Avisos de un turno para quien atiende: alergias de la ficha y la preferencia de conversación del turno.
 * «Alergias: látex; esmalte rojo», «Prefiere disfrutarlo en silencio». Vacío si no hay nada que avisar.
 */
export function avisosTurno(cliente: { alergias: readonly string[]; alergiasDetalle: string | null } | null, conversacion: Conversacion | null, items: readonly Partial<RespuestasServicio>[] = []): string[] {
  const alergias = cliente ? textoAlergias(cliente.alergias, cliente.alergiasDetalle) : "";
  return [...new Set([alergias && `Alergias: ${alergias}`, conversacion && CONVERSACION[conversacion], ...items.flatMap(textoRespuestas)].filter((a): a is string => !!a))];
}

// ─── Preguntas del servicio al reservar (doc 40) ─────────────────────────────
// El catálogo marca qué pregunta cada servicio; las respuestas van en cada ítem del turno. Todas opcionales.

export type PreguntaServicio = "PRESION" | "OCASION" | "FOTO_REFERENCIA";
export const PREGUNTAS_SERVICIO: Record<PreguntaServicio, string> = { PRESION: "Presión (suave, media o fuerte)", OCASION: "Ocasión (casamiento, evento u otro)", FOTO_REFERENCIA: "Foto de referencia" };
export type Presion = "SUAVE" | "MEDIA" | "FUERTE";
export const PRESIONES: Record<Presion, string> = { SUAVE: "Suave", MEDIA: "Media", FUERTE: "Fuerte" };
export type Ocasion = "CASAMIENTO" | "EVENTO" | "OTRO";
export const OCASIONES: Record<Ocasion, string> = { CASAMIENTO: "Casamiento", EVENTO: "Evento", OTRO: "Otro" };
export const LARGO_MAXIMO_OCASION_DETALLE = 120;
/** `ocasionDetalle` solo acompaña a OTRO. */
export type RespuestasServicio = { presion: Presion | null; ocasion: Ocasion | null; ocasionDetalle: string | null };

/** «Presión fuerte», «Ocasión: casamiento», «Ocasión: bautismo» (otro con detalle). Para quien atiende. */
export function textoRespuestas(r: Partial<RespuestasServicio>): string[] {
  const ocasion = r.ocasion === "OTRO" ? r.ocasionDetalle?.trim() || "otra" : r.ocasion ? OCASIONES[r.ocasion].toLowerCase() : null;
  return [r.presion && `Presión ${PRESIONES[r.presion].toLowerCase()}`, ocasion && `Ocasión: ${ocasion}`].filter((a): a is string => !!a);
}

/** Respuestas de un ítem pedido. null = no vino ninguna (o todas vacías). */
export function validarRespuestas(v: unknown): { ok: true; valor: RespuestasServicio | null } | { ok: false; mensaje: string } {
  if (v == null) return { ok: true, valor: null };
  if (typeof v !== "object") return { ok: false, mensaje: "respuestas inválidas" };
  const r = v as Record<string, unknown>;
  if (r.presion != null && !(typeof r.presion === "string" && r.presion in PRESIONES)) return { ok: false, mensaje: "presion inválida" };
  if (r.ocasion != null && !(typeof r.ocasion === "string" && r.ocasion in OCASIONES)) return { ok: false, mensaje: "ocasion inválida" };
  if (r.ocasionDetalle != null && (typeof r.ocasionDetalle !== "string" || r.ocasionDetalle.length > LARGO_MAXIMO_OCASION_DETALLE)) return { ok: false, mensaje: `La ocasión admite hasta ${LARGO_MAXIMO_OCASION_DETALLE} caracteres` };
  const ocasion = (r.ocasion as Ocasion | null | undefined) ?? null;
  const detalle = ocasion === "OTRO" && typeof r.ocasionDetalle === "string" ? r.ocasionDetalle.trim().replace(/\s+/g, " ") || null : null;
  const valor: RespuestasServicio = { presion: (r.presion as Presion | null | undefined) ?? null, ocasion, ocasionDetalle: detalle };
  return { ok: true, valor: valor.presion || valor.ocasion ? valor : null };
}

export type PreferenciasReserva ={ conversacion: Conversacion | null; alergias: Alergia[]; alergiasDetalle: string | null };

/**
 * Carrito (doc 44): hasta 5 servicios en una reserva. Mismo valor que `MAXIMO_SERVICIOS_RESERVA` del motor
 * (`@nailnet/domain/disponibilidad`); el contrato no depende del dominio, un test de base controla que coincidan.
 */
export const MAXIMO_SERVICIOS_RESERVA = 5;

/**
 * Varios ítems sin ningún `conAnterior` (carrito, doc 44): el servidor los arma solo, uno detrás del otro en
 * este orden y a la vez donde dos forman par simultáneo (cada uno con el primero posterior suelto con el que
 * combina). Si en un horario el par no entra a la vez, prueba en fila. Las posiciones de la reserva siguen
 * este orden aunque el par se haga junto. Con algún `conAnterior` explícito, se respeta tal cual (portal viejo).
 *
 * `conAnterior`: empieza junto con el servicio anterior, con otra profesional (solo pares de `simultaneos`).
 * `respuestas`: a las preguntas del servicio (doc 40); el backend guarda solo las que el servicio pregunta.
 * La foto de referencia no va acá: se sube después con el token de la reserva.
 */
export type ItemSolicitado = { servicioId: string; profesionalId?: string | null; conAnterior?: boolean; respuestas?: RespuestasServicio };
export type ReservaPublicaSolicitud = {
  sedeId: string; fecha: string; inicio: string; items: ItemSolicitado[];
  cliente: { nombre: string; apellido?: string | null; email: string; telefono: string };
  /** Opcional (un portal viejo no lo manda). Las alergias van a la ficha si el email está verificado o la ficha es nueva. */
  preferencias?: PreferenciasReserva;
  aceptaTerminos: true;
  /**
   * Cookies de Meta del navegador (doc 46), si el portal tiene el pixel. Un valor con otra forma se ignora: la medición
   * nunca impide reservar.
   */
  medicion?: MedicionMeta;
  /** De dónde vino la visita (doc 67). Como `medicion`: lo que no tenga la forma esperada se ignora y se reserva igual. */
  origen?: OrigenPortal;
  /** Primer turno de un pack (doc 69): un solo servicio, el del pack. Un portal viejo no lo manda. */
  packId?: string;
};
/** Una entrada al portal: los parámetros del link, la página externa de la que vino y cuándo. */
export type VisitaPortal = {
  utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; utmContent: string | null; utmTerm: string | null;
  campaignId: string | null; adsetId: string | null; adId: string | null; fbclid: string | null; referrer: string | null;
  /** ISO 8601, con el reloj del navegador. */
  visitaEn: string;
};
/** `principal`: la visita a la que se atribuye. `ultima`: una con UTM, posterior a un anuncio, que no lo reemplaza. */
export type OrigenPortal = { principal: VisitaPortal; ultima: VisitaPortal | null };
/** Cuánto dura una visita: la ventana de «7 días por clic» de Meta. */
export const VIDA_VISITA_MS = 7 * 86_400_000;
export const tieneUtm = (v: VisitaPortal) => !!(v.utmSource || v.utmMedium || v.utmCampaign || v.utmContent || v.utmTerm);

/** Datos externos: sin caracteres de control, sin espacios de más y con largo máximo. Los ids de Meta son números. */
const textoVisita = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").trim().slice(0, max).trim() || null : null);
const idMeta = (v: unknown) => (typeof v === "string" && /^\d{1,30}$/.test(v) ? v : null);
export function validarVisita(v: unknown): VisitaPortal | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const cuando = typeof c.visitaEn === "string" && c.visitaEn.length <= 40 ? Date.parse(c.visitaEn) : NaN;
  if (Number.isNaN(cuando)) return null;
  return {
    utmSource: textoVisita(c.utmSource, 100), utmMedium: textoVisita(c.utmMedium, 100),
    utmCampaign: textoVisita(c.utmCampaign, 250), utmContent: textoVisita(c.utmContent, 250), utmTerm: textoVisita(c.utmTerm, 250),
    campaignId: idMeta(c.campaignId), adsetId: idMeta(c.adsetId), adId: idMeta(c.adId),
    fbclid: typeof c.fbclid === "string" && /^[\w.-]{1,500}$/.test(c.fbclid) ? c.fbclid : null,
    referrer: textoVisita(c.referrer, 300), visitaEn: new Date(cuando).toISOString(),
  };
}
export function validarOrigen(v: unknown): OrigenPortal | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { principal, ultima } = v as Record<string, unknown>;
  const p = validarVisita(principal);
  return p ? { principal: p, ultima: validarVisita(ultima) } : undefined;
}
export type MedicionMeta = { fbp: string | null; fbc: string | null };
/** «fb.1.<milisegundos>.<valor>»: la forma de `_fbp` y `_fbc`. */
export const cookieMeta = (v: unknown): string | null => (typeof v === "string" && v.length <= 500 && /^fb\.\d\.\d{1,16}\.[\w.-]+$/.test(v) ? v : null);
export type EstadoReservaPublico = "PENDIENTE_PAGO" | "PAGO_EN_REVISION" | "CONFIRMADA" | "ATENDIDA" | "AUSENTE" | "CANCELADA" | "EXPIRADA";
export type ReservaPublicaRespuesta = {
  reservaId: string; estado: EstadoReservaPublico; expiraEn: string | null; sena: string;
  /** Si ya tenía reservas al hacer esta (doc 67). Solo para medir; falta si no se pudo calcular. */
  tipoCliente?: "nuevo" | "habitual";
  /** Token opaco para consultar la reserva. Se muestra una sola vez; guardarlo del lado del cliente. */
  token: string;
};
/** Último pago online de la seña, si hubo alguno (R04). A_DEVOLVER: cobrado sin turno que confirmar. */
export type EstadoPagoPublico = "EN_PROCESO" | "APROBADO" | "RECHAZADO" | "A_DEVOLVER" | "REEMBOLSADO";
export type ReservaPublicaEstado = {
  estado: EstadoReservaPublico; expiraEn: string | null; sede: string; sena: string; pago: EstadoPagoPublico | null;
  /** Contacto de la sede para la confirmación; null si la sede no lo cargó. */
  direccion: string | null; whatsapp: { texto: string; url: string } | null;
  /** Adónde lleva la dirección: la ficha de la sede en Google Maps, o una búsqueda. null sin dirección ni enlace. */
  mapa: string | null;
  /** UID del turno para el `.ics` del portal: el mismo que el del email, así agregarlo dos veces no lo duplica. */
  calendarioUid: string;
  items: { servicio: string; imagenUrl: string | null; profesional: string; fotoUrl: string | null; inicio: string; fin: string }[];
  /** Si es el primer turno de un pack sin pagar (doc 69): lo que se paga en el local. Un API viejo no lo manda. */
  pack?: { nombre: string; sesiones: string; precio: string } | null;
};
/** Ruta pública de una imagen, relativa al origen de la API. */
export const rutaImagen = (imagenId: string | null) => (imagenId ? `/api/public/v1/imagenes/${imagenId}` : null);

export type ErrorPublico = { error: { codigo: "INVALIDO" | "EMAIL_NO_VERIFICADO" | "NO_DISPONIBLE" | "CONFLICTO_IDEMPOTENCIA" | "LIMITE" | "NO_ENCONTRADO" | "INTERNO"; mensaje: string } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const esTexto = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

/** Validación estructural del cuerpo. El backend vuelve a validar reglas de negocio y alcance. */
export function validarReservaPublica(cuerpo: unknown): { ok: true; valor: ReservaPublicaSolicitud } | { ok: false; mensaje: string } {
  if (!cuerpo || typeof cuerpo !== "object") return { ok: false, mensaje: "Cuerpo inválido" };
  const c = cuerpo as Record<string, unknown>;
  if (typeof c.sedeId !== "string" || !UUID.test(c.sedeId)) return { ok: false, mensaje: "sedeId inválido" };
  if (typeof c.fecha !== "string" || !FECHA.test(c.fecha)) return { ok: false, mensaje: "fecha inválida (AAAA-MM-DD)" };
  if (typeof c.inicio !== "string" || Number.isNaN(Date.parse(c.inicio))) return { ok: false, mensaje: "inicio inválido (ISO 8601)" };
  if (!Array.isArray(c.items) || c.items.length < 1 || c.items.length > MAXIMO_SERVICIOS_RESERVA) return { ok: false, mensaje: `Elegí entre 1 y ${MAXIMO_SERVICIOS_RESERVA} servicios` };
  for (const i of c.items as Record<string, unknown>[]) {
    if (!i || typeof i.servicioId !== "string" || !UUID.test(i.servicioId)) return { ok: false, mensaje: "servicioId inválido" };
    if (i.profesionalId != null && (typeof i.profesionalId !== "string" || !UUID.test(i.profesionalId))) return { ok: false, mensaje: "profesionalId inválido" };
    if (i.conAnterior != null && typeof i.conAnterior !== "boolean") return { ok: false, mensaje: "conAnterior inválido" };
    const respuestas = validarRespuestas(i.respuestas);
    if (!respuestas.ok) return respuestas;
  }
  if ((c.items as Record<string, unknown>[])[0]!.conAnterior === true) return { ok: false, mensaje: "El primer servicio no puede ir a la vez con uno anterior" };
  const cl = c.cliente as Record<string, unknown> | undefined;
  if (!cl || !esTexto(cl.nombre, 80)) return { ok: false, mensaje: "Nombre obligatorio" };
  if (cl.apellido != null && (typeof cl.apellido !== "string" || cl.apellido.length > 80)) return { ok: false, mensaje: "Apellido inválido" };
  if (typeof cl.email !== "string" || cl.email.length > 254 || !EMAIL.test(cl.email.trim())) return { ok: false, mensaje: "Email inválido" };
  if (!esTexto(cl.telefono, 30)) return { ok: false, mensaje: "Teléfono obligatorio" };
  if (c.aceptaTerminos !== true) return { ok: false, mensaje: "Hay que aceptar los términos" };
  if (c.packId != null && (typeof c.packId !== "string" || !UUID.test(c.packId))) return { ok: false, mensaje: "packId inválido" };
  if (c.packId != null && c.items.length !== 1) return { ok: false, mensaje: "El primer turno de un pack se reserva solo, sin otros servicios" };
  let preferencias: PreferenciasReserva | undefined;
  if (c.preferencias != null) {
    const p = c.preferencias as Record<string, unknown>;
    if (typeof p !== "object") return { ok: false, mensaje: "preferencias inválidas" };
    if (p.conversacion != null && p.conversacion !== "CONVERSAR" && p.conversacion !== "TRANQUILA") return { ok: false, mensaje: "conversacion inválida" };
    const alergias = validarAlergias(p.alergias, p.alergiasDetalle);
    if (!alergias.ok) return alergias;
    preferencias = { conversacion: (p.conversacion as Conversacion | null | undefined) ?? null, ...alergias.valor };
  }
  return { ok: true, valor: {
    sedeId: c.sedeId, fecha: c.fecha, inicio: new Date(c.inicio).toISOString(),
    items: (c.items as ItemSolicitado[]).map(i => {
      const respuestas = validarRespuestas(i.respuestas);
      return { servicioId: i.servicioId, profesionalId: i.profesionalId ?? null, ...(i.conAnterior ? { conAnterior: true } : {}), ...(respuestas.ok && respuestas.valor ? { respuestas: respuestas.valor } : {}) };
    }),
    cliente: { nombre: cl.nombre.trim(), apellido: typeof cl.apellido === "string" ? cl.apellido.trim() || null : null, email: cl.email.trim(), telefono: (cl.telefono as string).trim() },
    ...(preferencias ? { preferencias } : {}),
    ...(c.packId ? { packId: c.packId as string } : {}),
    ...(c.origen ? { origen: validarOrigen(c.origen) } : {}),
    ...(c.medicion && typeof c.medicion === "object" ? { medicion: { fbp: cookieMeta((c.medicion as Record<string, unknown>).fbp), fbc: cookieMeta((c.medicion as Record<string, unknown>).fbc) } } : {}),
    aceptaTerminos: true,
  } };
}

/** Lista de claves conocidas (sin repetir, en el orden de ALERGIAS) y detalle libre acotado. */
export function validarAlergias(alergias: unknown, detalle: unknown): { ok: true; valor: { alergias: Alergia[]; alergiasDetalle: string | null } } | { ok: false; mensaje: string } {
  if (alergias != null && (!Array.isArray(alergias) || alergias.some(a => typeof a !== "string" || !(a in ALERGIAS)))) return { ok: false, mensaje: "alergias inválidas" };
  if (detalle != null && (typeof detalle !== "string" || detalle.length > LARGO_MAXIMO_ALERGIAS_DETALLE)) return { ok: false, mensaje: `El detalle de alergias admite hasta ${LARGO_MAXIMO_ALERGIAS_DETALLE} caracteres` };
  const elegidas = new Set((alergias as string[] | null | undefined) ?? []);
  return { ok: true, valor: {
    alergias: (Object.keys(ALERGIAS) as Alergia[]).filter(a => elegidas.has(a)),
    alergiasDetalle: typeof detalle === "string" ? detalle.trim().replace(/\s+/g, " ") || null : null,
  } };
}

// ─── Cuenta de cliente (doc 33) ──────────────────────────────────────────────
// La clienta entra con un código de 6 dígitos que recibe por email. La sesión es un token opaco que va en
// `Authorization: Bearer`, igual que el token de invitado. Reservar como invitada sigue funcionando igual.

/** Si el portal ofrece «Entrar» (en producción depende de que haya envío de emails). */
export type AccesoClienteDisponible = { disponible: boolean };
export type SesionClienteRespuesta = { token: string; expiraEn: string };
/** Datos de la clienta logueada. Sin ficha todavía (nunca reservó), todo menos el email llega en null. */
export type PerfilCliente = { email: string; nombre: string | null; apellido: string | null; telefono: string | null; alergias: Alergia[]; alergiasDetalle: string | null };
/** `alergias` y `alergiasDetalle` son opcionales: si no vienen, la ficha conserva las que tenía. */
export type PerfilClienteSolicitud = { nombre: string; apellido: string | null; telefono: string; alergias?: Alergia[]; alergiasDetalle?: string | null };
export type TurnoCliente = {
  id: string; estado: EstadoReservaPublico; sena: string; pago: EstadoPagoPublico | null;
  sede: { id: string; slug: string; nombre: string; timezone: string; whatsapp: SedePublica["whatsapp"] };
  items: { servicioId: string; servicio: string; imagenUrl: string | null; profesionalId: string; profesional: string; fotoUrl: string | null; inicio: string; fin: string }[];
  /** Hasta cuándo se puede cancelar desde el portal (null si ya no aplica: pasado, cancelado, atendido). */
  cancelableHasta: string | null;
  puedeCancelar: boolean;
};
/** `saldosAFavor`: señas de turnos cancelados que la clienta tiene para usar, por sede (doc 68). `plazoCancelacionHoras`: para un portal viejo. */
export type TurnosCliente = { proximos: TurnoCliente[]; anteriores: TurnoCliente[]; plazoCancelacionMinutos: number; plazoCancelacionHoras: number; saldosAFavor: { sede: string; monto: string }[] };

// ─── Cancelar desde el email (doc 68) ────────────────────────────────────────

/** El turno del enlace «Cancelar turno». `sena`: lo que quedaría a favor al cancelar; `saldoAFavor`: lo que quedó al cancelarlo. */
export type TurnoACancelar = {
  estado: EstadoReservaPublico | "REPROGRAMADA"; puedeCancelar: boolean; plazoMinutos: number; sena: string | null; saldoAFavor: string | null;
  sede: { nombre: string; direccion: string | null; timezone: string; whatsapp: SedePublica["whatsapp"] };
  items: { servicio: string; profesional: string; inicio: string; fin: string }[];
};

/** Un turno confirmado se cancela online hasta `minutos` antes de empezar, con ese minuto incluido. */
export const cancelableConfirmado = (inicio: Date, minutos: number, ahora: Date) => inicio.getTime() - minutos * 60_000 >= ahora.getTime();

/** «hasta 30 minutos antes», «hasta 2 horas antes», «hasta 1 h 30 min antes», «hasta la hora del turno». */
export function plazoCancelacion(minutos: number): string {
  if (minutos <= 0) return "hasta la hora del turno";
  const h = Math.floor(minutos / 60), m = minutos % 60;
  const cuanto = !h ? `${m} ${m === 1 ? "minuto" : "minutos"}` : m ? `${h} h ${m} min` : `${h} ${h === 1 ? "hora" : "horas"}`;
  return `hasta ${cuanto} antes`;
}

export const validarEmail = (email: unknown): email is string => typeof email === "string" && email.length <= 254 && EMAIL.test(email.trim());
export const codigoAccesoValido = (codigo: unknown): codigo is string => typeof codigo === "string" && /^\d{6}$/.test(codigo);

export function validarPerfilCliente(cuerpo: unknown): { ok: true; valor: PerfilClienteSolicitud } | { ok: false; mensaje: string } {
  if (!cuerpo || typeof cuerpo !== "object") return { ok: false, mensaje: "Cuerpo inválido" };
  const c = cuerpo as Record<string, unknown>;
  if (!esTexto(c.nombre, 80)) return { ok: false, mensaje: "Nombre obligatorio" };
  if (c.apellido != null && (typeof c.apellido !== "string" || c.apellido.length > 80)) return { ok: false, mensaje: "Apellido inválido" };
  if (!esTexto(c.telefono, 30)) return { ok: false, mensaje: "Teléfono obligatorio" };
  const base = { nombre: c.nombre.trim(), apellido: typeof c.apellido === "string" ? c.apellido.trim() || null : null, telefono: c.telefono.trim() };
  if (c.alergias === undefined && c.alergiasDetalle === undefined) return { ok: true, valor: base };
  const alergias = validarAlergias(c.alergias, c.alergiasDetalle);
  return alergias.ok ? { ok: true, valor: { ...base, ...alergias.valor } } : alergias;
}

// ─── Gift card comprada online (doc 35, etapa 2) ─────────────────────────────

/** Servicios que regala (los que la sede ofrece online), quién la compra (email obligatorio: ahí va el comprobante) y para quién. */
export type CompraGiftCardSolicitud = { servicioIds: string[]; comprador: { nombre: string; email: string }; destinatario: { nombre: string | null; email: string | null }; mensaje: string | null };
/** `token`: para consultar la compra al volver de Mercado Pago (se muestra una sola vez). `url`: el link de pago. */
export type CompraGiftCardRespuesta = { token: string; url: string };
/** Pagada: con el código, que también le llega por email a `email`. */
export type CompraGiftCardEstado = { estado: "PENDIENTE" | "PAGADA"; total: string; sede: string; para: string | null; email: string; servicios: string[]; codigo: string | null; venceEn: string | null };

export function validarCompraGiftCard(cuerpo: unknown): { ok: true; valor: CompraGiftCardSolicitud } | { ok: false; mensaje: string } {
  if (!cuerpo || typeof cuerpo !== "object") return { ok: false, mensaje: "Cuerpo inválido" };
  const c = cuerpo as Record<string, unknown>;
  if (!Array.isArray(c.servicioIds) || !c.servicioIds.length || c.servicioIds.length > 6 || c.servicioIds.some(s => typeof s !== "string" || !UUID.test(s))) return { ok: false, mensaje: "Elegí entre 1 y 6 servicios" };
  const co = c.comprador as Record<string, unknown> | undefined, de = (c.destinatario ?? {}) as Record<string, unknown>;
  if (!co || !esTexto(co.nombre, 80)) return { ok: false, mensaje: "Tu nombre es obligatorio" };
  if (!validarEmail(co.email)) return { ok: false, mensaje: "Tu email es inválido" };
  if (de.nombre != null && (typeof de.nombre !== "string" || de.nombre.length > 80)) return { ok: false, mensaje: "Nombre de quien la recibe inválido" };
  if (de.email != null && de.email !== "" && !validarEmail(de.email)) return { ok: false, mensaje: "El email de quien la recibe es inválido" };
  if (c.mensaje != null && (typeof c.mensaje !== "string" || c.mensaje.length > 300)) return { ok: false, mensaje: "El mensaje admite hasta 300 caracteres" };
  return { ok: true, valor: {
    servicioIds: c.servicioIds as string[], comprador: { nombre: co.nombre.trim(), email: (co.email as string).trim() },
    destinatario: { nombre: typeof de.nombre === "string" ? de.nombre.trim() || null : null, email: typeof de.email === "string" ? de.email.trim() || null : null },
    mensaje: typeof c.mensaje === "string" ? c.mensaje.trim() || null : null,
  } };
}

/** Idempotency-Key: 16 a 100 caracteres seguros (p. ej. un UUID generado por el portal por intento de reserva). */
export function claveIdempotenciaValida(clave: string | null): clave is string {
  return !!clave && /^[A-Za-z0-9_-]{16,100}$/.test(clave);
}

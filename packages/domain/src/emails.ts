/**
 * Plantillas de los emails transaccionales (P03). Puras: reciben datos ya cargados y devuelven asunto,
 * HTML y texto. Todo dato que viene del cliente o de la configuración (nombres, servicios, sede) se
 * escapa antes de ir al HTML; el asunto se limpia de saltos de línea.
 *
 * Marca: el nombre de la organización (Sicurella) y el teal del kit de marca (brand/tokens).
 */
import { enlaceMaps, enlaceWhatsapp, whatsappLegible } from "./sedes.ts";

export type MensajeEmail = { asunto: string; html: string; texto: string };

const COLOR = { primario: "#008094", texto: "#020817", secundario: "#536F73", fondo: "#F2F7F8", borde: "#E0E9EB", sobrePrimario: "#F5FEFF" } as const;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escapa texto para HTML (contenido y atributos entre comillas). */
export const escaparHtml = (texto: string) => texto.replace(/[&<>"']/g, c => ESCAPES[c]!);

/** Una línea, sin caracteres de control y acotada: el asunto nunca lleva saltos de línea. */
export const limpiarLinea = (texto: string, max = 200) => texto.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** «lunes 13 de octubre» y «15:30» en la zona horaria de la sede. */
export function fechaHora(instante: Date, timezone: string) {
  const fecha = new Intl.DateTimeFormat("es-AR", { timeZone: timezone, weekday: "long", day: "numeric", month: "long" }).format(instante);
  const hora = new Intl.DateTimeFormat("es-AR", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instante);
  return { fecha, hora };
}

/** Solo enlaces https (o http a localhost en desarrollo). Cualquier otra cosa no se pone en un href. */
export function enlaceSeguro(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) return u.toString();
  } catch { /* inválido */ }
  return null;
}

/** Una fila del detalle: etiqueta, valor y, opcional, un enlace para el valor (p. ej. la dirección a Google Maps). */
type Fila = [string, string] | [string, string, string | null];
type Bloque = { titulo: string; parrafos: string[]; detalle?: Fila[]; boton?: { texto: string; url: string }; secundario?: { texto: string; url: string }; nota?: string };

/** Esqueleto común: tabla simple con estilos en línea, legible en clientes de correo viejos. Recibe texto plano y lo escapa. */
function html(marca: string, b: Bloque) {
  const e = escaparHtml;
  const valor = (v: string, url: string | null | undefined) => {
    const seguro = url ? enlaceSeguro(url) : null;
    return seguro ? `<a href="${e(seguro)}" style="color:${COLOR.primario};text-decoration:underline">${e(v)}</a>` : e(v);
  };
  const detalle = b.detalle?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:16px 0;background:${COLOR.fondo};border-radius:10px">${b.detalle.map(([k, v, url]) =>
      `<tr><td style="padding:8px 16px;color:${COLOR.secundario};font-size:14px;width:35%;vertical-align:top">${e(k)}</td><td style="padding:8px 16px;color:${COLOR.texto};font-size:15px;font-weight:600">${valor(v, url)}</td></tr>`).join("")}</table>`
    : "";
  const boton = b.boton
    ? `<p style="margin:24px 0"><a href="${e(b.boton.url)}" style="display:inline-block;background:${COLOR.primario};color:${COLOR.sobrePrimario};text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:10px">${e(b.boton.texto)}</a></p>`
    : "";
  const secundario = b.secundario
    ? `<p style="margin:24px 0"><a href="${e(b.secundario.url)}" style="display:inline-block;background:#ffffff;color:${COLOR.primario};border:1px solid ${COLOR.primario};text-decoration:none;font-weight:600;font-size:15px;padding:11px 20px;border-radius:10px">${e(b.secundario.texto)}</a></p>`
    : "";
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(b.titulo)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${COLOR.texto}">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:560px;border:1px solid ${COLOR.borde};border-radius:12px">
<tr><td style="padding:20px 24px;border-bottom:3px solid ${COLOR.primario};font-size:20px;font-weight:700;color:${COLOR.primario}">${e(marca)}</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:${COLOR.texto}">${e(b.titulo)}</h1>
${b.parrafos.map(p => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5">${e(p)}</p>`).join("\n")}
${detalle}${boton}${secundario}
${b.nota ? `<p style="margin:16px 0 0;font-size:13px;line-height:1.5;color:${COLOR.secundario}">${e(b.nota)}</p>` : ""}
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:${COLOR.secundario}">${e(marca)} · Este es un mensaje automático, no hace falta responderlo.</p>
</td></tr></table>
</body></html>`;
}

function texto(marca: string, b: Bloque) {
  return [
    b.titulo, "",
    ...b.parrafos, "",
    ...(b.detalle ?? []).map(([k, v, url]) => {
      const seguro = url ? enlaceSeguro(url) : null;
      return seguro ? `${k}: ${v} (${seguro})` : `${k}: ${v}`;
    }),
    ...(b.boton ? ["", `${b.boton.texto}: ${b.boton.url}`] : []),
    ...(b.secundario ? ["", `${b.secundario.texto}: ${b.secundario.url}`] : []),
    ...(b.nota ? ["", b.nota] : []),
    "", "—", `${marca} · Este es un mensaje automático, no hace falta responderlo.`,
  ].join("\n").replace(/\n{3,}/g, "\n\n");
}

function armar(marca: string, asunto: string, b: Bloque): MensajeEmail {
  const m = limpiarLinea(marca, 100) || "NailNet";
  const limpio: Bloque = { ...b, titulo: limpiarLinea(b.titulo), parrafos: b.parrafos.map(p => limpiarLinea(p, 1000)), detalle: b.detalle?.map(([k, v, url]): Fila => [limpiarLinea(k, 100), limpiarLinea(v, 300), url ?? null]) };
  return { asunto: limpiarLinea(asunto), html: html(m, limpio), texto: texto(m, limpio) };
}

// ─── Reservas ────────────────────────────────────────────────────────────────

export type ItemTurno = { servicio: string; profesional: string | null; inicio: Date };
export type DatosEmailReserva = {
  /** Nombre de la organización: la marca del email (p. ej. «Sicurella»). */
  marca: string;
  sede: string;
  timezone: string;
  cliente: string;
  items: ItemTurno[];
  /** Contacto de la sede, si lo cargó. `whatsapp`: solo dígitos con código de país. */
  direccion?: string | null;
  /** Ficha del local en Google Maps; sin ella, la dirección lleva a una búsqueda en Maps. */
  mapsUrl?: string | null;
  whatsapp?: string | null;
  /** El email lleva el `.ics` del turno adjunto: se lo cuenta a la clienta. */
  conCalendario?: boolean;
  /** Enlace «Cancelar turno» (doc 68) y hasta cuándo se puede, en palabras («hasta 30 minutos antes»). Sin él, el email deriva a la sede. */
  cancelar?: { url: string; plazo: string } | null;
};

/** Frase sobre el `.ics` adjunto, al principio de la nota. */
const AVISO_CALENDARIO = {
  agregar: "Abrí el archivo adjunto para agregar el turno a tu calendario.",
  actualizar: "Si tenías el turno en tu calendario, abrí el archivo adjunto para actualizarlo.",
  quitar: "Si tenías el turno en tu calendario, abrí el archivo adjunto para quitarlo.",
} as const;
const conAviso = (d: DatosEmailReserva, aviso: keyof typeof AVISO_CALENDARIO, nota: string) => (d.conCalendario ? `${AVISO_CALENDARIO[aviso]} ${nota}` : nota);

/**
 * Fila de la dirección, clickeable a Google Maps. Con enlace pero sin dirección escrita, igual se ofrece
 * el mapa. Sin ninguno de los dos, no hay fila.
 */
function filaDireccion(d: { marca: string; sede: string; direccion?: string | null; mapsUrl?: string | null }): Fila[] {
  const url = enlaceMaps({ mapsUrl: d.mapsUrl, direccion: d.direccion, lugar: `${d.marca} ${d.sede}` });
  if (d.direccion) return [["Dirección", d.direccion, url]];
  return url ? [["Cómo llegar", "Ver en Google Maps", url]] : [];
}

function detalleTurno(d: DatosEmailReserva): Fila[] {
  const primero = d.items[0]!;
  const { fecha, hora } = fechaHora(primero.inicio, d.timezone);
  const servicios = d.items.map(i => i.servicio).join(" + ");
  const profesionales = [...new Set(d.items.map(i => i.profesional).filter((p): p is string => !!p))].join(", ");
  return [
    ["Día", fecha],
    ["Hora", `${hora} h`],
    [d.items.length > 1 ? "Servicios" : "Servicio", servicios],
    ...(profesionales ? [["Con", profesionales] as [string, string]] : []),
    ["Sede", d.sede],
    ...filaDireccion(d),
  ];
}
const saludo = (nombre: string) => { const n = limpiarLinea(nombre, 80); return n ? `Hola, ${n}.` : "Hola."; };
/** Cómo cancelar o cambiar el turno: con el botón si el email lo lleva; si no, con la sede. */
function comoCambiar(d: DatosEmailReserva) {
  const sede = d.whatsapp ? `escribinos por WhatsApp al ${whatsappLegible(d.whatsapp)}` : "comunicate con la sede";
  if (!d.cancelar || !enlaceSeguro(d.cancelar.url)) return `Si necesitás cancelar o cambiar el turno, ${sede}.`;
  return `Si no podés venir, cancelalo con el botón ${d.cancelar.plazo}. Para cambiar el horario, ${sede}.`;
}
/** El botón lleva a una página que muestra el turno y pide confirmar: abrir el enlace no cancela. */
function botonCancelar(d: DatosEmailReserva): Pick<Bloque, "secundario"> {
  const url = d.cancelar && enlaceSeguro(d.cancelar.url);
  return url ? { secundario: { texto: "Cancelar turno", url } } : {};
}

export function emailReservaConfirmada(d: DatosEmailReserva): MensajeEmail {
  const { fecha, hora } = fechaHora(d.items[0]!.inicio, d.timezone);
  return armar(d.marca, `Tu turno en ${d.marca} ${d.sede} está confirmado: ${fecha}, ${hora} h`, {
    titulo: "Tu turno está confirmado",
    parrafos: [saludo(d.cliente), `Te esperamos en ${d.marca} ${d.sede}. Estos son los datos de tu turno:`],
    detalle: detalleTurno(d),
    ...(d.whatsapp ? { boton: { texto: "¿Dudas? Escribinos por WhatsApp", url: enlaceWhatsapp(d.whatsapp) } } : {}),
    ...botonCancelar(d),
    nota: conAviso(d, "agregar", `${comoCambiar(d)} Te pedimos llegar unos minutos antes.`),
  });
}

/** `saldoAFavor`: la seña que quedó a favor de la clienta al cancelar este turno, ya en pesos. */
export function emailReservaCancelada(d: DatosEmailReserva & { saldoAFavor?: string | null }): MensajeEmail {
  const { fecha, hora } = fechaHora(d.items[0]!.inicio, d.timezone);
  return armar(d.marca, `Tu turno del ${fecha}, ${hora} h en ${d.marca} ${d.sede} fue cancelado`, {
    titulo: "Tu turno fue cancelado",
    parrafos: [
      saludo(d.cliente),
      ...(d.saldoAFavor ? [`Tu seña de ${d.saldoAFavor} quedó a tu favor en ${d.marca} ${d.sede}: la descontamos la próxima vez que vengas.`] : []),
      "Cancelamos este turno:",
    ],
    detalle: detalleTurno(d),
    nota: conAviso(d, "quitar", "Si no pediste la cancelación o querés reservar otro horario, comunicate con la sede."),
  });
}

export function emailReservaReprogramada(d: DatosEmailReserva & { anterior: Date }): MensajeEmail {
  const { fecha, hora } = fechaHora(d.items[0]!.inicio, d.timezone);
  const antes = fechaHora(d.anterior, d.timezone);
  return armar(d.marca, `Cambiamos tu turno en ${d.marca} ${d.sede}: ahora es el ${fecha}, ${hora} h`, {
    titulo: "Tu turno cambió de horario",
    parrafos: [saludo(d.cliente), `Tu turno del ${antes.fecha} a las ${antes.hora} h quedó reprogramado. Estos son los datos nuevos:`],
    detalle: detalleTurno(d),
    ...botonCancelar(d),
    nota: conAviso(d, "actualizar", `El horario anterior ya no está reservado. ${comoCambiar(d)}`),
  });
}

// ─── Cuenta de cliente en el portal (doc 33) ─────────────────────────────────

/** Código de 6 dígitos para entrar al portal. Va también en el asunto: se lee sin abrir el email. */
export function emailCodigoAcceso(d: { marca: string; codigo: string; minutos: number }): MensajeEmail {
  if (!/^\d{6}$/.test(d.codigo)) throw new Error("Código de acceso inválido");
  return armar(d.marca, `${d.codigo} es tu código para entrar a ${d.marca}`, {
    titulo: "Tu código para entrar",
    parrafos: ["Hola.", `Usá este código para entrar a tu cuenta de ${d.marca} y ver tus turnos:`],
    detalle: [["Código", d.codigo]],
    nota: `Vence en ${d.minutos} minutos y vale una sola vez. Si no lo pediste, ignorá este mensaje: nadie puede entrar sin el código.`,
  });
}

// ─── Gift cards (doc 35) ─────────────────────────────────────────────────────

/**
 * El código de una gift card, para quien la recibe. El código es al portador: el email lo advierte para que
 * no se comparta. Vale solo en la sede que la vendió y hasta su vencimiento.
 */
export function emailGiftCard(d: { marca: string; sede: string; direccion?: string | null; mapsUrl?: string | null; timezone: string; codigo: string; de: string; para: string | null; mensaje: string | null; servicios: string[]; vence: Date }): MensajeEmail {
  if (!/^SIC-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(d.codigo)) throw new Error("Código de gift card inválido");
  const vence = new Intl.DateTimeFormat("es-AR", { timeZone: d.timezone, day: "numeric", month: "long", year: "numeric" }).format(d.vence);
  const de = limpiarLinea(d.de, 80);
  return armar(d.marca, `${de} te regaló una gift card de ${d.marca}`, {
    titulo: "Te regalaron una gift card",
    parrafos: [
      saludo(d.para ?? ""),
      `${de} te regaló ${d.servicios.length > 1 ? "estos servicios" : "este servicio"} en ${d.marca} ${d.sede}.`,
      ...(d.mensaje ? [`«${d.mensaje}»`] : []),
    ],
    detalle: [
      ["Código", d.codigo],
      [d.servicios.length > 1 ? "Servicios" : "Servicio", d.servicios.join(" + ")],
      ["Sede", d.sede],
      ...filaDireccion(d),
      ["Vence", vence],
    ],
    nota: `Reservá tu turno y mostrá el código al pagar: cada servicio se usa una vez. Vale solo en ${d.marca} ${d.sede} hasta el ${vence}. Cuidá el código: lo puede usar quien lo tenga.`,
  });
}

// ─── Comprobantes (doc 36) ───────────────────────────────────────────────────

/** Fecha de un comprobante (solo día, «2026-12-05») como «05/12/2026». */
export const fechaComprobante = (iso: string) => { const [a, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}/${a}`; };

/**
 * Factura C o nota de crédito C autorizada, con el enlace al PDF de Facturante (el comprobante con validez fiscal).
 * Los importes y fechas llegan ya formateados.
 */
export function emailFactura(d: {
  marca: string; sede: string; clase: "FACTURA" | "NOTA_CREDITO"; numero: string; fecha: string; monto: string; descripcion: string;
  emisor: string; cuit: string; cae: string | null; caeVence: string | null; pdfUrl: string | null; cliente?: string | null;
}): MensajeEmail {
  const nombre = d.clase === "FACTURA" ? "Factura C" : "Nota de crédito C";
  const pdf = d.pdfUrl ? enlaceSeguro(d.pdfUrl) : null;
  return armar(d.marca, `${nombre} ${d.numero} · ${d.marca} ${d.sede}`, {
    titulo: `Tu ${d.clase === "FACTURA" ? "factura" : "nota de crédito"}`,
    parrafos: [
      saludo(d.cliente ?? ""),
      d.clase === "FACTURA" ? `Te enviamos la factura de tu compra en ${d.marca} ${d.sede}.` : `Te enviamos la nota de crédito que anula una factura de ${d.marca} ${d.sede}.`,
    ],
    detalle: [
      ["Comprobante", `${nombre} ${d.numero}`],
      ["Fecha", d.fecha],
      ["Detalle", d.descripcion],
      ["Importe", d.monto],
      ["Emisor", `${d.emisor} · CUIT ${d.cuit}`],
      ...(d.cae ? [["CAE", d.caeVence ? `${d.cae} (vence ${d.caeVence})` : d.cae] as [string, string]] : []),
    ],
    ...(pdf ? { boton: { texto: "Descargar el comprobante (PDF)", url: pdf } } : {}),
    nota: pdf ? "El PDF es el comprobante con validez fiscal, emitido ante ARCA." : "Si necesitás el PDF, pedilo en la sede.",
  });
}

/** Recibo sin validez fiscal de una venta: lo vendido, los totales y los cobros, con la leyenda de la letra X. */
export function emailRecibo(d: {
  marca: string; sede: string; direccion?: string | null; numero: string; fecha: string; emisor?: { razonSocial: string; cuit: string } | null;
  cliente: string | null; items: [string, string][]; totales: [string, string][]; anulada: boolean;
}): MensajeEmail {
  return armar(d.marca, `Recibo N.º ${d.numero} · ${d.marca} ${d.sede}`, {
    titulo: `Recibo X N.º ${d.numero}`,
    parrafos: [
      saludo(d.cliente ?? ""),
      `Te enviamos el recibo de tu compra en ${d.marca} ${d.sede} del ${d.fecha}.`,
      ...(d.anulada ? ["Esta venta está anulada."] : []),
    ],
    detalle: [...d.items, ...d.totales],
    nota: [
      d.emisor ? `${d.emisor.razonSocial} · CUIT ${d.emisor.cuit}` : null,
      d.direccion ? `${d.sede} · ${d.direccion}` : d.sede,
      "Documento no válido como factura.",
    ].filter(Boolean).join(" · "),
  });
}

// ─── Acceso al backoffice ────────────────────────────────────────────────────

export function emailRecuperacion(d: { marca: string; nombre: string; enlace: string; minutos: number }): MensajeEmail {
  const url = enlaceSeguro(d.enlace);
  if (!url) throw new Error("Enlace de recuperación inválido");
  return armar(d.marca, `Elegí una nueva contraseña para ${d.marca}`, {
    titulo: "Recuperá tu acceso",
    parrafos: [saludo(d.nombre), `Recibimos un pedido para cambiar la contraseña de tu usuario en ${d.marca}. Para elegir una nueva, usá este enlace:`],
    boton: { texto: "Elegir nueva contraseña", url },
    nota: `El enlace vale una sola vez y vence en ${d.minutos} minutos. Si no lo pediste, ignorá este mensaje: tu contraseña no cambia.`,
  });
}

/** «72 horas» o, si falta menos de una hora, «40 minutos». */
const plazo = (ms: number) => ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)} horas` : `${Math.max(1, Math.floor(ms / 60_000))} minutos`;

export function emailInvitacion(d: { marca: string; nombre: string; enlace: string; restanteMs: number }): MensajeEmail {
  const url = enlaceSeguro(d.enlace);
  if (!url) throw new Error("Enlace de activación inválido");
  return armar(d.marca, `Activá tu usuario en ${d.marca}`, {
    titulo: "Activá tu usuario",
    parrafos: [saludo(d.nombre), `Te crearon un usuario en el sistema de gestión de ${d.marca}. Para empezar a usarlo, elegí tu contraseña con este enlace:`],
    boton: { texto: "Elegir mi contraseña", url },
    nota: `El enlace vale una sola vez y vence en ${plazo(d.restanteMs)}. Si no esperabas este mensaje, ignoralo.`,
  });
}

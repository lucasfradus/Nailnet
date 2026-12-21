/**
 * Archivo de calendario (iCalendar, RFC 5545) que acompaña a los emails del turno, para que la clienta lo
 * agregue a su calendario con un toque. Puro: recibe los datos y devuelve el texto del `.ics`.
 *
 * Un turno es un solo evento, del inicio del primer servicio al fin del último. Para que reprogramar o
 * cancelar no deje eventos duplicados o viejos, todas las versiones de un turno comparten el `UID` (el de
 * la reserva original de la cadena de reprogramaciones, `uidTurno`) y cada versión sube `SEQUENCE`:
 * - confirmación y reprogramación: `METHOD:REQUEST` con la secuencia = cantidad de reprogramaciones. Una
 *   versión nueva pisa a la anterior en el calendario.
 * - cancelación: `METHOD:CANCEL` con una secuencia más. El calendario borra el evento.
 *
 * `ORGANIZER` es el remitente de los emails y la clienta va como `ATTENDEE` ya aceptada y con `RSVP=FALSE`:
 * Gmail y Apple lo muestran como invitación sin pedirle que responda.
 */

export type EventoTurno = {
  /** Id de la reserva original de la cadena: el mismo en todas las versiones del turno. */
  reservaRaizId: string;
  /** Cuántas veces se reprogramó (0 la primera). */
  reprogramaciones: number;
  cancelado: boolean;
  inicio: Date;
  fin: Date;
  /** «Masajes Relajantes · Sicurella Distrito 57». */
  titulo: string;
  /** Dirección, para el mapa del calendario. */
  lugar: string;
  /** Detalle en varias líneas: servicios, profesional, cómo llegar, contacto. */
  descripcion: string;
  /** Enlace del evento (la ficha o la búsqueda en Google Maps). */
  url?: string | null;
  organizador: { nombre: string; email: string };
  asistente: { nombre: string; email: string };
};

/**
 * UID del turno en los calendarios. Lo comparten el email y el botón «Apple / Outlook» del portal, así
 * que agregarlo desde los dos lados no lo duplica.
 */
export const uidTurno = (reservaRaizId: string) => {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(reservaRaizId)) throw new Error("Id de reserva inválido");
  return `reserva-${reservaRaizId}@nailnet`;
};

/** Fecha y hora en UTC, formato básico de iCalendar: 20261221T150000Z. */
const fechaUtc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** Escapa un valor de texto (RFC 5545 §3.3.11): barra, punto y coma, coma y saltos de línea. */
export const escaparTexto = (t: string) => t.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
  .replace(/[\\;,]/g, c => `\\${c}`).replace(/\n/g, "\\n");

/** Un parámetro (CN=…): entre comillas, sin comillas adentro ni caracteres de control. */
const parametro = (t: string) => `"${t.replace(/["\u0000-\u001f\u007f]/g, "").trim().slice(0, 100)}"`;

/** Una dirección mailto: sin espacios ni caracteres que rompan la línea. */
function mailto(email: string) {
  const limpio = email.trim();
  if (!/^[^\s<>@"]+@[^\s<>@"]+\.[^\s<>@"]+$/.test(limpio)) throw new Error("Email inválido para el calendario");
  return `mailto:${limpio}`;
}

const utf8 = new TextEncoder();
/**
 * Corta la línea en tramos de hasta 75 octetos (RFC 5545 §3.1); los siguientes empiezan con un espacio,
 * que cuenta dentro de los 75. Nunca parte un carácter UTF-8.
 */
export function plegar(linea: string): string {
  const partes: string[] = [];
  let actual = "", octetos = 0;
  for (const c of linea) {
    const n = utf8.encode(c).length;
    if (octetos + n > (partes.length ? 74 : 75)) { partes.push(actual); actual = ""; octetos = 0; }
    actual += c; octetos += n;
  }
  partes.push(actual);
  return partes.join("\r\n ");
}

/** El `.ics` del turno, con saltos CRLF. */
export function calendarioTurno(e: EventoTurno, ahora = new Date()): string {
  if (!(e.fin > e.inicio)) throw new Error("El turno termina antes de empezar");
  const lineas = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//NailNet//Turnos//ES",
    "CALSCALE:GREGORIAN",
    `METHOD:${e.cancelado ? "CANCEL" : "REQUEST"}`,
    "BEGIN:VEVENT",
    `UID:${uidTurno(e.reservaRaizId)}`,
    `SEQUENCE:${Math.max(0, Math.trunc(e.reprogramaciones)) + (e.cancelado ? 1 : 0)}`,
    `DTSTAMP:${fechaUtc(ahora)}`,
    `DTSTART:${fechaUtc(e.inicio)}`,
    `DTEND:${fechaUtc(e.fin)}`,
    `SUMMARY:${escaparTexto(e.titulo)}`,
    `LOCATION:${escaparTexto(e.lugar)}`,
    `DESCRIPTION:${escaparTexto(e.descripcion)}`,
    ...(e.url && /^https:\/\/[^\s]+$/.test(e.url) ? [`URL:${e.url}`] : []),
    `ORGANIZER;CN=${parametro(e.organizador.nombre)}:${mailto(e.organizador.email)}`,
    `ATTENDEE;CN=${parametro(e.asistente.nombre)};ROLE=REQ-PARTICIPANT;PARTSTAT=${e.cancelado ? "DECLINED" : "ACCEPTED"};RSVP=FALSE:${mailto(e.asistente.email)}`,
    `STATUS:${e.cancelado ? "CANCELLED" : "CONFIRMED"}`,
    "TRANSP:OPAQUE",
    // Recordatorios: un día antes (como el .ics del portal) y dos horas antes, para los turnos del mismo día.
    ...(e.cancelado ? [] : ["-P1D", "-PT2H"].flatMap(cuando => [
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${escaparTexto(e.titulo)}`, `TRIGGER:${cuando}`, "END:VALARM",
    ])),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lineas.map(plegar).join("\r\n") + "\r\n";
}

export type AdjuntoEmail = { nombre: string; contenido: string; tipo: string };

/** Adjunto listo para el transporte: nombre, contenido y tipo MIME con el método (lo leen Gmail y Outlook). */
export function adjuntoCalendario(e: EventoTurno, ahora = new Date()): AdjuntoEmail {
  return {
    nombre: e.cancelado ? "turno-cancelado.ics" : "turno.ics",
    contenido: calendarioTurno(e, ahora),
    tipo: `text/calendar; charset=utf-8; method=${e.cancelado ? "CANCEL" : "REQUEST"}`,
  };
}

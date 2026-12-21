import { test } from "node:test";
import assert from "node:assert/strict";
import { adjuntoCalendario, calendarioTurno, escaparTexto, plegar, uidTurno, type EventoTurno } from "../src/calendario.ts";

const RAIZ = "6f1c1a2e-0b5d-4c3a-9e8f-1a2b3c4d5e6f";
const ahora = new Date("2026-12-20T10:00:00Z");
const evento: EventoTurno = {
  reservaRaizId: RAIZ, reprogramaciones: 0, cancelado: false,
  inicio: new Date("2026-12-21T15:00:00Z"), fin: new Date("2026-12-21T16:00:00Z"),
  titulo: "Masajes Relajantes · Sicurella Distrito 57",
  lugar: "Sicurella Distrito 57, Acceso Norte Ramal Pilar 80, B1629 Pilar Centro",
  descripcion: "Masajes Relajantes con Macarena, 12:00 h\nCómo llegar: https://maps.app.goo.gl/AbC123",
  url: "https://maps.app.goo.gl/AbC123",
  organizador: { nombre: "Sicurella", email: "turnos@sicurella.example" },
  asistente: { nombre: "Sandra", email: "sandra@example.com" },
};
/** Las líneas lógicas, con los pliegues deshechos. */
const lineas = (ics: string) => ics.replace(/\r\n /g, "").split("\r\n");

test("confirmación: invitación con UID estable, horario en UTC y recordatorios", () => {
  const ics = calendarioTurno(evento, ahora);
  assert.ok(ics.endsWith("\r\n") && !/[^\r]\n/.test(ics), "saltos CRLF");
  const l = lineas(ics);
  for (const esperada of [
    "METHOD:REQUEST", `UID:reserva-${RAIZ}@nailnet`, "SEQUENCE:0", "DTSTAMP:20261220T100000Z",
    "DTSTART:20261221T150000Z", "DTEND:20261221T160000Z", "STATUS:CONFIRMED", "URL:https://maps.app.goo.gl/AbC123",
    `ORGANIZER;CN="Sicurella":mailto:turnos@sicurella.example`,
    `ATTENDEE;CN="Sandra";ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:sandra@example.com`,
    "LOCATION:Sicurella Distrito 57\\, Acceso Norte Ramal Pilar 80\\, B1629 Pilar Centro",
    "DESCRIPTION:Masajes Relajantes con Macarena\\, 12:00 h\\nCómo llegar: https://maps.app.goo.gl/AbC123",
    "TRIGGER:-P1D", "TRIGGER:-PT2H",
  ]) assert.ok(l.includes(esperada), esperada);
  assert.equal(l.filter(x => x === "BEGIN:VALARM").length, 2);
});

test("reprogramación pisa la versión anterior; cancelación la borra", () => {
  const reprogramado = lineas(calendarioTurno({ ...evento, reprogramaciones: 2 }, ahora));
  assert.ok(reprogramado.includes(`UID:reserva-${RAIZ}@nailnet`) && reprogramado.includes("SEQUENCE:2") && reprogramado.includes("METHOD:REQUEST"));
  const cancelado = lineas(calendarioTurno({ ...evento, reprogramaciones: 2, cancelado: true }, ahora));
  for (const esperada of ["METHOD:CANCEL", "SEQUENCE:3", "STATUS:CANCELLED", `UID:reserva-${RAIZ}@nailnet`]) assert.ok(cancelado.includes(esperada), esperada);
  assert.ok(!cancelado.includes("BEGIN:VALARM"), "sin recordatorios");
  assert.ok(cancelado.some(x => x.includes("PARTSTAT=DECLINED")));
});

test("adjunto: nombre y tipo con el método", () => {
  assert.deepEqual({ ...adjuntoCalendario(evento, ahora), contenido: "" }, { nombre: "turno.ics", contenido: "", tipo: "text/calendar; charset=utf-8; method=REQUEST" });
  const c = adjuntoCalendario({ ...evento, cancelado: true }, ahora);
  assert.equal(c.nombre, "turno-cancelado.ics");
  assert.equal(c.tipo, "text/calendar; charset=utf-8; method=CANCEL");
});

test("escape, pliegue a 75 octetos sin partir caracteres e inyección de líneas", () => {
  assert.equal(escaparTexto("a,b;c\\d\r\ne"), "a\\,b\\;c\\\\d\\ne");
  const larga = `DESCRIPTION:${"ñ".repeat(100)}`;
  const plegada = plegar(larga);
  for (const tramo of plegada.split("\r\n")) assert.ok(Buffer.byteLength(tramo, "utf8") <= 75, tramo);
  assert.equal(plegada.replace(/\r\n /g, ""), larga);
  // Un nombre con salto de línea no agrega propiedades al evento.
  const ics = calendarioTurno({ ...evento, titulo: "Uñas\r\nATTENDEE:mailto:otro@example.com", asistente: { nombre: "Sandra\"\r\nX", email: "sandra@example.com" } }, ahora);
  assert.equal(lineas(ics).filter(x => x.startsWith("ATTENDEE")).length, 1);
  assert.ok(lineas(ics).includes("SUMMARY:Uñas\\nATTENDEE:mailto:otro@example.com"));
});

test("datos inválidos fallan en vez de armar un archivo roto", () => {
  assert.throws(() => calendarioTurno({ ...evento, fin: evento.inicio }, ahora));
  assert.throws(() => calendarioTurno({ ...evento, asistente: { nombre: "X", email: "no es email" } }, ahora));
  assert.throws(() => uidTurno("x\r\nUID:otro"));
  assert.ok(!lineas(calendarioTurno({ ...evento, url: "javascript:alert(1)" }, ahora)).some(x => x.startsWith("URL")));
});

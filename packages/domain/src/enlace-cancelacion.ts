import { createHmac, timingSafeEqual } from "node:crypto";
import type { Llavero } from "./secretos.ts";

/**
 * Enlace «Cancelar turno» de los emails (doc 68). Solo servidor. Es una firma del id de la reserva con una clave
 * derivada del llavero: no se guarda en la base y repetir un envío da el mismo enlace (Resend rechaza un reintento
 * con otro contenido). Vale para ese turno y nada más. Cuándo deja de servir lo decide el estado del turno, que se
 * lee cada vez: empezó, se canceló o se reprogramó.
 */
const PROPOSITO = "nailnet.cancelar-turno.v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function firma(clave: Buffer, reservaId: string) {
  // Clave propia de este uso: la del llavero cifra credenciales y no se usa directo para firmar.
  const derivada = createHmac("sha256", clave).update(PROPOSITO).digest();
  return createHmac("sha256", derivada).update(reservaId).digest();
}

export function tokenCancelacion(llavero: Llavero, reservaId: string): string {
  const id = reservaId.toLowerCase();
  if (!UUID.test(id)) throw new Error("Reserva inválida");
  return [llavero.activa, Buffer.from(id.replace(/-/g, ""), "hex").toString("base64url"), firma(llavero.claves.get(llavero.activa)!, id).toString("base64url")].join(".");
}

/** El id de la reserva si la firma es buena; null si no. Acepta claves anteriores del llavero, que siguen en él al rotar. */
export function reservaDeToken(llavero: Llavero, token: string | null): string | null {
  const partes = token?.match(/^(v\d{1,6})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/);
  const clave = partes && llavero.claves.get(partes[1]!);
  if (!partes || !clave) return null;
  const id = Buffer.from(partes[2]!, "base64url").toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const recibida = Buffer.from(partes[3]!, "base64url"), esperada = firma(clave, id);
  return recibida.length === esperada.length && timingSafeEqual(recibida, esperada) ? id : null;
}

/** El secreto va después de «#»: el navegador no lo manda al servidor ni a otros sitios. */
export const urlCancelacion = (portal: string, token: string) => `${portal}/cancelar#${token}`;

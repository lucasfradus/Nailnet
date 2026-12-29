import { claveIdempotenciaValida, validarReservaPublica } from "@nailnet/contracts/publico";
import { AccesoDenegado } from "@nailnet/domain";
import { sesionCliente } from "@nailnet/database/cuenta-cliente";
import { crearReservaPublica } from "@nailnet/database/publico";
import { db } from "@/lib/db";
import { cuentaClientePorEmail } from "@/lib/emails";
import { bearer, invalido, ipDe, json, leerJson, opciones, portalDe, responderError } from "@/lib/publico";

export const OPTIONS = opciones;

/** Email verificado por la sesión de cliente, si viene una vigente (doc 33). Una sesión vencida no impide reservar como invitada. */
async function emailDeSesion(request: Request) {
  const token = bearer(request);
  if (!token) return null;
  try { return (await sesionCliente(db(), token)).email; }
  catch (e) { if (e instanceof AccesoDenegado) return null; throw e; }
}

/**
 * Crea una reserva desde el portal. Exige Idempotency-Key; 201 creada, 409 no disponible o clave reutilizada,
 * 422 inválida (o EMAIL_NO_VERIFICADO), 429 límite. Con sesión de cliente (`Authorization: Bearer`) y el mismo
 * email, actualiza los datos de su ficha (doc 33).
 */
export async function POST(request: Request) {
  try {
    const clave = request.headers.get("idempotency-key");
    if (!claveIdempotenciaValida(clave)) return invalido(request, "Falta Idempotency-Key válida (16 a 100 caracteres)");
    const validacion = validarReservaPublica(await leerJson(request));
    if (!validacion.ok) return invalido(request, validacion.mensaje);
    // Con la cuenta disponible (hay envío de códigos), reservar exige el email verificado (reunión con Sicurella, 2026-12-02).
    const r = await crearReservaPublica(db(), { solicitud: validacion.valor, claveIdempotencia: clave, ip: ipDe(request), userAgent: request.headers.get("user-agent"), portal: portalDe(request), emailVerificado: await emailDeSesion(request), exigirEmailVerificado: cuentaClientePorEmail() });
    return json(request, r.cuerpo, r.codigo);
  } catch (e) { return responderError(request, e); }
}

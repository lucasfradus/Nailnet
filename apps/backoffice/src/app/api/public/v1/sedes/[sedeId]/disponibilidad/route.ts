import { MAXIMO_SERVICIOS_RESERVA } from "@nailnet/contracts/publico";
import { disponibilidadPublica } from "@nailnet/database/publico";
import { db } from "@/lib/db";
import { invalido, json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/**
 * ?fecha=AAAA-MM-DD&servicio=<id>&profesional=<id|vacío> (servicio y profesional repetibles, en orden).
 * `aLaVez=<n>` (repetible): el servicio en la posición n empieza junto con el anterior (pares simultáneos).
 * Carrito (doc 44): hasta 5 servicios; sin ningún `aLaVez`, el servidor arma solo qué va a la vez.
 */
export async function GET(request: Request, { params }: { params: Promise<{ sedeId: string }> }) {
  try {
    const q = new URL(request.url).searchParams;
    const servicios = q.getAll("servicio"), profesionales = q.getAll("profesional"), aLaVez = new Set(q.getAll("aLaVez").map(Number));
    if (!q.get("fecha") || !servicios.length || servicios.length > MAXIMO_SERVICIOS_RESERVA) return invalido(request, `Indicá fecha y entre 1 y ${MAXIMO_SERVICIOS_RESERVA} servicios`);
    const items = servicios.map((servicioId, i) => ({ servicioId, profesionalId: profesionales[i] || null, ...(i > 0 && aLaVez.has(i) ? { conAnterior: true } : {}) }));
    return json(request, { turnos: await disponibilidadPublica(db(), (await params).sedeId, q.get("fecha")!, items) });
  } catch (e) { return responderError(request, e); }
}

import type { AccesoClienteDisponible } from "@nailnet/contracts/publico";
import { organizacionPublica } from "@nailnet/database/publico";
import { db } from "@/lib/db";
import { cuentaClientePorEmail } from "@/lib/emails";
import { json, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/** Si el portal ofrece «Entrar» (doc 33). En producción depende de que el envío de emails esté habilitado. */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  try {
    await organizacionPublica(db(), (await params).slug);
    return json(request, { disponible: cuentaClientePorEmail() } satisfies AccesoClienteDisponible);
  } catch (e) { return responderError(request, e); }
}

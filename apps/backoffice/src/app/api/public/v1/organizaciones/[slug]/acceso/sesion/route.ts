import { codigoAccesoValido, validarEmail, type SesionClienteRespuesta } from "@nailnet/contracts/publico";
import { verificarCodigoCliente } from "@nailnet/database/cuenta-cliente";
import { db } from "@/lib/db";
import { invalido, json, leerJson, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/** Canjea el código por una sesión (doc 33). 201 con el token; 422 si el código es incorrecto o venció. */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  try {
    const cuerpo = await leerJson(request, 1_000) as { email?: unknown; codigo?: unknown } | null;
    if (!validarEmail(cuerpo?.email)) return invalido(request, "Email inválido");
    if (!codigoAccesoValido(cuerpo.codigo)) return invalido(request, "El código tiene 6 números");
    const s = await verificarCodigoCliente(db(), { slug: (await params).slug, email: cuerpo.email, codigo: cuerpo.codigo });
    return json(request, { token: s.token, expiraEn: s.expiraEn.toISOString() } satisfies SesionClienteRespuesta, 201);
  } catch (e) { return responderError(request, e); }
}

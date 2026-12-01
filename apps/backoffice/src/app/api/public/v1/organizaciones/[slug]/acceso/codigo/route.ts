import { validarEmail } from "@nailnet/contracts/publico";
import { solicitarCodigoCliente } from "@nailnet/database/cuenta-cliente";
import { llaveroEntorno } from "@nailnet/database/configuracion";
import { CifradoNoConfigurado, type Llavero } from "@nailnet/domain/secretos";
import { db } from "@/lib/db";
import { cuentaClientePorEmail } from "@/lib/emails";
import { invalido, ipDe, json, leerJson, opciones, responderError } from "@/lib/publico";

export const OPTIONS = opciones;
/**
 * Pide un código de acceso (doc 33). Responde 202 exista o no una clienta con ese email: no revela quién
 * es clienta. 429 si se pidieron demasiados. El código sale por email desde el worker (outbox).
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  try {
    if (!cuentaClientePorEmail()) return invalido(request, "El acceso con código no está disponible todavía.");
    const cuerpo = await leerJson(request, 1_000) as { email?: unknown } | null;
    if (!validarEmail(cuerpo?.email)) return invalido(request, "Email inválido");
    // Sin llavero (desarrollo fuera de Docker) no hay cifrado ni email: el código se muestra en la consola.
    // En producción falla cerrado.
    let llavero: Llavero | null = null;
    try { llavero = llaveroEntorno(); } catch (e) { if (!(e instanceof CifradoNoConfigurado) || process.env.NODE_ENV === "production") throw e; }
    const r = await solicitarCodigoCliente(db(), { slug: (await params).slug, email: cuerpo.email, ip: ipDe(request), llavero });
    if (!llavero) console.info(`[desarrollo, sin NAILNET_CLAVES_CIFRADO] Código de acceso para ${r.email}: ${r.codigo}`);
    return json(request, { ok: true }, 202);
  } catch (e) { return responderError(request, e); }
}

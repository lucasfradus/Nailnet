import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { mesDe, sumarDias } from "@nailnet/domain/gastos";
import { DatosInvalidos } from "@nailnet/database/access";
import { requerirOrganizacion } from "@/lib/contexto";

export type Q = Record<"desde" | "hasta" | "fecha" | "tipo" | "medio" | "caja" | "rubro" | "categoria", string | undefined>;
export type Contexto = NonNullable<Awaited<ReturnType<typeof contextoFinanzas>>>;

/** El dueño y la sede elegida arriba. Quien no puede ver los reportes financieros recibe «no encontrado». null: sin sedes. */
export async function contextoFinanzas() {
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verFinanzas) notFound();
  if (!sede) return null;
  const hoy = aLocal(new Date(), sede.timezone).fecha, mes = mesDe(hoy);
  return { actor: sesion.usuario.id, org: organizacion.id, sede, hoy, mes, mesAnterior: mesDe(sumarDias(mes.desde, -1)) };
}

/** Un filtro inválido no rompe la pantalla: avisa y muestra lo de siempre. */
export async function conAviso<T>(pedido: () => Promise<T>, porDefecto: () => Promise<T>): Promise<{ r: T; error: string | null }> {
  try { return { r: await pedido(), error: null }; }
  catch (e) {
    if (e instanceof AccesoDenegado) notFound();
    if (e instanceof DatosInvalidos) return { r: await porDefecto(), error: e.message };
    throw e;
  }
}
export const flujoPorDefecto = (c: Pick<Contexto, "hoy" | "mes">) => ({ desde: c.mes.desde, hasta: sumarDias(c.hoy, 30) });

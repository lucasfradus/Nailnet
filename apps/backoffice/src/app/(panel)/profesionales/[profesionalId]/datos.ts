import { cache } from "react";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import type { PestanaFicha } from "@nailnet/domain/ficha-staff";
import { obtenerProfesional } from "@nailnet/database/profesionales";
import { obtenerReglasComision } from "@nailnet/database/comisiones";
import { obtenerLegajo } from "@nailnet/database/legajo-staff";
import { modalidadesDeSede } from "@nailnet/database/sueldos";
import { firmasDeProfesional } from "@nailnet/database/consentimiento-staff";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";

const oNull = <T,>(p: Promise<T>) => p.catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });

export const RUTA: Record<PestanaFicha, string> = { datos: "", jornada: "jornada", servicios: "servicios", pagos: "pagos", uniformes: "uniformes" };
export const enlaceFicha = (id: string, p: PestanaFicha) => `/profesionales/${id}${RUTA[p] && `/${RUTA[p]}`}`;

/**
 * La ficha para quien mira, una sola vez por pedido: la usan la cabecera (layout) y cada pestaña. Cada parte la autoriza
 * su repositorio; null es «no la ve». Las pestañas la piden por su cuenta porque el layout no se vuelve a ejecutar al
 * navegar entre ellas.
 */
export const cargarFicha = cache(async (profesionalId: string) => {
  const { sesion, organizacion, sedes, puede } = await requerirOrganizacion();
  const actorId = sesion.usuario.id;
  const p = await oNull(obtenerProfesional(db(), actorId, organizacion.id, profesionalId));
  if (!p) notFound();
  const [comisiones, firmas, legajo, pagos] = await Promise.all([
    // L01 (doc 33): reglas de comisión y acceso, para la administración.
    puede.verComisiones ? oNull(obtenerReglasComision(db(), actorId, organizacion.id, p.id)) : null,
    // Null si no administra a esta persona o si la ficha no tiene usuario (no entra al sistema, no firma).
    oNull(firmasDeProfesional(db(), actorId, organizacion.id, p.id)),
    p.editable ? obtenerLegajo(db(), actorId, organizacion.id, p.id) : null,
    // Cómo cobra en cada sede (la modalidad se cambia desde Comisiones, el dueño).
    Promise.all(p.sedes.filter(s => s.activo).map(async s => {
      const m = await oNull(modalidadesDeSede(db(), actorId, organizacion.id, { sedeId: s.sedeId, profesionalId: p.id }));
      return m && { sedeId: s.sedeId, sede: s.nombre, vigente: m.vigente, puedeCambiar: m.puedeCambiar };
    })).then(l => l.filter(x => x !== null)),
  ]);
  // Quien solo consulta (recepción) ve la jornada y las ausencias.
  const pestanas = ([
    ["datos", p.editable], ["jornada", true], ["servicios", p.editable || !!comisiones], ["pagos", pagos.length > 0 || !!comisiones?.editable || !!firmas], ["uniformes", p.editable],
  ] as [PestanaFicha, boolean][]).filter(([, ve]) => ve).map(([id]) => id);
  return { actorId, organizacionId: organizacion.id, sedes, p, comisiones, firmas, legajo, pagos, pestanas };
});

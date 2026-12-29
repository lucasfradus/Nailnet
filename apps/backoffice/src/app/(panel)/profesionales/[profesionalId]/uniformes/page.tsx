import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { uniformesDePersona } from "@nailnet/database/uniformes";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { FormEntrega } from "../../../uniformes/formularios";
import { UniformesPersona } from "../../../uniformes/vista";
import { cargarFicha } from "../datos";

export const metadata: Metadata = { title: "Uniformes · Staff · Sicurella" };
const hoyEn = (timezone = "America/Argentina/Buenos_Aires") => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());

/** Qué uniforme tiene la persona, y las entregas y devoluciones (doc 61). */
export default async function UniformesStaff({ params }: { params: Promise<{ profesionalId: string }> }) {
  const { profesionalId } = await params;
  const { actorId, organizacionId, pestanas } = await cargarFicha(profesionalId);
  if (!pestanas.includes("uniformes")) notFound();
  const { sede } = await requerirOrganizacion();
  const u = await uniformesDePersona(db(), actorId, organizacionId, profesionalId).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!u) notFound();
  return <>
    {u.sedes.length > 0 && u.catalogo.length > 0 && <details className="desplegable">
      <summary>+ Entregar uniforme</summary>
      <FormEntrega id={randomUUID()} profesionalId={profesionalId} sedes={u.sedes} sedeInicial={sede?.id ?? null} catalogo={u.catalogo} propuesta={u.propuesta} />
    </details>}
    <UniformesPersona u={u} hoy={u.sedes[0]?.hoy ?? hoyEn(sede?.timezone)} />
  </>;
}

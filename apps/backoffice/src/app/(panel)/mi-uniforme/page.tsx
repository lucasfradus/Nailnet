import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { uniformesDePersona } from "@nailnet/database/uniformes";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { UniformesPersona } from "../uniformes/vista";

export const metadata: Metadata = { title: "Mi uniforme · Sicurella" };

/** Doc 61: lo que tiene quien entra. Solo mira y firma sus recibos. */
export default async function MiUniforme() {
  const { sesion, organizacion } = await requerirOrganizacion();
  const u = await uniformesDePersona(db(), sesion.usuario.id, organizacion.id, null);
  if (!u) notFound();
  return <section className="panel">
    <h1>Mi uniforme</h1>
    <UniformesPersona u={u} hoy="" propio />
    <p className="ayuda pie-tabla">Si algo no coincide con lo que tenés, avisale a la administración de tu sede.</p>
  </section>;
}

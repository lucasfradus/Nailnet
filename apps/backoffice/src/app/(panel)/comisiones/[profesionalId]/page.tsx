import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { periodosRapidos } from "@nailnet/domain/comisiones";
import { DatosInvalidos } from "@nailnet/database/access";
import { comisionesProfesional } from "@nailnet/database/comisiones";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { listarLiquidaciones } from "@nailnet/database/liquidaciones";
import { ListaLiquidaciones, SelectorPeriodo, VistaComisiones } from "../vista";

export const metadata: Metadata = { title: "Comisiones de la profesional · Sicurella" };

/** L01 (doc 33). La administración ve lo mismo que la profesional, con el vínculo a cada venta. */
export default async function ComisionesProfesional({ params, searchParams }: { params: Promise<{ profesionalId: string }>; searchParams: Promise<{ desde?: string; hasta?: string }> }) {
  const [{ profesionalId }, q] = await Promise.all([params, searchParams]);
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verComisiones && !puede.misComisiones) notFound();
  const hoy = aLocal(new Date(), sede?.timezone ?? "America/Argentina/Buenos_Aires").fecha;
  const mes = periodosRapidos(hoy).find(p => p.clave === "mes")!;
  const pedir = (desde: string, hasta: string) => comisionesProfesional(db(), sesion.usuario.id, organizacion.id, { profesionalId, desde, hasta });
  let error: string | null = null;
  const c = await pedir(q.desde || mes.desde, q.hasta || mes.hasta).catch(async (e: unknown) => {
    if (e instanceof AccesoDenegado) notFound();
    if (e instanceof DatosInvalidos) { error = e.message; return pedir(mes.desde, mes.hasta); }
    throw e;
  });
  // Las de la sede elegida arriba, si el actor la administra (la profesional ve las suyas en Mis comisiones).
  const liquidaciones = !c.propia && sede ? await listarLiquidaciones(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, profesionalId: c.profesional.id }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }) : null;

  return <section className="panel comisiones">
    <p className="eyebrow"><Link href={`/comisiones?${new URLSearchParams({ desde: c.desde, hasta: c.hasta })}`}>COMISIONES</Link></p>
    <div className="fila-cabecera">
      <h1>{c.profesional.nombre}</h1>
      {!c.propia && <span className="en-linea">
        {liquidaciones && <Link className="boton" href={`/comisiones/${c.profesional.id}/liquidar`}>Liquidar</Link>}
        <Link className="boton secundario" href={`/profesionales/${c.profesional.id}#comisiones`}>Configurar comisiones</Link>
      </span>}
    </div>
    <SelectorPeriodo ruta={`/comisiones/${c.profesional.id}`} hoy={hoy} desde={c.desde} hasta={c.hasta} />
    {error && <p className="alerta error" role="alert">{error}. Se muestra el mes en curso.</p>}
    <VistaComisiones c={c} />
    {liquidaciones && sede && <>
      <h2 className="subtitulo">Liquidaciones en {sede.nombre}</h2>
      <ListaLiquidaciones liquidaciones={liquidaciones} mostrar="nada" />
    </>}
  </section>;
}

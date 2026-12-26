import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { porcentajeEditable } from "@nailnet/domain/comisiones";
import { listarCatalogo } from "@nailnet/database/catalogo";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { accionHabilidades } from "../../../acciones";
import { cargarFicha } from "../datos";
import { ReglasComision } from "../seccion-comisiones";
import { TablaServicios } from "../tabla-servicios";

export const metadata: Metadata = { title: "Servicios · Staff · Sicurella" };

/** Habilidades, servicios habilitados y sus comisiones. */
export default async function ServiciosStaff({ params }: { params: Promise<{ profesionalId: string }> }) {
  const { profesionalId } = await params;
  const { p, comisiones, pestanas, actorId, organizacionId } = await cargarFicha(profesionalId);
  if (!pestanas.includes("servicios")) notFound();
  const catalogo = p.editable ? await listarCatalogo(db(), actorId, organizacionId) : null;
  const tiene = new Set(p.skillIds);

  return <>
    {catalogo && <>
      <h2 className="subtitulo">Habilidades y servicios</h2>
      <p className="ayuda">Tildá una categoría para habilitarla entera. {comisiones ? "La comisión de la categoría vale para todos sus servicios; un % en un servicio la pisa. Sin %, ese servicio no va a comisión (a sueldo). Rige para las ventas que se registren desde ahora." : ""}</p>
      <Formulario accion={accionHabilidades} boton="Guardar">
        <input type="hidden" name="profesionalId" value={p.id} />
        <fieldset><legend>Habilidades</legend>{catalogo.skills.map(s => <label key={s.id} className="check"><input type="checkbox" name="skillId" value={s.id} defaultChecked={tiene.has(s.id)} />{s.nombre}</label>)}
          {!catalogo.skills.length && <span className="ayuda">El master todavía no cargó habilidades.</span>}</fieldset>
        {/* Reunión con Sicurella (2026-12-02): servicios agrupados por categoría, con la comisión en la misma tabla. */}
        <TablaServicios habilitados={p.servicioIds}
          categorias={catalogo.categorias.map(c => ({ id: c.id, nombre: c.nombre, servicios: c.servicios.filter(s => s.activo).map(s => ({ id: s.id, nombre: s.nombre, faltan: s.skills.filter(x => !tiene.has(x.skillId)).length })) })).filter(c => c.servicios.length)}
          porcentajes={Object.fromEntries((comisiones?.reglas ?? []).map(r => [r.tipo === "categoria" ? `categoria:${r.categoriaId}` : `servicio:${r.servicioId}`, porcentajeEditable(r.porcentaje)]))}
          comisiones={comisiones ? (comisiones.editable ? "editar" : "ver") : null} />
      </Formulario>
    </>}

    {/* Con la tabla de servicios a la vista, las reglas se editan ahí. */}
    {comisiones && !catalogo && <ReglasComision r={comisiones} />}
  </>;
}

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Formulario } from "@/components/formulario";
import { EditorImagen } from "@/components/imagen";
import { accionActualizarProfesional, accionFotoProfesional } from "../../acciones";
import { CamposPuesto } from "../campos-puesto";
import { cargarFicha, enlaceFicha } from "./datos";
import { SeccionLegajo } from "./seccion-legajo";

export const metadata: Metadata = { title: "Staff · Sicurella" };

/** Datos y legajo. Quien solo consulta (recepción) va directo a la jornada. */
export default async function DatosStaff({ params }: { params: Promise<{ profesionalId: string }> }) {
  const { profesionalId } = await params;
  const { p, legajo, comisiones } = await cargarFicha(profesionalId);
  if (!p.editable) redirect(enlaceFicha(p.id, "jornada"));

  return <>
    <details className="desplegable"><summary>Editar datos</summary>
      <Formulario accion={accionActualizarProfesional} boton="Guardar">
        <input type="hidden" name="profesionalId" value={p.id} />
        <div className="grilla">
          <label>Nombre<input name="nombre" defaultValue={p.nombre} required maxLength={80} /></label>
          <label>Apellido<input name="apellido" defaultValue={p.apellido ?? ""} maxLength={80} /></label>
          <CamposPuesto key={`${p.puesto}-${p.atiendeTurnos}`} puesto={p.puesto} atiende={p.atiendeTurnos} />
          <label className="check"><input type="checkbox" name="activo" defaultChecked={p.activo} />Activo</label>
        </div>
      </Formulario>
      <p className="ayuda">Sin «Atiende turnos» (limpieza o administración, por ejemplo) no aparece en «libres» y no se le ofrecen ni asignan turnos. Si tiene turnos por delante, pasalos antes a otra persona.</p>
    </details>

    <h2 className="subtitulo" id="foto">Foto</h2>
    <EditorImagen accion={accionFotoProfesional} ocultos={{ profesionalId: p.id }} imagenId={p.fotoId} titulo={`Foto de ${p.nombre}`} retrato />
    <p className="ayuda">La foto y el nombre con la inicial del apellido se muestran en el portal de reservas.</p>

    {legajo && <SeccionLegajo profesionalId={p.id} d={legajo} conUsuario={!!comisiones?.usuario} />}
  </>;
}

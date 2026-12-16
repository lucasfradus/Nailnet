import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CabeceraFicha, FormServicio } from "@/components/catalogo";
import { EditorImagen } from "@/components/imagen";
import { cargarCatalogo } from "@/lib/catalogo";
import { Formulario } from "@/components/formulario";
import { accionImagenServicio, accionSimultaneos } from "../../../acciones";

export const metadata: Metadata = { title: "Servicio · Sicurella" };

export default async function EditarServicio({ params, searchParams }: { params: Promise<{ servicioId: string }>; searchParams: Promise<{ creado?: string }> }) {
  const [{ servicioId }, { creado }] = await Promise.all([params, searchParams]);
  const { cat, sede } = await cargarCatalogo();
  const servicio = cat.categorias.flatMap(c => c.servicios).find(s => s.id === servicioId);
  if (!servicio) notFound();
  return <section className="panel">
    <CabeceraFicha volver="/catalogo" seccion="Servicios y precios" titulo={servicio.nombre} />
    {creado && <p className="alerta ok" role="status">Servicio creado. Sumale una imagen y {sede ? <Link href={`/catalogo?editar=${servicio.id}#s-${servicio.id}`}>definí su precio en {sede.nombre}</Link> : "definí su precio en cada sede"} para ofrecerlo.</p>}
    <section id="imagen" className="form-seccion ficha-form"><h2>Imagen</h2>
      <EditorImagen accion={accionImagenServicio} ocultos={{ servicioId: servicio.id }} imagenId={servicio.imagenId} titulo={`Imagen de ${servicio.nombre}`} />
    </section>
    <FormServicio cat={cat} servicio={servicio} />
    {/* Reunión con Sicurella (2026-12-02): pares que el portal ofrece «a la vez», con dos profesionales. */}
    <section className="form-seccion ficha-form"><h2>A la vez con</h2>
      <p className="ayuda">Servicios que la clienta puede reservar online al mismo tiempo que {servicio.nombre}, con otra persona del staff (por ejemplo, manos y pies). Arrancan juntos y el turno dura lo que el más largo. Recepción puede combinar cualquier servicio.</p>
      <Formulario accion={accionSimultaneos} boton="Guardar">
        <input type="hidden" name="servicioId" value={servicio.id} />
        {cat.categorias.map(c => c.servicios.some(s => s.id !== servicio.id) && <fieldset key={c.id} className="grupo-checks">
          <legend>{c.nombre}</legend>
          {c.servicios.filter(s => s.id !== servicio.id).map(s => <label key={s.id} className="check">
            <input type="checkbox" name="simultaneos" value={s.id} defaultChecked={servicio.simultaneos.includes(s.id)} />{s.nombre}{s.activo ? "" : " (inactivo)"}
          </label>)}
        </fieldset>)}
      </Formulario>
    </section>
  </section>;
}

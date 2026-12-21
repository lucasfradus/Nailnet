import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { consentimientoStaffPendiente, misFirmasStaff, ultimosDatosFirmante } from "@nailnet/database/consentimiento-staff";
import { camposDelTexto } from "@nailnet/domain/consentimiento-staff";
import { FormularioFirma } from "@/components/formulario-firma";
import { Marca } from "@/components/marca";
import { organizacionElegida } from "@/lib/contexto";
import { fechaDia } from "@/lib/etiquetas";
import { db } from "@/lib/db";
import { requerirSesion } from "@/lib/sesion";
import { salir } from "../acceso/actions";
import { firmarConsentimiento } from "./acciones";

export const metadata: Metadata = { title: "Consentimiento · Sicurella" };

/**
 * Doc 47: fuera del panel (sin lateral ni menú). El panel manda acá a quien tiene el rol Staff y no firmó la versión
 * vigente; quien no tiene nada pendiente vuelve al inicio.
 */
export default async function FirmarConsentimiento() {
  const sesion = await requerirSesion();
  const organizacion = await organizacionElegida(sesion.usuario.id);
  if (!organizacion) redirect("/");
  const pendiente = await consentimientoStaffPendiente(db(), sesion.usuario.id, organizacion.id);
  if (!pendiente) redirect("/");
  const firmoAntes = (await misFirmasStaff(db(), sesion.usuario.id, organizacion.id)).firmas.length > 0;
  const campos = camposDelTexto(pendiente.texto);
  // Doc 53: lo que completó la vez anterior; el nombre de la cuenta como punto de partida la primera vez.
  const inicial = campos.length ? { nombre: sesion.usuario.nombre, ...(await ultimosDatosFirmante(db(), sesion.usuario.id, organizacion.id)) } : {};
  return <main className="acceso acceso-ancho">
    <Marca />
    <section className="tarjeta">
      <p className="eyebrow">{firmoAntes ? "SE ACTUALIZÓ EL TEXTO" : "ANTES DE EMPEZAR"}</p>
      <h1>{pendiente.titulo}</h1>
      <p>Hola, {sesion.usuario.nombre}. {firmoAntes
        ? "El texto que firmaste cambió. Para seguir usando NailNet, leé la versión nueva y firmala."
        : campos.length ? "Para usar NailNet, completá tus datos, leé el texto y firmalo." : "Para usar NailNet, leé este texto y firmalo."}</p>
      <p className="ayuda">Versión {pendiente.version}. Al firmar queda registrada la fecha, tu firma, {campos.length ? "los datos que completaste" : "tu nombre"} y desde qué conexión y navegador firmaste.</p>
      <FormularioFirma accion={firmarConsentimiento} versionId={pendiente.id} texto={pendiente.texto} campos={campos} inicial={inicial} fecha={fechaDia(new Date())} />
      <form action={salir} className="salir-firma"><button className="secundario">Salir sin firmar</button></form>
    </section>
  </main>;
}

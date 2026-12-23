import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ingresoStaffPendiente, misFirmasStaff, ultimosDatosFirmante } from "@nailnet/database/consentimiento-staff";
import { camposDelTexto } from "@nailnet/domain/consentimiento-staff";
import { FormularioFirma } from "@/components/formulario-firma";
import { FormularioFotosDni } from "@/components/fotos-dni";
import { Marca } from "@/components/marca";
import { organizacionElegida } from "@/lib/contexto";
import { fechaDia } from "@/lib/etiquetas";
import { db } from "@/lib/db";
import { requerirSesion } from "@/lib/sesion";
import { salir } from "../acceso/actions";
import { firmarConsentimiento, subirFotosDni } from "./acciones";

export const metadata: Metadata = { title: "Consentimiento · Sicurella" };

/**
 * Doc 47: fuera del panel (sin lateral ni menú). El panel manda acá a quien tiene el rol Staff y no firmó la versión
 * vigente o no subió las fotos de su DNI (doc 56: a quien ya firmó se le piden solas); quien no tiene nada pendiente vuelve al inicio.
 */
export default async function FirmarConsentimiento() {
  const sesion = await requerirSesion();
  const organizacion = await organizacionElegida(sesion.usuario.id);
  if (!organizacion) redirect("/");
  const ingreso = await ingresoStaffPendiente(db(), sesion.usuario.id, organizacion.id);
  if (!ingreso) redirect("/");
  const pendiente = ingreso.consentimiento;
  if (!pendiente) return <main className="acceso acceso-ancho">
    <Marca />
    <section className="tarjeta">
      <p className="eyebrow">ANTES DE SEGUIR</p>
      <h1>Fotos de tu DNI</h1>
      <p>Hola, {sesion.usuario.nombre}. Para seguir usando NailNet, subí {ingreso.dni.length === 2 ? "una foto del frente y otra del dorso" : `una foto del ${ingreso.dni[0] === "FRENTE" ? "frente" : "dorso"}`} de tu DNI. El consentimiento ya lo firmaste: no hace falta firmarlo otra vez.</p>
      <p className="ayuda">Las ve solo la administración de tu sede. Que se lean bien los números.</p>
      <FormularioFotosDni accion={subirFotosDni} lados={ingreso.dni} boton="Guardar y entrar" />
      <form action={salir} className="salir-firma"><button className="secundario">Salir</button></form>
    </section>
  </main>;
  const ultima = (await misFirmasStaff(db(), sesion.usuario.id, organizacion.id)).firmas[0];
  const firmoAntes = !!ultima;
  // Doc 58: la administración anuló su firma de esta misma versión.
  const anulada = ultima?.version === pendiente.version ? ultima.anulada : null;
  const campos = camposDelTexto(pendiente.texto);
  // Doc 53: lo que completó la vez anterior; el nombre de la cuenta como punto de partida la primera vez.
  const inicial = campos.length ? { nombre: sesion.usuario.nombre, ...(await ultimosDatosFirmante(db(), sesion.usuario.id, organizacion.id)) } : {};
  return <main className="acceso acceso-ancho">
    <Marca />
    <section className="tarjeta">
      <p className="eyebrow">{anulada ? "HAY QUE FIRMAR DE NUEVO" : firmoAntes ? "SE ACTUALIZÓ EL TEXTO" : "ANTES DE EMPEZAR"}</p>
      <h1>{pendiente.titulo}</h1>
      <p>Hola, {sesion.usuario.nombre}. {anulada
        ? `La administración anuló tu firma anterior para que la hagas de nuevo${campos.length ? ": completá tus datos otra vez, revisalos y firmá" : ""}. Motivo: ${anulada.motivo}`
        : firmoAntes
        ? "El texto que firmaste cambió. Para seguir usando NailNet, leé la versión nueva y firmala."
        : campos.length ? "Para usar NailNet, completá tus datos, leé el texto y firmalo." : "Para usar NailNet, leé este texto y firmalo."}</p>
      <p className="ayuda">Versión {pendiente.version}. Al firmar queda registrada la fecha, tu firma, {campos.length ? "los datos que completaste" : "tu nombre"} y desde qué conexión y navegador firmaste.</p>
      <FormularioFirma accion={firmarConsentimiento} versionId={pendiente.id} texto={pendiente.texto} campos={campos} inicial={inicial} fecha={fechaDia(new Date())} ladosDni={ingreso.dni} />
      <form action={salir} className="salir-firma"><button className="secundario">Salir sin firmar</button></form>
    </section>
  </main>;
}

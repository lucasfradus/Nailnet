import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { obtenerFirmaStaff } from "@nailnet/database/consentimiento-staff";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { fechaHora } from "@/lib/etiquetas";
import { Imprimir } from "./imprimir";

export const metadata: Metadata = { title: "Consentimiento firmado · Sicurella" };

/**
 * Doc 47: constancia de una firma del consentimiento del staff, para leer o imprimir (guardar como PDF desde el
 * navegador). La ven la persona que firmó, el master y quien administra el staff en alguna de sus sedes.
 */
export default async function FirmaStaff({ params }: { params: Promise<{ firmaId: string }> }) {
  const { firmaId } = await params;
  const { sesion, organizacion } = await requerirOrganizacion();
  const f = await obtenerFirmaStaff(db(), sesion.usuario.id, organizacion.id, firmaId).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!f) notFound();
  return <section className="panel constancia-firma">
    <p className="eyebrow">CONSENTIMIENTO DEL STAFF · {organizacion.nombre.toUpperCase()}</p>
    <h1>{f.titulo}</h1>
    <p className="ayuda">Versión {f.version}, publicada el {fechaHora(f.publicadaEn)}.</p>
    <div className="texto-legal">{f.texto}</div>
    <h2 className="subtitulo">Firma</h2>
    <img className="firma-trazo" src={`data:image/png;base64,${f.firmaPng}`} alt={`Firma de ${f.nombre}`} />
    <dl>
      <dt>Firmó</dt><dd>{f.nombre}</dd>
      <dt>Usuario</dt><dd>{f.email}</dd>
      <dt>Fecha y hora</dt><dd>{fechaHora(f.fecha)} (hora de Buenos Aires)</dd>
      <dt>Conexión (IP)</dt><dd>{f.ip ?? "No registrada"}</dd>
      <dt>Navegador</dt><dd>{f.userAgent ?? "No registrado"}</dd>
      <dt>Constancia</dt><dd><code>{f.id}</code></dd>
    </dl>
    <div className="acciones no-imprimir"><Imprimir /></div>
  </section>;
}

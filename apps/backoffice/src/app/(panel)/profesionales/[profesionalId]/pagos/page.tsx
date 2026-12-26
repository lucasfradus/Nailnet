import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { NOMBRE_MODALIDAD } from "@nailnet/domain/sueldos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { Formulario } from "@/components/formulario";
import { fechaHora } from "@/lib/etiquetas";
import { accionAnularFirmaStaff } from "../../../acciones";
import { cargarFicha } from "../datos";
import { AccesoComisiones } from "../seccion-comisiones";

export const metadata: Metadata = { title: "Pagos y accesos · Staff · Sicurella" };

/** Cómo cobra, el usuario con el que entra y el consentimiento firmado. */
export default async function PagosStaff({ params }: { params: Promise<{ profesionalId: string }> }) {
  const { profesionalId } = await params;
  const { p, comisiones, firmas, pagos, pestanas } = await cargarFicha(profesionalId);
  if (!pestanas.includes("pagos")) notFound();

  return <>
    {pagos.length > 0 && <>
      <h2 className="subtitulo" id="pago">Cómo cobra</h2>
      <div className="tabla">{pagos.map(x => <article key={x.sedeId} className="fila fila-cabecera">
        <div><h2>{!x.vigente ? "Comisión" : NOMBRE_MODALIDAD[x.vigente.tipo]}{x.vigente?.sueldoMensual ? ` · ${formatoPesos(x.vigente.sueldoMensual)} por mes` : ""}{x.vigente?.tarifaHora ? ` · ${formatoPesos(x.vigente.tarifaHora)} la hora` : ""}</h2>
          <p className="ayuda">{x.sede}{!x.vigente && !p.atiendeTurnos ? " · No atiende clientas: falta cargarle un sueldo o un valor por hora" : ""}</p></div>
        <Link className="boton secundario" href={`/comisiones/${p.id}#modalidad`}>{x.puedeCambiar ? "Cambiar" : "Ver"}</Link>
      </article>)}</div>
      <p className="ayuda">Sueldo, por hora o comisión: lo define el dueño, por sede. No hace falta que tenga acceso al sistema para cobrar.</p>
    </>}
    {comisiones && <p><Link href={`/comisiones/${p.id}`}>Ver sus comisiones y liquidaciones →</Link></p>}

    {comisiones && <AccesoComisiones r={comisiones} />}

    {/* Doc 47: estado del consentimiento del staff, para quien administra a esta persona. */}
    {firmas && <>
      <h2 className="subtitulo">Consentimiento</h2>
      {!firmas.vigente ? <p className="ayuda">Todavía no hay un consentimiento del staff publicado.</p>
        : firmas.firmoVigente ? <p>Firmó la versión vigente ({firmas.vigente.version}).</p>
          : <p className="alerta aviso">Todavía no firmó la versión {firmas.vigente.version}: la va a firmar la próxima vez que entre.</p>}
      {firmas.firmas.length > 0 && <ul className="lista-simple">{firmas.firmas.map(f => <li key={f.id}>
        Versión {f.version} · firmada el {fechaHora(f.fecha)}{f.anulada && <> · <strong>anulada</strong> ({f.anulada.motivo})</>} · <Link href={`/firmas-staff/${f.id}`}>ver constancia</Link>
      </li>)}</ul>}
      {/* Doc 58: si completó mal los datos, se anula la firma y la hace de nuevo. */}
      {firmas.puedeAnular && firmas.firmas.filter(f => f.vigente).map(f => <details key={f.id}><summary>Pedir que firme de nuevo</summary>
        <Formulario accion={accionAnularFirmaStaff} boton="Anular y pedir otra firma" secundario
          confirmar={`¿Anular la firma de ${p.nombre}? No va a poder usar el sistema hasta completar sus datos y firmar otra vez. No se puede deshacer.`}>
          <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="firmaId" value={f.id} />
          <label>Motivo<input name="motivo" required minLength={3} maxLength={200} placeholder="Completó mal el CUIT" /></label>
          <p className="ayuda">Para cuando se equivocó al completar sus datos. El formulario le aparece vacío, junto con este motivo. La firma anterior no se borra: queda como anulada.</p>
        </Formulario>
      </details>)}
    </>}
  </>;
}

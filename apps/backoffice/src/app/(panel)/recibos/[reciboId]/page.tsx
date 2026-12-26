import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import type { LineaRecibo } from "@nailnet/domain/recibos-staff";
import { formatoPesos } from "@nailnet/domain/ventas";
import { obtenerRecibo } from "@nailnet/database/recibos-staff";
import { Formulario } from "@/components/formulario";
import { requerirOrganizacion } from "@/lib/contexto";
import { db } from "@/lib/db";
import { fechaHora } from "@/lib/etiquetas";
import { MEDIOS } from "../../gastos/comun";
import { Imprimir } from "../../ventas/gift-cards/[giftCardId]/imprimir";
import { accionObservarRecibo } from "../acciones";
import { AcreditarPapel, FirmarRecibo } from "../formularios";
import { ESTADO_RECIBO, OBSERVACION } from "../vista";

export const metadata: Metadata = { title: "Recibo de pago · Sicurella" };
const fecha = (f: string) => f.split("-").reverse().join("/");
const pesos = (centavos: string) => formatoPesos(BigInt(centavos));
const Lineas = ({ lineas }: { lineas: LineaRecibo[] }) => lineas.map((l, i) => <tr key={i}>
  <td>{l.concepto}{l.detalle && <small>{l.detalle}</small>}</td><td className="num">{pesos(l.monto)}</td>
</tr>);

/** Doc 60: el recibo de un pago al staff, para leer, firmar o imprimir. Lo ven la persona, la administración y el dueño. */
export default async function Recibo({ params }: { params: Promise<{ reciboId: string }> }) {
  const { reciboId } = await params;
  const { sesion, organizacion, puede } = await requerirOrganizacion();
  const r = await obtenerRecibo(db(), sesion.usuario.id, organizacion.id, reciboId).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!r) notFound();
  const c = r.contenido, e = ESTADO_RECIBO[r.estado], f = r.firma;

  return <section className="panel constancia-firma recibo-staff">
    <p className="eyebrow">{c.organizacion.toUpperCase()} · {c.sede.toUpperCase()}</p>
    <div className="fila-cabecera"><h1>Recibo de pago</h1><span className={`tag no-imprimir ${e.clase}`}>{e.etiqueta}</span></div>
    <dl>
      <dt>Recibe</dt><dd>{c.nombre}</dd>
      {r.dni && <><dt>DNI</dt><dd>{r.dni}</dd></>}
      <dt>Sede</dt><dd>{c.sede}</dd>
      <dt>Período</dt><dd>{fecha(c.desde)} al {fecha(c.hasta)}</dd>
      <dt>Fecha de pago</dt><dd>{fecha(c.pagadoEl)}</dd>
      <dt>Medio</dt><dd>{c.medioPago ? MEDIOS[c.medioPago as keyof typeof MEDIOS] ?? c.medioPago : "Sin entrega de dinero: lo cubrieron los adelantos"}</dd>
    </dl>
    <table className="recibo-detalle">
      <thead><tr><th scope="col">Detalle</th><th scope="col" className="num">Importe</th></tr></thead>
      <tbody>
        <Lineas lineas={c.lineas} />
        {c.adelantos.length > 0 && <>
          <tr className="recibo-subtotal"><td>Subtotal</td><td className="num">{pesos(c.generado)}</td></tr>
          <Lineas lineas={c.adelantos} />
        </>}
      </tbody>
      <tfoot><tr><th scope="row">Total pagado</th><td className="num">{pesos(c.total)}</td></tr></tfoot>
    </table>
    <p className="ayuda">Comprobante interno del pago. No es un recibo de sueldo.</p>
    {r.liquidacionId && (!r.esPropio || puede.misComisiones || puede.verComisiones) && <p className="no-imprimir"><Link href={`/comisiones/liquidaciones/${r.liquidacionId}`}>Ver la liquidación</Link></p>}

    {r.observaciones.length > 0 && <div className="no-imprimir">
      <h2 className="subtitulo">Avisos</h2>
      <ul className="lista-simple">{r.observaciones.map(o => <li key={o.id}>{fechaHora(o.createdAt)} · <strong>{OBSERVACION[o.tipo]}</strong>: {o.comentario}</li>)}</ul>
      {!f && !r.esPropio && <p className="ayuda">Revisalo con {c.nombre}. Cuando se resuelva, puede firmar el recibo igual.</p>}
    </div>}

    {f ? <>
      <h2 className="subtitulo">{f.tipo === "PAPEL" ? "Firmado en papel" : "Firma"}</h2>
      {f.png && <img className="firma-trazo" src={`data:image/png;base64,${f.png}`} alt={`Firma de ${c.nombre}`} />}
      <dl>
        {f.tipo === "PAPEL" ? <><dt>Lo acreditó</dt><dd>{f.por} ({f.email})</dd></> : <><dt>Firmó</dt><dd>{c.nombre}</dd><dt>Usuario</dt><dd>{f.email}</dd></>}
        <dt>Fecha y hora</dt><dd>{fechaHora(f.fecha)} (hora de Buenos Aires)</dd>
        {f.tipo === "DIGITAL" && <><dt>Conexión (IP)</dt><dd>{f.ip ?? "No registrada"}</dd><dt>Navegador</dt><dd>{f.userAgent ?? "No registrado"}</dd></>}
        <dt>Recibo</dt><dd><code>{r.id}</code></dd>
      </dl>
      {f.conFoto && <img className="recibo-foto" src={`/api/recibos/${r.id}/foto`} alt="Foto del recibo firmado en papel" />}
    </> : <div className="recibo-a-mano" aria-hidden="true"><span>Firma</span><span>Aclaración</span><span>DNI</span><span>Fecha</span></div>}

    {r.puede.firmar && <div className="no-imprimir">
      <h2 className="subtitulo">Firmá el recibo</h2>
      <p className="ayuda">Al firmar confirmás que recibiste este pago. Después no se puede cambiar.</p>
      <FirmarRecibo reciboId={r.id} dni={r.dni} />
      <details className="desplegable">
        <summary>Algo no está bien</summary>
        <Formulario accion={accionObservarRecibo} boton="Avisar a la administración" secundario>
          <input type="hidden" name="reciboId" value={r.id} />
          <fieldset className="opciones-aviso"><legend>¿Qué pasó?</legend>
            <label className="check"><input type="radio" name="tipo" value="NO_RECIBIDO" required /> No lo recibí</label>
            <label className="check"><input type="radio" name="tipo" value="MONTO_NO_COINCIDE" required /> El monto no coincide</label>
          </fieldset>
          <label>Contá qué pasó<textarea name="comentario" required minLength={3} maxLength={500} rows={3} /></label>
          <p className="ayuda">Lo ven el dueño y la administración de la sede. Cuando se resuelva, volvé acá y firmá.</p>
        </Formulario>
      </details>
    </div>}
    {!f && !r.esPropio && <div className="no-imprimir">
      {r.puede.acreditar ? <>
        <h2 className="subtitulo">Firma en papel</h2>
        <p className="ayuda">{c.nombre} no tiene usuario. Imprimí el recibo, hacé que lo firme y marcalo acá.</p>
        <AcreditarPapel reciboId={r.id} nombre={c.nombre} />
      </> : <p className="alerta aviso">Falta la firma de {c.nombre}. Lo firma desde su usuario: le aparece en el inicio y en Mis comisiones.</p>}
    </div>}
    <div className="acciones no-imprimir"><Imprimir /></div>
  </section>;
}

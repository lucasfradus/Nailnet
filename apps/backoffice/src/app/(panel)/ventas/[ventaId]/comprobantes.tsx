import Link from "next/link";
import type { comprobantesDeVenta } from "@nailnet/database/facturacion";
import { Formulario } from "@/components/formulario";
import { accionEmitirRecibo, accionEnviarComprobante, accionEnviarRecibo, accionFacturarVenta, accionReintentarComprobante } from "../acciones";
import { fechaCorta, pesos } from "../comun";

type Datos = Awaited<ReturnType<typeof comprobantesDeVenta>>;

const ESTADO: Record<string, { texto: string; clase: string }> = {
  PENDIENTE: { texto: "En cola", clase: "estado-pendiente" },
  EMITIENDO: { texto: "Enviando", clase: "estado-pendiente" },
  EN_PROCESO: { texto: "Esperando a ARCA", clase: "estado-pendiente" },
  AUTORIZADO: { texto: "Autorizada", clase: "estado-completada" },
  RECHAZADO: { texto: "Rechazada", clase: "estado-anulada" },
  ERROR: { texto: "No se emitió", clase: "estado-anulada" },
  INCIERTO: { texto: "Revisar", clase: "estado-anulada" },
  DESCARTADO: { texto: "Descartada", clase: "" },
};
const ORIGEN: Record<string, string> = { AUTOMATICO: "automática (Mercado Pago)", MANUAL: "pedida desde la venta", ANULACION: "por la anulación" };

/** Facturas, notas de crédito y recibo de la venta (doc 36). */
export function Comprobantes({ ventaId, datos }: { ventaId: string; datos: Datos }) {
  const { comprobantes, puede } = datos;
  return <>
    <h2 className="subtitulo">Comprobantes</h2>
    <div className="tabla">
      {comprobantes.map(c => {
        const e = ESTADO[c.estado] ?? { texto: c.estado, clase: "" };
        const nombre = `${c.clase === "FACTURA" ? "Factura C" : "Nota de crédito C"}${c.deSena ? " · seña" : ""}`;
        return <article key={c.id} className={c.estado === "DESCARTADO" ? "fila inactiva" : "fila"}>
          <div className="fila-cabecera">
            <span>{nombre} {c.numeroCompleto ? <strong>{c.numeroCompleto}</strong> : null} <span className={`tag ${e.clase}`}>{e.texto}</span>{c.ambiente === "PRUEBA" ? <> <span className="tag">prueba</span></> : null}</span>
            <span className={c.clase === "NOTA_CREDITO" ? "tag importe-negativo" : "tag"}>{c.clase === "NOTA_CREDITO" ? "−" : ""}{pesos(c.monto)}</span>
          </div>
          <p className="ayuda">
            {fechaCorta(c.fecha)} · {c.receptor} · {ORIGEN[c.origen]}
            {c.cae ? ` · CAE ${c.cae}${c.caeVence ? ` (vence ${fechaCorta(c.caeVence)})` : ""}` : ""}
            {c.pdfUrl ? <> · <a href={c.pdfUrl} target="_blank" rel="noopener noreferrer">Ver PDF</a></> : null}
          </p>
          {c.error && c.estado !== "DESCARTADO" && <p className="ayuda">{c.error}</p>}
          {puede.reintentar && (c.estado === "ERROR" || c.estado === "RECHAZADO") && <Formulario accion={accionReintentarComprobante} boton="Reintentar" className="en-linea" secundario>
            <input type="hidden" name="comprobanteId" value={c.id} />
          </Formulario>}
          {puede.enviar && c.estado === "AUTORIZADO" && <EnviarEmail accion={accionEnviarComprobante} email={datos.emailCliente} campo={{ comprobanteId: c.id }} />}
          {puede.reintentar && c.estado === "INCIERTO" && <Formulario accion={accionReintentarComprobante} boton="No existe en Facturante: reintentar" className="en-linea" secundario
            confirmar="Facturante no confirmó si este comprobante se emitió. Reintentá solo si en su panel comprobaste que NO existe: si existe, se emitiría dos veces.">
            <input type="hidden" name="comprobanteId" value={c.id} />
          </Formulario>}
        </article>;
      })}
      {datos.devuelta && <p className="ayuda">Mercado Pago devolvió esta compra: sus facturas se anularon con nota de crédito y no se vuelve a facturar. La gift card sigue vigente hasta que alguien la anule.</p>}
      {!comprobantes.length && <p>{datos.configurada ? "Sin facturas." : "Sin facturas. La sede no tiene configurada la facturación electrónica (Configuración de la sede › Cobros y facturación)."}</p>}
    </div>

    {puede.facturar && <details className="desplegable">
      <summary>Facturar {pesos(datos.faltaFacturar)}</summary>
      <Formulario accion={accionFacturarVenta} boton="Emitir factura">
        <input type="hidden" name="ventaId" value={ventaId} />
        <p className="ayuda">Factura C por lo que falta facturar de la venta. Sin documento sale a nombre de la ficha de la clienta (si tiene DNI o CUIT cargado) o a consumidor final.</p>
        <div className="grilla">
          <label>Documento<select name="tipoDocumento" defaultValue="DNI"><option value="DNI">DNI</option><option value="CUIT">CUIT</option><option value="CUIL">CUIL</option><option value="PASAPORTE">Pasaporte</option></select></label>
          <label>Número (opcional)<input name="documento" inputMode="numeric" maxLength={20} /></label>
          <label>Nombre o razón social<input name="nombre" maxLength={120} /></label>
        </div>
      </Formulario>
    </details>}

    <div className="en-linea">
      {datos.recibo
        ? <Link className="boton secundario" href={`/ventas/${ventaId}/recibo`}>Ver recibo N.º {String(datos.recibo.numero).padStart(8, "0")}</Link>
        : puede.recibo && <Formulario accion={accionEmitirRecibo} boton="Emitir recibo" className="en-linea sin-margen" secundario>
          <input type="hidden" name="ventaId" value={ventaId} />
        </Formulario>}
    </div>
    {datos.recibo && puede.enviar && <EnviarEmail accion={accionEnviarRecibo} email={datos.emailCliente} campo={{ ventaId }} que="el recibo" />}
  </>;
}

/** «Enviar por email» desplegable, con el email de la clienta prellenado (se puede cambiar). */
function EnviarEmail({ accion, email, campo, que = "el comprobante" }: { accion: typeof accionEnviarRecibo; email: string | null; campo: Record<string, string>; que?: string }) {
  return <details className="desplegable">
    <summary>Enviar {que} por email</summary>
    <Formulario accion={accion} boton="Enviar" className="en-linea">
      {Object.entries(campo).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <label>Email<input name="email" type="email" required maxLength={254} defaultValue={email ?? ""} /></label>
    </Formulario>
  </details>;
}

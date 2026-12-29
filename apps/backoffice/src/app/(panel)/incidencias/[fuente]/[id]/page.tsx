import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { notaObligatoria, type TipoAccion } from "@nailnet/domain/incidencias";
import { etiquetaEstadoFuente, etiquetaEstadoTurno, etiquetaTrabajo, explicarIncidencia } from "@nailnet/domain/incidencias-textos";
import { detalleIncidencia } from "@nailnet/database/incidencias";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionIncidencia } from "../../acciones";
import { ACCIONES, ESTADOS, FUENTES_ETIQUETA, FUENTE_DE_RUTA, RUTA_FUENTE, accionPrincipal, avisoDe, cuando, emailYaCorregido, fechaHora, pesos, titulo } from "../../formato";

export const metadata: Metadata = { title: "Incidencia · Sicurella" };

type Ficha = NonNullable<Awaited<ReturnType<typeof detalleIncidencia>>>;
type Inc = Ficha["incidencia"];
type Dato = [string, React.ReactNode];

/**
 * Ficha de una incidencia (doc 28): una tarjeta con qué pasó y qué hacer, en castellano y sin códigos,
 * un botón principal según el tipo (p. ej. «Corregir email») y las demás acciones como secundarias. Lo
 * técnico (estado crudo, intentos, ids, el error tal como lo mandó el proveedor) queda en «Detalle técnico».
 */
export default async function Incidencia({ params }: { params: Promise<{ fuente: string; id: string }> }) {
  const { fuente: ruta, id } = await params;
  const fuente = FUENTE_DE_RUTA[ruta];
  if (!fuente) notFound();
  const { sesion, organizacion } = await requerirOrganizacion();
  const ficha = await detalleIncidencia(db(), sesion.usuario.id, organizacion.id, fuente, id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!ficha) notFound();
  const { incidencia: i, historial, envio, trabajo } = ficha;
  const explicacion = i.tipo ? explicarIncidencia({ tipo: i.tipo, detalle: i.detalle, tipoTrabajo: i.trabajo?.tipo }) : null;
  const principal = accionPrincipal(i, explicacion);
  const secundarias = i.acciones.filter(a => !(principal && "accion" in principal && principal.accion === a));
  const corregido = emailYaCorregido(i);

  return <section className="panel">
    <p className="eyebrow"><Link href="/incidencias">INCIDENCIAS</Link> · {FUENTES_ETIQUETA[i.fuente].toUpperCase()}</p>
    <div className="fila-cabecera">
      <h1>{titulo(i)}</h1>
      {i.tipo && <span className={ESTADOS[i.estado].clase}>{ESTADOS[i.estado].etiqueta}</span>}
    </div>

    <div className="incidencia-tarjeta">
      {explicacion ? <>
        {i.nota
          ? <div><h2>La nota</h2><p>{i.nota.texto}</p></div>
          : <div><h2>Qué pasó</h2><p>{explicacion.quePaso}</p></div>}
        <div><h2>Qué hacer</h2><p>{explicacion.queHacer}</p></div>
      </> : <div><h2>Ya está normalizada</h2><p>El problema se arregló solo (por ejemplo, la tarea se completó o el pago se devolvió). Queda el historial.</p></div>}
      <dl className="incidencia-datos">{datosClaros(i).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {corregido && i.estado !== "RESUELTA" && <p className="alerta ok">El email de la ficha ya cambió (ahora es {i.cliente!.email}). Si la clienta lo confirmó, marcá la incidencia como resuelta.</p>}
      {(principal || secundarias.length > 0) && <div className="incidencia-acciones">
        {principal && ("enlace" in principal
          ? <Link className="boton" href={principal.enlace}>{principal.etiqueta}</Link>
          : <AccionFormulario i={i} accion={principal.accion} principal />)}
        {secundarias.map(a => <AccionFormulario key={a} i={i} accion={a} />)}
      </div>}
    </div>

    {!i.nota && <details className="desplegable">
      <summary>Detalle técnico</summary>
      <p className="ayuda">Para quien administra el sistema: los datos tal como los guardó el sistema y el error que mandó el proveedor.</p>
      <div className="tabla">
        {datosTecnicos(i).map(([k, v]) => <div key={k} className="fila fila-cabecera"><span>{k}</span><span className="dato-tecnico">{v}</span></div>)}
      </div>
      {envio && <p className="ayuda pie-tabla">Email relacionado: <Link href={`/incidencias/email/${envio.id}`}>{etiquetaEstadoFuente("EMAIL", envio.estado)}</Link>{envio.destinatario ? ` · ${envio.destinatario}` : ""}{envio.motivo ? ` · ${envio.motivo}` : ""}.</p>}
      {trabajo && <p className="ayuda pie-tabla">Tarea automática relacionada: <Link href={`/incidencias/${RUTA_FUENTE.TRABAJO}/${trabajo.id}`}>{etiquetaEstadoFuente("TRABAJO", trabajo.estado)}</Link>.</p>}
    </details>}

    <h2 className="subtitulo">Historial</h2>
    <div className="tabla">
      {historial.map(h => <article key={h.id} className={h.anterior ? "fila inactiva" : "fila"}>
        <div className="fila-cabecera"><h2>{ACCIONES[h.accion].etiqueta}</h2><span className="tag">{fechaHora(h.fecha)}</span></div>
        <p>{h.actor} · {h.nota}</p>
        {h.anterior && <p className="ayuda">De una vez anterior (después volvió a pasar).</p>}
      </article>)}
      {!historial.length && <p>Nadie actuó todavía sobre esta incidencia.</p>}
    </div>
  </section>;
}

/** Lo que la sede necesita para actuar: quién, qué aviso, cuánto, dónde y cuándo. Sin códigos. */
function datosClaros(i: Inc): Dato[] {
  const turno = i.pago?.estadoReserva ? etiquetaEstadoTurno(i.pago.estadoReserva) + (i.pago.reprogramadaA ? " (reprogramado)" : "") : null;
  return ([
    ["De", i.nota ? <Link key="p" href={`/profesionales/${i.nota.profesional.id}`}>{i.nota.profesional.nombre}</Link> : null],
    ["Clienta", i.cliente ? <Link key="c" href={`/clientes/${i.cliente.id}`}>{i.cliente.nombre}</Link> : null],
    ["Email", i.email?.destinatario ?? null],
    ["Aviso", avisoDe(i)],
    ["Turno", turno],
    ["Monto", i.pago ? pesos(i.pago.monto) : i.comprobante ? pesos(i.comprobante.monto) : null],
    ["Gift card", i.pago?.giftCard ? <span key="g">{i.pago.giftCard.codigo}{i.pago.giftCard.anulada ? " (anulada)" : ""} · <Link href={`/ventas/${i.pago.giftCard.ventaId}`}>Ver venta</Link></span> : null],
    ["Factura", i.comprobante ? `${i.comprobante.clase === "FACTURA" ? "Factura C" : "Nota de crédito C"}${i.comprobante.numeroCompleto ? ` ${i.comprobante.numeroCompleto}` : ""} · ${i.comprobante.descripcion}` : null],
    ["Venta", i.comprobante?.ventaId ? <Link key="v" href={`/ventas/${i.comprobante.ventaId}`}>Ver venta</Link> : null],
    ["Código para buscarla en Facturante", i.tipo === "COMPROBANTE_INCIERTO" ? i.comprobante?.codigoExterno ?? null : null],
    ["Tarea", i.trabajo && !i.trabajo.tipo.startsWith("email.") ? etiquetaTrabajo(i.trabajo.tipo) : null],
    ["Sede", i.sede ?? (i.organizacionId ? "Organización (sin sede)" : "Sistema")],
    ["Cuándo", i.nota ? fechaHora(i.desde) : cuando(i.desde)],
  ] as [string, React.ReactNode][]).filter((d): d is Dato => d[1] !== null && d[1] !== undefined && d[1] !== "");
}

/** Todo lo de antes de la versión simple: estados crudos, intentos, ids y el error original. */
function datosTecnicos(i: Inc): Dato[] {
  return [
    ["Estado", `${etiquetaEstadoFuente(i.fuente, i.estadoFuente)} (${i.estadoFuente})`],
    ["Último cambio", fechaHora(i.desde)],
    ["Creado", fechaHora(i.creado)],
    ...i.trabajo ? [
      ["Tarea", `${etiquetaTrabajo(i.trabajo.tipo)} (${i.trabajo.tipo})`],
      ["Intentos", `${i.trabajo.intentos} de ${i.trabajo.maxIntentos}`],
      ["Próximo intento", fechaHora(i.trabajo.proximoIntento)],
    ] as Dato[] : [],
    ...i.pago ? [
      ["Pago de Mercado Pago", i.pago.externoId],
      ["Moneda", i.pago.moneda],
      ["Estado en Mercado Pago", [i.pago.estadoExterno, i.pago.detalleExterno].filter(Boolean).join(" · ")],
      ...i.pago.estadoReserva ? [["Estado del turno", i.pago.estadoReserva]] : [],
    ] as Dato[] : [],
    ...i.email ? [
      ["Tipo de email", i.email.tipo],
      ["Asunto", i.email.asunto ?? "—"],
      ["Intentos", String(i.email.intentos)],
    ] as Dato[] : [],
    ...i.comprobante ? [
      ["Código externo", i.comprobante.codigoExterno],
      ["Intentos de emisión", String(i.comprobante.intentos)],
      ["Ambiente", i.comprobante.ambiente],
    ] as Dato[] : [],
    ["Id", `${i.fuente.toLowerCase()} ${i.id}`],
    ...i.detalle ? [[i.fuente === "PAGO" ? "Motivo" : "Error original", i.detalle]] as Dato[] : [],
  ];
}

/**
 * Una acción. Si la nota es opcional (todo lo que no mueve plata) es un botón directo, con un «agregar
 * nota» plegado; en pagos y devoluciones la nota sigue siendo obligatoria y el formulario se despliega.
 */
function AccionFormulario({ i, accion, principal = false }: { i: Inc; accion: TipoAccion; principal?: boolean }) {
  const etiqueta = accion === "REINTENTADA" && i.fuente === "COMPROBANTE" ? "Reintentar la emisión"
    : accion === "REINTENTADA" && i.trabajo?.tipo.startsWith("email.") ? "Reintentar el envío" : ACCIONES[accion].boton;
  const confirmar = accion !== "REINTENTADA" ? undefined
    : i.tipo === "COMPROBANTE_INCIERTO" ? `¿Confirmás que la factura ${i.comprobante?.codigoExterno ?? ""} NO está en el panel de Facturante? Si existe y la reintentás, puede quedar emitida dos veces.`
    : i.fuente === "COMPROBANTE" ? "¿Volver a emitir la factura? Sale con el mismo código, sin duplicarse."
    : "¿Volver a intentarlo? Se hace otra vez desde cero, sin duplicar nada.";
  const ocultos = <><input type="hidden" name="fuente" value={i.fuente} /><input type="hidden" name="id" value={i.id} /><input type="hidden" name="accion" value={accion} /></>;

  if (notaObligatoria(i.fuente, accion)) {
    const conNota = (boton: string) => <Formulario accion={accionIncidencia} boton={boton} confirmar={confirmar}>
      {ocultos}
      <label>Nota (obligatoria)<textarea name="nota" required minLength={5} maxLength={1000} rows={3}
        placeholder={accion === "DEVOLUCION_GESTIONADA" ? "Devuelto desde el panel de Mercado Pago, operación…" : "Qué se revisó o qué se hizo"} /></label>
      <p className="ayuda">{ACCIONES[accion].ayuda}</p>
    </Formulario>;
    // Principal: el formulario a la vista. Secundaria: se despliega y se confirma.
    if (principal) return <div className="incidencia-accion-nota">{conNota(ACCIONES[accion].boton)}</div>;
    return <details className="incidencia-accion-nota-plegada">
      <summary className="boton secundario">{ACCIONES[accion].boton}</summary>
      {conNota("Confirmar")}
    </details>;
  }

  // «Agregar una nota» solo donde suele hacer falta contar algo: el botón principal y «Marcar resuelta».
  return <Formulario accion={accionIncidencia} boton={etiqueta} secundario={!principal} confirmar={confirmar} className="incidencia-accion">
    {ocultos}
    {(principal || accion === "RESUELTA") && <details className="nota-opcional"><summary>Agregar una nota</summary>
      <textarea name="nota" maxLength={1000} rows={2} aria-label="Nota (opcional)" placeholder="Opcional: qué se hizo" />
    </details>}
  </Formulario>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatoPesos } from "@nailnet/domain/ventas";
import { bandejaAdelantos, personasParaAdelanto } from "@nailnet/database/solicitudes-adelanto";
import { hayCajaAbierta } from "@nailnet/database/caja";
import { cajasParaElegir } from "@nailnet/database/cuentas";
import { CajaSalida } from "@/components/caja-salida";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionAprobarAdelanto, accionCancelarAdelanto, accionPagarAdelanto, accionPedirAdelanto, accionRechazarAdelanto } from "../acciones";
import { CamposPedido, FilaPedido } from "../adelantos-vista";

export const metadata: Metadata = { title: "Adelantos · Sicurella" };

type Bandeja = NonNullable<Awaited<ReturnType<typeof bandejaAdelantos>>>;
type Pedido = Bandeja["porPagar"][number];

const Ids = ({ s }: { s: Pedido }) => <><input type="hidden" name="solicitudId" value={s.id} /><input type="hidden" name="profesionalId" value={s.profesional.id} /></>;

function Rechazar({ s }: { s: Pedido }) {
  return <details className="desplegable">
    <summary>Rechazar</summary>
    <Formulario accion={accionRechazarAdelanto} boton="Rechazar pedido" secundario>
      <Ids s={s} />
      <label>Motivo (lo ve quien lo pidió)<input name="motivo" required minLength={5} maxLength={500} placeholder="Ej.: lo vemos la semana que viene" /></label>
    </Formulario>
  </details>;
}

const Cancelar = ({ s }: { s: Pedido }) => <Formulario accion={accionCancelarAdelanto} boton="Cancelar el pedido" secundario className="en-linea" confirmar="¿Cancelar este pedido de adelanto?"><Ids s={s} /></Formulario>;

/** Doc 55. Los pedidos de adelanto de las sedes que administra el actor: el dueño aprueba, la administración paga. */
export default async function Adelantos() {
  const { sesion, organizacion, sede } = await requerirOrganizacion();
  const b = await bandejaAdelantos(db(), sesion.usuario.id, organizacion.id);
  if (!b) notFound();
  const personas = sede ? await personasParaAdelanto(db(), sesion.usuario.id, organizacion.id, sede.id) : [];
  const cajasDe = new Map(await Promise.all([...new Set(b.porPagar.map(s => s.sedeId))].map(async id => [id, {
    cajas: (await cajasParaElegir(db(), sesion.usuario.id, organizacion.id, id)).cuentas, cajaAbierta: await hayCajaAbierta(db(), sesion.usuario.id, organizacion.id, id),
  }] as const)));
  const varias = new Set([...b.porAprobar, ...b.porPagar, ...b.cerradas].map(s => s.sede)).size > 1;

  return <section className="panel comisiones">
    <p className="eyebrow"><Link href="/comisiones">COMISIONES</Link></p>
    <h1>Adelantos</h1>
    <p className="intro">El staff los pide desde su usuario, el dueño de la sede los aprueba y la administración los paga.</p>
    {sede && personas.length > 0 && <details className="desplegable">
      <summary>Pedir un adelanto por alguien del staff</summary>
      <Formulario accion={accionPedirAdelanto} boton="Pedir adelanto">
        <input type="hidden" name="sedeId" value={sede.id} />
        <label>Persona<select name="profesionalId" required defaultValue=""><option value="" disabled>Elegí a quién</option>{personas.map(p => <option key={p.id} value={p.id}>{p.nombre}{p.conUsuario ? "" : " (sin acceso al sistema)"}</option>)}</select></label>
        <CamposPedido />
        <p className="ayuda">Para la sede {sede.nombre}. Espera la aprobación del dueño, igual que los que pide el staff.</p>
      </Formulario>
    </details>}

    <h2 className="subtitulo" id="por-aprobar">Esperan aprobación</h2>
    {!b.porAprobar.length && <p className="intro">No hay pedidos esperando aprobación.</p>}
    {b.porAprobar.length > 0 && <div className="tabla">{b.porAprobar.map(s => <FilaPedido key={s.id} s={s} mostrarSede={varias}
      detalle={<p>Saldo a cobrar hoy: <strong>{formatoPesos(s.saldo.aCobrar)}</strong>{s.saldo.adelantos > 0n ? ` · ya tiene ${formatoPesos(s.saldo.adelantos)} en adelantos sin descontar` : ""}{s.monto > s.saldo.aCobrar ? <> · <span className="tag estado-anulada">Pide más que su saldo</span></> : null}</p>}>
      {s.puedeResolver ? <div className="acciones">
        <Formulario accion={accionAprobarAdelanto} boton="Aprobar" className="en-linea"><Ids s={s} /></Formulario>
        <Rechazar s={s} />
      </div> : <p className="ayuda">Lo tiene que aprobar el dueño de la sede.</p>}
      {s.puedeCancelar && <Cancelar s={s} />}
    </FilaPedido>)}</div>}

    <h2 className="subtitulo" id="por-pagar">Aprobados, para pagar</h2>
    {!b.porPagar.length && <p className="intro">No hay adelantos para pagar.</p>}
    {b.porPagar.length > 0 && <div className="tabla">{b.porPagar.map(s => <FilaPedido key={s.id} s={s} mostrarSede={varias}>
      <details className="desplegable">
        <summary>Pagar</summary>
        <Formulario accion={accionPagarAdelanto} boton={`Pagar ${formatoPesos(s.monto)}`}>
          <Ids s={s} />
          <div className="grilla"><CajaSalida {...cajasDe.get(s.sedeId)!} /></div>
          <p className="ayuda">Se entrega hoy y queda como gasto «Comisiones» de la sede. {s.profesional.conUsuario ? "Se descuenta de su próxima liquidación cuando confirme desde su usuario que lo recibió." : "No tiene acceso al sistema: queda confirmado al pagarlo y se descuenta de su próxima liquidación."}</p>
        </Formulario>
      </details>
      {s.puedeResolver && <Rechazar s={s} />}
      {s.puedeCancelar && <Cancelar s={s} />}
    </FilaPedido>)}</div>}

    {b.cerradas.length > 0 && <>
      <h2 className="subtitulo">Últimos resueltos</h2>
      <div className="tabla">{b.cerradas.map(s => <FilaPedido key={s.id} s={s} mostrarSede={varias} />)}</div>
    </>}
  </section>;
}

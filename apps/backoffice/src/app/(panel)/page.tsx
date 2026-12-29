import Link from "next/link";
import { Svg, type Icono } from "@/components/iconos";
import { contextoPanel } from "@/lib/contexto";
import { ROLES } from "@/lib/etiquetas";
import { incidenciasAbiertas } from "@/lib/incidencias";
import { bandejaLiquidaciones, miSaldo } from "@nailnet/database/liquidaciones";
import { avisosAdelantos } from "@nailnet/database/solicitudes-adelanto";
import { db } from "@/lib/db";
import { ListaLiquidaciones, fechaCorta } from "./comisiones/vista";
import { adelantosNoRecibidos, misAdelantos } from "@nailnet/database/adelantos";
import { misRecibosSinFirmar, recibosObservados } from "@nailnet/database/recibos-staff";
import { ListaRecibos } from "./recibos/vista";
import { formatoPesos } from "@nailnet/domain/ventas";
import { AccesoDenegado } from "@nailnet/domain";
import { dashboardSede } from "@nailnet/database/dashboard";
import { UNIVERSO_SLUG } from "@/lib/etiquetas";
import { universoDeSlug } from "./reportes/tablas";
import { Dashboard } from "./dashboard";

export default async function Home({ searchParams }: { searchParams: Promise<{ universo?: string }> }) {
  const { sesion, asignaciones, organizacion, sede, puede } = await contextoPanel();
  const incidencias = await incidenciasAbiertas();
  // Dashboard de la sede (doc 48): para quien ve los reportes de la sede elegida (administración de sede).
  const universo = universoDeSlug((await searchParams).universo);
  const dashboard = organizacion && sede && puede.verReportes
    ? await dashboardSede(db(), sesion.usuario.id, organizacion.id, { sedeId: sede.id, universo }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; })
    : null;
  // Liquidaciones para aprobar (el dueño, doc 42) y aprobadas sin pagar (el dueño y la administración, doc 62).
  const liquidaciones = organizacion ? await bandejaLiquidaciones(db(), sesion.usuario.id, organizacion.id) : null;
  // Adelantos (doc 42): los «no lo recibí» para la administración y el dueño; los que faltan confirmar, para el staff.
  const noRecibidos = organizacion ? await adelantosNoRecibidos(db(), sesion.usuario.id, organizacion.id) : null;
  const porConfirmar = organizacion && puede.misComisiones ? (await misAdelantos(db(), sesion.usuario.id, organizacion.id))?.porConfirmar ?? 0 : 0;
  // Recibos de pago (doc 60) y de uniforme (doc 61): los que tiene que firmar quien entra; los avisados, a la administración y el dueño.
  const [porFirmar, observados] = organizacion ? await Promise.all([misRecibosSinFirmar(db(), sesion.usuario.id, organizacion.id), recibosObservados(db(), sesion.usuario.id, organizacion.id)]) : [[], null];
  // Pedidos de adelanto (doc 55): al dueño, los que tiene que aprobar; a la administración, los que faltan aprobar y pagar.
  const pedidos = organizacion ? await avisosAdelantos(db(), sesion.usuario.id, organizacion.id) : null;
  const saldo = organizacion && puede.misComisiones && !puede.verComisiones ? await miSaldo(db(), sesion.usuario.id, organizacion.id) : null;
  const atajos: [href: string, icono: Icono, titulo: string, detalle: string, visible: boolean][] = [
    ["/recepcion", "recepcion", "Recepción", "Quién está libre, quién atiende y qué falta cobrar.", puede.verSedes],
    ["/agenda", "agenda", "Agenda", "Turnos del día y de la semana por sede.", puede.verSedes],
    ["/clientes", "clientes", "Clientes", "Fichas, contacto y vínculo con sedes.", puede.verClientes],
    ["/agenda/ahora", "agenda", "Atender ahora", "Cliente sin turno: entra a la agenda en este momento.", puede.verSedes],
    ["/ventas", "ventas", "Ventas", "Cobros del día, turnos atendidos y productos.", puede.verVentas],
    ["/caja", "caja", "Caja", "Apertura, movimientos de efectivo y cierres.", puede.verCaja],
    ["/stock", "stock", "Stock", "Productos, compras y consumo interno por sede.", puede.verStock],
    ["/uniformes", "uniformes", "Uniformes", "Stock por talle y qué tiene cada persona.", puede.verUniformes],
    ["/comisiones", "comisiones", "Liquidación de sueldos", "Lo que cobra cada persona del staff: comisiones, horas y sueldos.", puede.verComisiones],
    ["/mis-turnos", "agenda", "Mis turnos", "Tus turnos de la próxima semana.", puede.misTurnos],
    ["/comisiones", "comisiones", "Mis comisiones", "Tus servicios del período y lo que vas a cobrar.", puede.misComisiones && !puede.verComisiones],
    ["/notas", "notas", "Notas a administración", "Pedí insumos o avisá algo a la administración.", puede.misNotas],
    ["/mi-uniforme", "uniformes", "Mi uniforme", "Lo que tenés y tus recibos.", puede.miUniforme],
    ["/sedes", "sedes", "Sedes", "Datos, horarios e integraciones.", puede.verSedes],
    ["/catalogo", "catalogo", "Catálogo", "Servicios, precios y señas.", puede.verSedes],
    ["/profesionales", "profesionales", "Staff", "Equipo, habilidades y disponibilidad.", puede.verSedes],
    ["/usuarios", "usuarios", "Usuarios", "Accesos y roles del backoffice.", puede.verUsuarios],
    ["/consentimientos", "consentimientos", "Consentimientos", "Textos legales que firman los clientes.", puede.administrarConsentimientos],
    ["/incidencias", "incidencias", "Incidencias", puede.editarSedes ? "Emails que no llegaron, pagos a devolver, facturas y notas del staff." : "Emails que no llegaron, pagos a devolver y facturas.", incidencias !== null],
  ];
  return <section className="panel">
    <p className="eyebrow">{organizacion?.nombre ?? "Sin organización"}{sede ? ` · ${sede.nombre}` : ""}</p>
    <h1>Inicio</h1>
    {!!incidencias && <p className="alerta error" role="status">
      {incidencias === 1 ? "Hay 1 incidencia sin revisar" : `Hay ${incidencias} incidencias sin revisar`} ({puede.editarSedes ? "emails, pagos, facturas o notas del staff" : "emails, pagos o facturas"}). <Link href="/incidencias">Ver incidencias</Link>
    </p>}

    {porFirmar.length > 0 && <>
      <h2 className="subtitulo">{porFirmar.length === 1 ? "Tenés un recibo para firmar" : `Tenés ${porFirmar.length} recibos para firmar`}</h2>
      <ListaRecibos recibos={porFirmar} propios mostrarSede />
    </>}
    {porConfirmar > 0 && <p className="alerta aviso" role="status">
      {porConfirmar === 1 ? "Tenés un adelanto para confirmar" : `Tenés ${porConfirmar} adelantos para confirmar`}. <Link href="/comisiones#adelantos">Confirmar</Link>
    </p>}
    {!!saldo?.porSede.length && <div className="resumen indicadores">
      <article className="fila"><p>Tu saldo a cobrar</p><strong>{formatoPesos(saldo.aCobrar)}</strong><small>{saldo.enLiquidacion > 0n ? `Más ${formatoPesos(saldo.enLiquidacion)} en liquidaciones sin pagar · ` : ""}<Link href="/comisiones">Ver el detalle</Link></small></article>
    </div>}
    {!!pedidos?.porAprobar && <p className="alerta aviso" role="status">
      {pedidos.porAprobar === 1 ? "Hay 1 adelanto" : `Hay ${pedidos.porAprobar} adelantos`} {pedidos.aprueba ? "para aprobar" : pedidos.porAprobar === 1 ? "que espera la aprobación del dueño" : "que esperan la aprobación del dueño"}. <Link href="/comisiones/adelantos#por-aprobar">Ver adelantos</Link>
    </p>}
    {!!pedidos?.porPagar && <p className="alerta aviso" role="status">
      {pedidos.porPagar === 1 ? "Hay 1 adelanto aprobado" : `Hay ${pedidos.porPagar} adelantos aprobados`} para pagar. <Link href="/comisiones/adelantos#por-pagar">Pagar</Link>
    </p>}
    {dashboard && sede && <Dashboard d={dashboard} timezone={sede.timezone} enlaceUniverso={u => (u ? `/?universo=${UNIVERSO_SLUG[u]}` : "/")} />}

    {!!observados?.length && <>
      <h2 className="subtitulo">Recibos con un aviso del staff</h2>
      <ListaRecibos recibos={observados} mostrarSede />
      <p className="ayuda pie-tabla">Revisalo con esa persona. El aviso sale de acá cuando firma el recibo.</p>
    </>}
    {!!noRecibidos?.length && <>
      <h2 className="subtitulo">Adelantos que dicen no haber recibido</h2>
      <div className="tabla">{noRecibidos.map(a => <article key={a.id} className="fila comision-servicio">
        <div><h2><Link href={`/comisiones/${a.profesional.id}#adelantos`}>{a.profesional.nombre}</Link></h2><p>Adelanto del {fechaCorta(a.fecha)} · {a.sede}</p></div>
        <div className="comision-importe"><strong>{formatoPesos(a.monto)}</strong><span className="tag estado-anulada">No lo recibió</span></div>
      </article>)}</div>
      <p className="ayuda pie-tabla">Revisalo con esa persona: si no se entregó, anulalo desde sus comisiones (se anula también su gasto).</p>
    </>}
    {!!liquidaciones?.paraAprobar.length && <>
      <h2 className="subtitulo">Liquidaciones para aprobar</h2>
      <ListaLiquidaciones liquidaciones={liquidaciones.paraAprobar} mostrar="ambos" />
    </>}
    {!!liquidaciones?.sinPagar.length && <>
      <h2 className="subtitulo">Liquidaciones aprobadas sin pagar</h2>
      <ListaLiquidaciones liquidaciones={liquidaciones.sinPagar} mostrar="ambos" />
    </>}

    <h2 className="subtitulo">Tu acceso</h2>
    <div className="tabla">
      {asignaciones?.map((a, i) => <div key={i} className="fila fila-cabecera">
        <span>{ROLES[a.rol] ?? a.rol}</span>
        <span className="tag">{a.sede ? a.sede.nombre : a.franquiciado ? a.franquiciado.nombre : "Toda la organización"}</span>
      </div>)}
      {!asignaciones?.length && <p>Sin roles asignados: pedí acceso a un administrador.</p>}
    </div>
    <p className="ayuda pie-tabla">Sesión de {sesion.usuario.email}.</p>

    <h2 className="subtitulo">Accesos directos</h2>
    <div className="resumen">
      {atajos.filter(a => a[4]).map(([href, icono, titulo, detalle]) => <Link key={href} href={href} className="atajo">
        <Svg icono={icono} /><span><strong>{titulo}</strong><span>{detalle}</span></span>
      </Link>)}
    </div>
  </section>;
}

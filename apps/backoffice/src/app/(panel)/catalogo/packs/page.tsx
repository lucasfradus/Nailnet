import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MAX_SESIONES_PACK, MAX_VIGENCIA_PACK_DIAS } from "@nailnet/domain/packs";
import { porcentajeEditable } from "@nailnet/domain/comisiones";
import { listarPacks } from "@nailnet/database/packs";
import { CabeceraCatalogo } from "@/components/catalogo";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionGuardarPack } from "../../ventas/acciones";
import { pesos } from "../../ventas/comun";

export const metadata: Metadata = { title: "Packs · Sicurella" };
type Datos = Awaited<ReturnType<typeof listarPacks>>;
type Pack = Datos["packs"][number];
/** «5», «12,5». */
const pct = (v: bigint | null) => v === null ? "" : porcentajeEditable(v);

/** Packs de sesiones que vende la sede (doc 69): todo lo que define el pack se carga acá. */
export default async function Packs() {
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verSedes) notFound();
  const d = sede ? await listarPacks(db(), sesion.usuario.id, organizacion.id, sede.id) : null;
  return <section className="panel">
    {puede.administrarCatalogo ? <CabeceraCatalogo /> : <><p className="eyebrow">CATÁLOGO · {sede?.nombre.toUpperCase()}</p><h1>Packs</h1></>}
    {!sede || !d ? <p className="intro">Elegí una sede en la barra: los packs son de cada sede.</p> : <>
      <p className="ayuda pie-tabla">Packs de {sede.nombre}. Con cada medio de pago se cobran con el mismo ajuste que los servicios. Cambiar un pack no cambia los que ya se vendieron.</p>
      <div className="tabla">{d.packs.map(p => <article key={p.id} className={p.activo ? "fila" : "fila inactiva"}>
        <div className="fila-cabecera"><h2>{p.nombre}</h2><span className="tag">{p.activo ? pesos(p.precio) : "No se vende"}</span></div>
        <p>{p.sesiones} de {p.servicio} · {pesos(p.precioEfectivo)} en efectivo · se usa en {p.vigenciaDias} días{p.reservableOnline ? " · se empieza desde el portal" : ""}</p>
        <p className="ayuda">Comisión por sesión: {p.comisionSesionPct === null ? "no paga" : `${pct(p.comisionSesionPct)} %`} · por la venta: {p.comisionVentaPct === null ? "no paga" : `${pct(p.comisionVentaPct)} %`} · {p.vendidos} vendidos</p>
        {d.puedeEditar && <details className="desplegable"><summary>Editar</summary><Campos sedeId={sede.id} servicios={d.servicios} pack={p} /></details>}
      </article>)}</div>
      {!d.packs.length && <p className="intro">Todavía no hay packs en esta sede.</p>}
      {d.puedeEditar && <details className="desplegable" open={!d.packs.length}><summary>+ Nuevo pack</summary><Campos sedeId={sede.id} servicios={d.servicios} /></details>}
    </>}
  </section>;
}

function Campos({ sedeId, servicios, pack }: { sedeId: string; servicios: Datos["servicios"]; pack?: Pack }) {
  const categorias = [...new Set(servicios.map(s => s.categoria))];
  return <Formulario accion={accionGuardarPack} boton={pack ? "Guardar cambios" : "Crear pack"}>
    <input type="hidden" name="sedeId" value={sedeId} />{pack && <input type="hidden" name="packId" value={pack.id} />}
    <div className="grilla">
      <label>Nombre<input name="nombre" required maxLength={80} defaultValue={pack?.nombre} placeholder="Masajes 4 + 1" autoComplete="off" /></label>
      <label>Servicio<select name="servicioId" required defaultValue={pack?.servicioId ?? ""}>
        <option value="" disabled>Elegí el servicio</option>
        {pack && !servicios.some(s => s.id === pack.servicioId) && <option value={pack.servicioId}>{pack.servicio} (no habilitado)</option>}
        {categorias.map(c => <optgroup key={c} label={c}>{servicios.filter(s => s.categoria === c).map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</optgroup>)}
      </select></label>
      <label>Sesiones que paga<input name="sesionesPagas" type="number" required min={1} max={MAX_SESIONES_PACK} defaultValue={pack?.sesionesPagas} /></label>
      <label>Sesiones de regalo<input name="sesionesBonificadas" type="number" required min={0} max={MAX_SESIONES_PACK} defaultValue={pack?.sesionesBonificadas ?? 0} /></label>
      <label>Precio de lista ($)<input name="precio" required inputMode="decimal" pattern="\d{1,10}([.,]\d{1,2})?" title="Pesos, con hasta 2 decimales y sin separador de miles" defaultValue={pack?.precio.replace(/\.00$/, "").replace(".", ",")} /></label>
      <label>Días para usarlo<input name="vigenciaDias" type="number" required min={1} max={MAX_VIGENCIA_PACK_DIAS} defaultValue={pack?.vigenciaDias} /></label>
      <label><span>Comisión por sesión (%) <span className="opcional">(vacío: no paga)</span></span><input name="comisionSesion" inputMode="decimal" defaultValue={pct(pack?.comisionSesionPct ?? null)} /></label>
      <label><span>Comisión por la venta (%) <span className="opcional">(vacío: no paga)</span></span><input name="comisionVenta" inputMode="decimal" defaultValue={pct(pack?.comisionVentaPct ?? null)} /></label>
    </div>
    <label className="check"><input type="checkbox" name="reservableOnline" defaultChecked={pack?.reservableOnline} />Se puede empezar desde el portal: la clienta reserva el primer turno sin seña y paga el pack ese día en el local</label>
    {pack && <label className="check"><input type="checkbox" name="activo" defaultChecked={pack.activo} />Se vende</label>}
    <p className="ayuda">Los días se cuentan desde el primer turno. La comisión por sesión la cobra quien la hace, también en las de regalo, sobre el precio en efectivo del servicio. La de la venta es sobre el precio en efectivo del pack y le corresponde a la última persona que la había atendido.</p>
  </Formulario>;
}

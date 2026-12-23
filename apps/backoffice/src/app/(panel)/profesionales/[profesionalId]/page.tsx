import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { listarCatalogo } from "@nailnet/database/catalogo";
import { obtenerProfesional } from "@nailnet/database/profesionales";
import { obtenerReglasComision } from "@nailnet/database/comisiones";
import { obtenerLegajo } from "@nailnet/database/legajo-staff";
import { modalidadesDeSede } from "@nailnet/database/sueldos";
import { NOMBRE_PUESTO } from "@nailnet/domain/personal";
import { NOMBRE_MODALIDAD } from "@nailnet/domain/sueldos";
import { formatoPesos } from "@nailnet/domain/ventas";
import { firmasDeProfesional } from "@nailnet/database/consentimiento-staff";
import { fechaHora } from "@/lib/etiquetas";
import { porcentajeEditable } from "@nailnet/domain/comisiones";
import { CamposPuesto } from "../campos-puesto";
import { SeccionLegajo } from "./seccion-legajo";
import { SeccionComisiones } from "./seccion-comisiones";
import { TablaServicios } from "./tabla-servicios";
import { Formulario } from "@/components/formulario";
import { EditorImagen } from "@/components/imagen";
import { CamposSemana, textoSemana } from "@/components/semana";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionActualizarProfesional, accionAnularFirmaStaff, accionFotoProfesional, accionCrearBloqueo, accionEliminarBloqueo, accionHabilidades, accionHorarioProfesional, accionVincularSedeProfesional } from "../../acciones";

export const metadata: Metadata = { title: "Staff · Sicurella" };

export default async function Profesional({ params }: { params: Promise<{ profesionalId: string }> }) {
  const { profesionalId } = await params;
  const { sesion, organizacion, sedes, puede } = await requerirOrganizacion();
  const actorId = sesion.usuario.id;
  const p = await obtenerProfesional(db(), actorId, organizacion.id, profesionalId).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  if (!p) notFound();
  const catalogo = p.editable ? await listarCatalogo(db(), actorId, organizacion.id) : null;
  // L01 (doc 33): reglas de comisión y acceso de la profesional, para la administración.
  const comisiones = puede.verComisiones ? await obtenerReglasComision(db(), actorId, organizacion.id, p.id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }) : null;
  // Null si no administra a esta persona o si la ficha no tiene usuario (no entra al sistema, no firma).
  const firmas = await firmasDeProfesional(db(), actorId, organizacion.id, p.id).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
  // Doc 56: legajo y fotos del DNI, y cómo cobra en cada sede (la modalidad se cambia desde Comisiones, el dueño).
  const legajo = p.editable ? await obtenerLegajo(db(), actorId, organizacion.id, p.id) : null;
  const pagos = (await Promise.all(p.sedes.filter(s => s.activo).map(async s => {
    const m = await modalidadesDeSede(db(), actorId, organizacion.id, { sedeId: s.sedeId, profesionalId: p.id }).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; });
    return m && { sedeId: s.sedeId, sede: s.nombre, vigente: m.vigente, puedeCambiar: m.puedeCambiar };
  }))).filter(x => x !== null);
  const sinVincular = sedes.filter(s => !p.sedes.some(v => v.sedeId === s.id));
  // Los bloqueos se cargan y muestran en la zona de la primera sede visible.
  const tz = sedes.find(s => s.id === p.sedes[0]?.sedeId)?.timezone ?? "America/Argentina/Buenos_Aires";
  const fmt = (d: Date) => d.toLocaleString("es-AR", { timeZone: tz, dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
  const skillsDe = (ids: string[]) => new Set(ids);
  const tiene = skillsDe(p.skillIds);

  return <section className="panel">
    <p className="eyebrow"><Link href="/profesionales">STAFF</Link></p>
    <h1>{p.nombre} {p.apellido}</h1>
    <p>{p.puesto ? NOMBRE_PUESTO[p.puesto] : "Puesto sin definir"}</p>
    {!p.activo && <p className="alerta error">Inactivo: no aparece en la agenda.</p>}
    {p.activo && !p.atiendeTurnos && <p className="ayuda"><span className="tag">No atiende turnos</span> No aparece en la agenda, la grilla, el tablero ni el portal. Recepción le marca la entrada y la salida, y su jornada sirve para comparar las horas.</p>}
    {p.otrasSedes > 0 && <p className="ayuda">También trabaja en {p.otrasSedes} {p.otrasSedes === 1 ? "sede" : "sedes"} fuera de tu alcance; su jornada allí bloquea esos horarios.</p>}

    {p.editable ? <EditorImagen accion={accionFotoProfesional} ocultos={{ profesionalId: p.id }} imagenId={p.fotoId} titulo={`Foto de ${p.nombre}`} retrato />
      : p.fotoId && <img src={`/api/public/v1/imagenes/${p.fotoId}`} alt={`Foto de ${p.nombre}`} className="miniatura retrato" />}
    <p className="ayuda">La foto y el nombre con la inicial del apellido se muestran en el portal de reservas.</p>

    {p.editable && <details><summary>Editar datos</summary>
      <Formulario accion={accionActualizarProfesional} boton="Guardar">
        <input type="hidden" name="profesionalId" value={p.id} />
        <div className="grilla">
          <label>Nombre<input name="nombre" defaultValue={p.nombre} required maxLength={80} /></label>
          <label>Apellido<input name="apellido" defaultValue={p.apellido ?? ""} maxLength={80} /></label>
          <CamposPuesto key={`${p.puesto}-${p.atiendeTurnos}`} puesto={p.puesto} atiende={p.atiendeTurnos} />
          <label className="check"><input type="checkbox" name="activo" defaultChecked={p.activo} />Activo</label>
        </div>
      </Formulario>
      <p className="ayuda">Sin «Atiende turnos» (limpieza o administración, por ejemplo) no aparece en «libres» y no se le ofrecen ni asignan turnos. Si tiene turnos por delante, pasalos antes a otra persona.</p>
    </details>}

    {legajo && <SeccionLegajo profesionalId={p.id} d={legajo} conUsuario={!!comisiones?.usuario} />}

    {pagos.length > 0 && <>
      <h2 className="subtitulo" id="pago">Cómo cobra</h2>
      <div className="tabla">{pagos.map(x => <article key={x.sedeId} className="fila fila-cabecera">
        <div><h2>{!x.vigente ? "Comisión" : NOMBRE_MODALIDAD[x.vigente.tipo]}{x.vigente?.sueldoMensual ? ` · ${formatoPesos(x.vigente.sueldoMensual)} por mes` : ""}{x.vigente?.tarifaHora ? ` · ${formatoPesos(x.vigente.tarifaHora)} la hora` : ""}</h2>
          <p className="ayuda">{x.sede}{!x.vigente && !p.atiendeTurnos ? " · No atiende clientas: falta cargarle un sueldo o un valor por hora" : ""}</p></div>
        <Link className="boton secundario" href={`/comisiones/${p.id}#modalidad`}>{x.puedeCambiar ? "Cambiar" : "Ver"}</Link>
      </article>)}</div>
      <p className="ayuda">Sueldo, por hora o comisión: lo define el dueño, por sede. No hace falta que tenga acceso al sistema para cobrar.</p>
    </>}

    <h2 className="subtitulo">Jornada por sede</h2>
    <div className="tabla">{p.sedes.map(s => <article key={s.sedeId} className={s.activo ? "fila" : "fila inactiva"}>
      <div className="fila-cabecera"><h2>{s.nombre}</h2><span className="tag">{s.activo ? "Activa" : "Desvinculada"}</span></div>
      <p>{textoSemana(s.semana)}</p>
      {Object.keys(s.fueraDelHorario).length > 0 && <p className="alerta aviso">Fuera del horario de la sede, no se ofrecen turnos: {textoSemana(s.fueraDelHorario)}</p>}
      {s.editable && <details><summary>Editar jornada</summary>
        <Formulario accion={accionHorarioProfesional} boton="Guardar jornada">
          <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="sedeId" value={s.sedeId} />
          <CamposSemana semana={s.semana} />
          <p className="ayuda">Marcá los días que trabaja: al marcar uno se copia el horario del día anterior. Usá «+ Pausa» para el almuerzo o un horario partido.</p>
        </Formulario>
      </details>}
      {s.editable && <Formulario accion={accionVincularSedeProfesional} boton={s.activo ? "Desvincular de la sede" : "Volver a vincular"} className="en-linea" secundario>
        <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="sedeId" value={s.sedeId} /><input type="hidden" name="activo" value={String(!s.activo)} />
      </Formulario>}
    </article>)}</div>
    {p.editable && sinVincular.length > 0 && <Formulario accion={accionVincularSedeProfesional} boton="Vincular a otra sede" className="en-linea" secundario>
      <input type="hidden" name="profesionalId" value={p.id} />
      <select name="sedeId" aria-label="Sede">{sinVincular.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select>
    </Formulario>}

    {catalogo && <>
      <h2 className="subtitulo">Habilidades y servicios</h2>
      <p className="ayuda">Tildá una categoría para habilitarla entera. {comisiones ? "La comisión de la categoría vale para todos sus servicios; un % en un servicio la pisa. Sin %, ese servicio no va a comisión (a sueldo). Rige para las ventas que se registren desde ahora." : ""}</p>
      <Formulario accion={accionHabilidades} boton="Guardar">
        <input type="hidden" name="profesionalId" value={p.id} />
        <fieldset><legend>Habilidades</legend>{catalogo.skills.map(s => <label key={s.id} className="check"><input type="checkbox" name="skillId" value={s.id} defaultChecked={tiene.has(s.id)} />{s.nombre}</label>)}
          {!catalogo.skills.length && <span className="ayuda">El master todavía no cargó habilidades.</span>}</fieldset>
        {/* Reunión con Sicurella (2026-12-02): servicios agrupados por categoría, con la comisión en la misma tabla. */}
        <TablaServicios habilitados={p.servicioIds}
          categorias={catalogo.categorias.map(c => ({ id: c.id, nombre: c.nombre, servicios: c.servicios.filter(s => s.activo).map(s => ({ id: s.id, nombre: s.nombre, faltan: s.skills.filter(x => !tiene.has(x.skillId)).length })) })).filter(c => c.servicios.length)}
          porcentajes={Object.fromEntries((comisiones?.reglas ?? []).map(r => [r.tipo === "categoria" ? `categoria:${r.categoriaId}` : `servicio:${r.servicioId}`, porcentajeEditable(r.porcentaje)]))}
          comisiones={comisiones ? (comisiones.editable ? "editar" : "ver") : null} />
      </Formulario>
    </>}

    {/* Con la tabla de servicios a la vista, las reglas se editan ahí: acá queda el acceso a «Mis comisiones». */}
    {comisiones && <SeccionComisiones r={comisiones} soloAcceso={!!catalogo} />}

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

    <h2 className="subtitulo">Ausencias</h2>
    <p className="ayuda">Valen para todas sus sedes. Horario de {tz.replace(/_/g, " ")}.</p>
    <ul className="lista">{p.bloqueos.map(b => <li key={b.id}>{fmt(b.inicio)} → {fmt(b.fin)}{b.motivo ? ` · ${b.motivo}` : ""}
      {p.editable && <Formulario accion={accionEliminarBloqueo} boton="Quitar" className="en-linea" secundario>
        <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="bloqueoId" value={b.id} />
      </Formulario>}</li>)}
      {!p.bloqueos.length && <li>Sin ausencias próximas.</li>}</ul>
    {p.editable && <Formulario accion={accionCrearBloqueo} boton="Agregar ausencia" className="en-linea">
      <input type="hidden" name="profesionalId" value={p.id} /><input type="hidden" name="tz" value={tz} />
      <label className="campo">Desde<input type="datetime-local" name="inicio" required step={300} /></label>
      <label className="campo">Hasta<input type="datetime-local" name="fin" required step={300} /></label>
      <input name="motivo" placeholder="Motivo (opcional)" maxLength={200} aria-label="Motivo" />
    </Formulario>}
  </section>;
}

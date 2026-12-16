import Link from "next/link";
import { PORCENTAJE_POR_DEFECTO, porcentajeEditable, textoPorcentaje } from "@nailnet/domain/comisiones";
import type { obtenerReglasComision } from "@nailnet/database/comisiones";
import { Formulario } from "@/components/formulario";
import { recuperacionPorEmail } from "@/lib/emails";
import { accionDesvincularUsuario, accionEliminarRegla, accionGuardarRegla, accionInvitarProfesional, accionRestablecerProfesional, accionVincularUsuario } from "../../comisiones/acciones";

type Reglas = Awaited<ReturnType<typeof obtenerReglasComision>>;

/**
 * L01 (doc 33). En qué servicios va a comisión la profesional y con qué porcentaje, y el usuario con el que
 * entra a ver «Mis comisiones». Una regla por categoría cubre todos sus servicios; la de un servicio la pisa.
 */
export function SeccionComisiones({ r, soloAcceso = false }: { r: Reglas; /** Las reglas se editan en la tabla de servicios (doc 34). */ soloAcceso?: boolean }) {
  const p = r.profesional.id;
  const tieneRegla = new Set(r.reglas.map(x => x.servicioId ?? x.categoriaId));
  if (soloAcceso) return <>
    <div className="fila-cabecera"><h2 className="subtitulo" id="comisiones">Comisiones</h2><Link href={`/comisiones/${p}`}>Ver sus comisiones →</Link></div>
    <p className="ayuda">{r.reglas.length ? "Los porcentajes se editan arriba, en la tabla de servicios." : "No va a comisión en ningún servicio: cargá el % en la tabla de servicios."}</p>
    <AccesoComisiones r={r} />
  </>;
  return <>
    <div className="fila-cabecera"><h2 className="subtitulo" id="comisiones">Comisiones</h2><Link href={`/comisiones/${p}`}>Ver sus comisiones →</Link></div>
    <p className="ayuda">Cobra el porcentaje sobre el precio en efectivo de cada servicio que hace. Una regla para una categoría vale para todos sus servicios; la de un servicio pisa a la de su categoría. Sin regla, ese servicio no va a comisión. Un cambio rige para las ventas que se registren desde ahora.</p>

    <div className="tabla comision-reglas">
      {r.reglas.map(x => <article key={x.id} className="fila fila-cabecera">
        <div><h2>{x.tipo === "categoria" ? `Todo ${x.nombre}` : x.nombre}</h2><p className="ayuda">{x.tipo === "categoria" ? "Categoría completa" : "Servicio"}</p></div>
        {r.editable ? <div className="en-linea">
          <Formulario accion={accionGuardarRegla} boton="Guardar" className="en-linea porcentaje" secundario>
            <input type="hidden" name="profesionalId" value={p} />
            <input type="hidden" name="objetivo" value={x.tipo === "categoria" ? `categoria:${x.categoriaId}` : `servicio:${x.servicioId}`} />
            <label className="campo-porcentaje"><input name="porcentaje" inputMode="decimal" defaultValue={porcentajeEditable(x.porcentaje)} required pattern="\d{1,3}([.,]\d{1,2})?" aria-label={`Porcentaje para ${x.nombre}`} />%</label>
          </Formulario>
          <Formulario accion={accionEliminarRegla} boton="Quitar" className="en-linea" secundario confirmar={`¿Quitar la comisión de ${x.nombre}?`}>
            <input type="hidden" name="profesionalId" value={p} /><input type="hidden" name="reglaId" value={x.id} />
          </Formulario>
        </div> : <span className="tag">{textoPorcentaje(x.porcentaje)}</span>}
      </article>)}
      {!r.reglas.length && <p>No va a comisión en ningún servicio.</p>}
    </div>

    {r.editable && <Formulario accion={accionGuardarRegla} boton="Agregar comisión" className="en-linea">
      <input type="hidden" name="profesionalId" value={p} />
      <select name="objetivo" required aria-label="Servicio o categoría" defaultValue="">
        <option value="" disabled>Elegí un servicio o una categoría</option>
        {r.categorias.map(c => <optgroup key={c.id} label={c.nombre}>
          {!tieneRegla.has(c.id) && <option value={`categoria:${c.id}`}>Todos los servicios de {c.nombre}</option>}
          {c.servicios.filter(s => !tieneRegla.has(s.id)).map(s => <option key={s.id} value={`servicio:${s.id}`}>{s.nombre}{r.serviciosHabilitados.includes(s.id) ? "" : " (no habilitada)"}</option>)}
        </optgroup>)}
      </select>
      <label className="campo-porcentaje"><input name="porcentaje" inputMode="decimal" defaultValue={porcentajeEditable(PORCENTAJE_POR_DEFECTO)} required pattern="\d{1,3}([.,]\d{1,2})?" aria-label="Porcentaje" />%</label>
    </Formulario>}

    <AccesoComisiones r={r} />
  </>;
}

/** El usuario con el que la profesional entra a ver «Mis comisiones» (solo la administración). */
function AccesoComisiones({ r }: { r: Reglas }) {
  const p = r.profesional.id;
  return <>
    {r.editable && <>
      <h3 className="reporte-titulo">Acceso a «Mis comisiones»</h3>
      {r.usuario ? <div className="tabla"><article className="fila fila-cabecera">
        <div>
          <h2>{r.usuario.email}</h2>
          <p className="ayuda">{r.usuario.activado ? "Ya entra con su usuario y ve solo sus turnos y sus comisiones." : "Todavía no eligió su contraseña: mandale la invitación."}</p>
        </div>
        {r.acceso && <div className="en-linea">
          {r.usuario.activado
            ? recuperacionPorEmail() && <Formulario accion={accionRestablecerProfesional} boton="Restablecer contraseña" className="en-linea sin-margen" secundario
              confirmar={`¿Mandarle a ${r.usuario.email} un enlace para elegir una nueva contraseña? Su contraseña actual sigue valiendo hasta que la cambie.`}>
              <input type="hidden" name="profesionalId" value={p} />
            </Formulario>
            : <Formulario accion={accionInvitarProfesional} boton="Mandar invitación" className="en-linea sin-margen" secundario>
              <input type="hidden" name="profesionalId" value={p} />
            </Formulario>}
          <Formulario accion={accionDesvincularUsuario} boton="Quitar acceso" className="en-linea" secundario confirmar="¿Quitar el acceso? Deja de ver sus turnos y sus comisiones. El usuario queda (sin el rol Staff).">
            <input type="hidden" name="profesionalId" value={p} />
          </Formulario>
        </div>}
      </article></div> : r.acceso && <Formulario accion={accionVincularUsuario} boton="Dar acceso" className="en-linea">
        <input type="hidden" name="profesionalId" value={p} />
        <input name="email" type="email" required placeholder="Su email" aria-label="Email de la persona del staff" autoComplete="off" />
      </Formulario>}
      {!r.usuario && r.acceso && <p className="ayuda">Con su email se le crea un usuario con el rol Staff, que solo ve sus turnos y sus comisiones. Después le mandás la invitación para que elija la contraseña.</p>}
      {!r.acceso && <p className="ayuda">El acceso lo da el master o quien administra todas las sedes en las que trabaja esta persona.</p>}
    </>}
  </>;
}

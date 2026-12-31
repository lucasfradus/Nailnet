import { MOTIVOS_CAMBIO_PROFESIONAL } from "@nailnet/domain/comisiones";
import type { quienHizoVenta } from "@nailnet/database/correcciones-profesional";
import { Formulario } from "@/components/formulario";
import { accionCorregirProfesional } from "../acciones";
import { instante } from "../comun";

type Datos = Awaited<ReturnType<typeof quienHizoVenta>>;

/** Doc 57, etapa 2: qué se corrigió en la venta y, para la administración, corregir quién hizo cada servicio. */
export function QuienLoHizo({ datos, tz }: { datos: Datos; tz: string }) {
  if (!datos.puedeCorregir && !datos.servicios.some(s => s.correcciones.length)) return null;
  return <>
    <h2 className="subtitulo" id="quien">Quién hizo cada servicio</h2>
    <div className="tabla">{datos.servicios.map(s => {
      const habilitadas = s.opciones.filter(o => o.enSede && o.habilitada), otras = s.opciones.filter(o => o.enSede && !o.habilitada), inactivas = s.opciones.filter(o => !o.enSede);
      return <article key={s.ventaItemId} className="fila">
        <div className="fila-cabecera"><span>{s.servicio}</span><span className="tag">{s.esPack ? s.profesional ? `Comisión por la venta: ${s.profesional}` : "Sin comisión por la venta: nadie la había atendido" : s.profesional}</span></div>
        {s.correcciones.map(c => <p key={c.id} className="ayuda">Corregido de {c.de} a {c.a}: {c.motivo} · {c.por}, {instante(c.en, tz)}</p>)}
        {datos.puedeCorregir && s.opciones.length > 0 && <details className="desplegable">
          <summary>{s.esPack ? "Cambiar a quién le corresponde" : "Corregir quién lo hizo"}</summary>
          <Formulario accion={accionCorregirProfesional} boton={s.esPack ? "Cambiar" : "Corregir"}>
            <input type="hidden" name="ventaItemId" value={s.ventaItemId} />
            <input type="hidden" name="figura" value={s.profesionalId ?? ""} />
            <div className="grilla">
              <label>{s.esPack ? "Le corresponde a" : "Lo hizo"}<select name="profesionalId" required defaultValue="">
                <option value="" disabled>Elegí a la persona</option>
                {habilitadas.length > 0 && <optgroup label="Hacen este servicio">{habilitadas.map(o => <option key={o.id} value={o.id}>{o.nombre}</option>)}</optgroup>}
                {otras.length > 0 && <optgroup label="No lo tienen habilitado">{otras.map(o => <option key={o.id} value={o.id}>{o.nombre}</option>)}</optgroup>}
                {inactivas.length > 0 && <optgroup label="Ya no están en la sede">{inactivas.map(o => <option key={o.id} value={o.id}>{o.nombre}</option>)}</optgroup>}
              </select></label>
              <label>Motivo<input name="motivo" required minLength={3} maxLength={200} list="motivos-correccion" autoComplete="off" placeholder="Por qué se corrige" /></label>
            </div>
            {s.esPack ? <p className="ayuda">La comisión por la venta del pack pasa a esa persona. Se puede cambiar mientras no esté en una liquidación. Queda registrado con el motivo.</p> : <p className="ayuda">La comisión pasa a esa persona, con su porcentaje. La venta, los cobros y la factura no cambian. Si ya se le liquidó a {s.profesional}, se le descuenta en su próxima liquidación. Las dos personas lo ven en sus comisiones, con el motivo.</p>}
          </Formulario>
        </details>}
      </article>;
    })}</div>
    <datalist id="motivos-correccion">{MOTIVOS_CAMBIO_PROFESIONAL.map(m => <option key={m} value={m} />)}</datalist>
  </>;
}

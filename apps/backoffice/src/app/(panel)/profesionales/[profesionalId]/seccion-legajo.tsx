import { NOMBRE_VINCULO, VINCULOS, type CampoLegajo } from "@nailnet/domain/personal";
import type { obtenerLegajo } from "@nailnet/database/legajo-staff";
import { FormularioFotosDni } from "@/components/fotos-dni";
import { Formulario } from "@/components/formulario";
import { fechaHora } from "@/lib/etiquetas";
import { accionGuardarLegajo, accionSubirFotosDni } from "../../acciones";

type Datos = Awaited<ReturnType<typeof obtenerLegajo>>;
const NOMBRE_LADO = { FRENTE: "Frente", DORSO: "Dorso" } as const;

/** Legajo y fotos del DNI (doc 56), para quien administra a esta persona. */
export function SeccionLegajo({ profesionalId, d, conUsuario }: { profesionalId: string; d: Datos; conUsuario: boolean }) {
  const valor = (c: CampoLegajo) => d.legajo[c] ?? d.sugeridos[c] ?? "";
  const cargados = Object.values(d.legajo).filter(Boolean).length;
  const haySugeridos = Object.keys(d.sugeridos).length > 0;
  return <>
    <h2 className="subtitulo" id="legajo">Legajo</h2>
    <p className="ayuda">Datos personales y laborales. Los ve solo quien administra al staff de su sede, no recepción.</p>
    <details className="desplegable">
      <summary>{cargados ? "Ver y editar el legajo" : "Completar el legajo"}{haySugeridos ? " · hay datos para revisar" : ""}</summary>
      <Formulario accion={accionGuardarLegajo} boton="Guardar legajo">
        <input type="hidden" name="profesionalId" value={profesionalId} />
        {haySugeridos && <p className="alerta aviso">Algunos datos vienen de lo que completó al firmar o de su usuario. Revisalos y guardá para que queden en el legajo.</p>}
        <div className="grilla">
          <label>DNI<input name="dni" inputMode="numeric" maxLength={12} defaultValue={valor("dni")} /></label>
          <label>CUIL o CUIT<input name="cuil" inputMode="numeric" maxLength={14} defaultValue={valor("cuil")} /></label>
          <label>Fecha de nacimiento<input type="date" name="fechaNacimiento" defaultValue={valor("fechaNacimiento")} /></label>
          <label>Teléfono<input name="telefono" type="tel" maxLength={25} defaultValue={valor("telefono")} /></label>
          <label>Email<input name="email" type="email" maxLength={254} defaultValue={valor("email")} /></label>
          <label>Domicilio<input name="domicilio" maxLength={200} defaultValue={valor("domicilio")} /></label>
          <label>Contacto de emergencia<input name="emergenciaNombre" maxLength={120} placeholder="Nombre y parentesco" defaultValue={valor("emergenciaNombre")} /></label>
          <label>Teléfono de emergencia<input name="emergenciaTelefono" type="tel" maxLength={25} defaultValue={valor("emergenciaTelefono")} /></label>
          <label>Vínculo laboral<select name="vinculo" defaultValue={valor("vinculo")}><option value="">Sin definir</option>{VINCULOS.map(v => <option key={v} value={v}>{NOMBRE_VINCULO[v]}</option>)}</select></label>
          <label>Banco<input name="banco" maxLength={60} placeholder="Ej.: Banco Provincia, Mercado Pago" defaultValue={valor("banco")} /></label>
          <label>CBU, CVU o alias<input name="cuenta" maxLength={30} autoCapitalize="off" defaultValue={valor("cuenta")} /></label>
          <label>Ingreso<input type="date" name="ingreso" defaultValue={valor("ingreso")} /></label>
          <label>Egreso<input type="date" name="egreso" defaultValue={valor("egreso")} /></label>
        </div>
        <label>Notas<textarea name="notas" rows={3} maxLength={1000} defaultValue={valor("notas")} /></label>
        <p className="ayuda">Todo es opcional. El egreso es un dato: para que deje de aparecer, destildá «Activo» en sus datos.</p>
      </Formulario>
    </details>

    <h3 className="reporte-titulo" id="dni">Fotos del DNI</h3>
    {d.fotos.length > 0 && <div className="fotos-dni">{d.fotos.map(f => <figure key={f.id} className="foto-dni">
      <a href={`/api/fotos-dni/${f.id}`} target="_blank" rel="noreferrer"><img src={`/api/fotos-dni/${f.id}`} alt={`${NOMBRE_LADO[f.lado]} del DNI`} /></a>
      <figcaption className="ayuda">{NOMBRE_LADO[f.lado]} · {fechaHora(f.fecha)}</figcaption>
    </figure>)}</div>}
    {d.fotos.length < 2 && <p className="ayuda">{conUsuario ? "Se le piden cuando entra al sistema, si hay un consentimiento publicado. También las podés subir vos." : "No entra al sistema: subilas vos."}</p>}
    <details className="desplegable">
      <summary>{d.fotos.length ? "Reemplazar una foto" : "Subir las fotos"}</summary>
      <FormularioFotosDni accion={accionSubirFotosDni} lados={["FRENTE", "DORSO"]} ocultos={{ profesionalId }} boton="Guardar fotos" exigirTodas={false} />
    </details>
  </>;
}

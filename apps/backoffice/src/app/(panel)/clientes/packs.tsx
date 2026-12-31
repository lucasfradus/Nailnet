import Link from "next/link";
import { ESTADOS_PACK } from "@nailnet/domain/packs";
import type { packsDeFicha } from "@nailnet/database/packs";
import { Formulario } from "@/components/formulario";
import { accionDevolverSesion } from "../ventas/acciones";
import { fechaCorta, instante, pesos } from "../ventas/comun";

type Pack = Awaited<ReturnType<typeof packsDeFicha>>[number];
const ESTADO: Record<Pack["turnos"][number]["estado"], string> = { RESERVADA: "Reservada", USADA: "Usada", PERDIDA: "Perdida", LIBERADA: "Volvió al pack" };

/** Packs de la clienta con sus sesiones y turnos (doc 69). Sin packs, solo el acceso a venderle uno. */
export function Packs({ clienteId, packs, verVentas }: { clienteId: string; packs: Pack[]; verVentas: boolean }) {
  if (!packs.length && !verVentas) return null;
  return <>
    <h2 className="subtitulo" id="packs">Packs</h2>
    {verVentas && <p><Link href={`/ventas/packs/nueva?cliente=${clienteId}`}>Vender un pack →</Link></p>}
    <div className="tabla">{packs.map(p => <article key={p.id} className={p.estado === "ANULADO" ? "fila inactiva" : "fila"}>
      <div className="fila-cabecera"><h2>{p.nombre}</h2><span className={`tag${p.estado === "VIGENTE" ? " estado-confirmada" : ""}`}>{ESTADOS_PACK[p.estado]}</span></div>
      <p>{[
        `${p.usadas} ${p.usadas === 1 ? "usada" : "usadas"}`, p.reservadas ? `${p.reservadas} con turno` : "", p.perdidas ? `${p.perdidas} ${p.perdidas === 1 ? "perdida" : "perdidas"}` : "",
        p.vencidas ? `${p.vencidas} ${p.vencidas === 1 ? "vencida" : "vencidas"}` : "", `${p.disponibles} ${p.disponibles === 1 ? "disponible" : "disponibles"}`,
      ].filter(Boolean).join(" · ")} de {p.total}</p>
      <p className="ayuda">{p.sesiones} de {p.servicio} · {p.sede} · {pesos(p.precio)} de lista · {p.desdePortal ? "reservado en el portal" : "vendido"} el {instante(p.compradoEn, p.timezone)} · {p.vence ? `vence el ${fechaCorta(p.vence)}` : `vence ${p.vigenciaDias} días después del primer turno`}
        {p.ventaId && verVentas && <> · <Link href={`/ventas/${p.ventaId}`}>Ver la venta</Link></>}</p>
      {p.motivoAnulacion && <p className="ayuda">Anulado: {p.motivoAnulacion}</p>}
      {p.turnos.length > 0 && <details open={p.estado === "VIGENTE"}><summary>Sesiones y turnos</summary><ul>{p.turnos.map(s => <li key={s.id}>
        Sesión {s.numero} · {instante(s.inicio, p.timezone)}{s.profesional ? ` con ${s.profesional}` : ""} · <strong>{ESTADO[s.estado]}</strong>{s.motivo ? `: ${s.motivo}` : ""}
        {s.ventaId && verVentas && <> · <Link href={`/ventas/${s.ventaId}`}>Ver venta</Link></>}
        {s.estado === "PERDIDA" && p.puedeDevolver && <details className="desplegable"><summary>Devolver la sesión</summary>
          <Formulario accion={accionDevolverSesion} boton="Devolver" className="en-linea" secundario>
            <input type="hidden" name="sesionId" value={s.id} />
            <input name="motivo" required minLength={3} maxLength={200} placeholder="Por qué se devuelve" aria-label={`Motivo para devolver la sesión ${s.numero}`} autoComplete="off" />
          </Formulario>
        </details>}
      </li>)}</ul></details>}
    </article>)}</div>
  </>;
}

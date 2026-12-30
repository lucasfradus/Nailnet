import Link from "next/link";
import type { CajaElegible } from "@/components/caja-salida";
import { Formulario } from "@/components/formulario";
import { accionPase } from "./acciones";

export const PATRON_MONTO = "\\d{1,10}([.,]\\d{1,2})?";
export const PATRON_PORCENTAJE = "\\d{1,3}([.,]\\d{1,2})?";
export const fecha = (f: string) => f.split("-").reverse().join("/");
/** 350n → «3,5». */
export const porcentaje = (p: bigint) => `${p / 100n}${p % 100n ? `,${(p % 100n).toString().padStart(2, "0").replace(/0$/, "")}` : ""}`;
export const diasTexto = (n: number) => n === 0 ? "en el momento" : n === 1 ? "al día siguiente" : `a los ${n} días`;

/** Las dos pantallas de cajas, para quien ve las dos. */
export function PestanasCaja({ actual }: { actual: "recepcion" | "todas" }) {
  return <nav className="pestanas" aria-label="Secciones de cajas">
    <Link href="/cajas" aria-current={actual === "todas" ? "page" : undefined}>Todas las cajas</Link>
    <Link href="/caja" aria-current={actual === "recepcion" ? "page" : undefined}>Caja de recepción</Link>
  </nav>;
}

/** Pasar saldo de una caja a otra. Con una sola opción de origen o destino (el alivio), quedan fijas. */
export function FormularioPase({ sedeId, origenes, destinos, boton = "Registrar pase", ejemplo }: { sedeId: string; origenes: CajaElegible[]; destinos: CajaElegible[]; boton?: string; ejemplo: string }) {
  const elegir = (name: string, etiqueta: string, cajas: CajaElegible[], inicial?: string) => cajas.length === 1
    ? <input type="hidden" name={name} value={cajas[0]!.id} />
    : <label>{etiqueta}<select name={name} required defaultValue={inicial}>{cajas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}</select></label>;
  return <Formulario accion={accionPase} boton={boton}>
    <input type="hidden" name="sedeId" value={sedeId} />
    <div className="grilla">
      {elegir("origenId", "Sale de", origenes)}
      {elegir("destinoId", "Entra en", destinos, destinos.find(d => d.id !== origenes[0]?.id)?.id)}
      <label>Monto ($)<input name="monto" required inputMode="decimal" pattern={PATRON_MONTO} /></label>
    </div>
    <label>Motivo<input name="motivo" required minLength={5} maxLength={300} placeholder={ejemplo} /></label>
  </Formulario>;
}

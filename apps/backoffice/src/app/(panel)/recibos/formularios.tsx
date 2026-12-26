"use client";
import { startTransition, useActionState, useState } from "react";
import { reducirFoto, type Foto } from "@/components/fotos-dni";
import { useLienzoFirma } from "@/components/lienzo-firma";
import { accionAcreditarPapel, accionFirmarRecibo } from "./acciones";

/** La persona firma su recibo. `dni` es el que muestra la pantalla: si cambió, el servidor no la deja firmar. */
export function FirmarRecibo({ reciboId, dni }: { reciboId: string; dni: string | null }) {
  const [estado, ejecutar, pendiente] = useActionState(accionFirmarRecibo, undefined);
  const lienzo = useLienzoFirma(pendiente);
  // A mano: con `action={…}` React vacía el formulario y, si el servidor rechaza, habría que firmar otra vez.
  function enviar(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const datos = new FormData(e.currentTarget);
    startTransition(() => ejecutar(datos));
  }
  return <form onSubmit={enviar} className="formulario formulario-firma">
    <input type="hidden" name="reciboId" value={reciboId} />
    <input type="hidden" name="dni" value={dni ?? ""} />
    {lienzo.campo}
    <button disabled={!lienzo.firmo || pendiente}>{pendiente ? "Guardando…" : "Firmar el recibo"}</button>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
  </form>;
}

/** La administración acredita que lo firmó a mano. La foto se achica en el teléfono, como la del DNI. */
export function AcreditarPapel({ reciboId, nombre }: { reciboId: string; nombre: string }) {
  const [estado, ejecutar, pendiente] = useActionState(accionAcreditarPapel, undefined);
  const [foto, setFoto] = useState<Foto | null>(null);
  const [error, setError] = useState("");
  async function elegir(archivo: File | undefined) {
    if (!archivo) return;
    setError("");
    try { setFoto(await reducirFoto(archivo)); } catch { setError("No pudimos leer esa foto. Probá sacarla de nuevo o elegí un archivo JPG o PNG."); }
  }
  function enviar(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!window.confirm(`¿${nombre} ya firmó el recibo en papel? Queda registrado que lo acreditaste vos y no se puede deshacer.`)) return;
    const datos = new FormData(e.currentTarget);
    if (foto) datos.set("foto", foto.archivo, "recibo.jpg");
    startTransition(() => ejecutar(datos));
  }
  return <form onSubmit={enviar} className="formulario">
    <input type="hidden" name="reciboId" value={reciboId} />
    <div className="fotos-dni"><label className="foto-dni">
      <span>Foto del papel firmado (opcional)</span>
      {foto ? <img src={foto.vista} alt="Foto elegida del recibo firmado" /> : <span className="foto-dni-vacia">Sacar la foto o elegirla</span>}
      <input type="file" accept="image/*" onChange={e => { void elegir(e.target.files?.[0]); e.target.value = ""; }} />
      {foto && <span className="ayuda">Tocá para cambiarla</span>}
    </label></div>
    {error && <p className="alerta error" role="alert">{error}</p>}
    <button disabled={pendiente}>{pendiente ? "Guardando…" : "Marcar «Firmado en papel»"}</button>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
  </form>;
}

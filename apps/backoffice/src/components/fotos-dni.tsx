"use client";
import { startTransition, useActionState, useState } from "react";
import { useAvisarGuardado, type Estado } from "./formulario";

type Lado = "FRENTE" | "DORSO";
export type Foto = { archivo: Blob; vista: string };
const NOMBRE: Record<Lado, string> = { FRENTE: "Frente", DORSO: "Dorso" };
const LADO_MAXIMO = 1600;

/**
 * Achica la foto en el teléfono antes de subirla: las dos juntas de una cámara actual pasan el límite del envío. De
 * paso saca los metadatos (el servidor los vuelve a sacar).
 */
export async function reducirFoto(archivo: File): Promise<Foto> {
  const mapa = await createImageBitmap(archivo, { imageOrientation: "from-image" });
  const escala = Math.min(1, LADO_MAXIMO / Math.max(mapa.width, mapa.height));
  const lienzo = document.createElement("canvas");
  lienzo.width = Math.round(mapa.width * escala);
  lienzo.height = Math.round(mapa.height * escala);
  const ctx = lienzo.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, lienzo.width, lienzo.height);
  ctx.drawImage(mapa, 0, 0, lienzo.width, lienzo.height);
  mapa.close();
  const blob = await new Promise<Blob | null>(r => lienzo.toBlob(r, "image/jpeg", 0.85));
  if (!blob) throw new Error("sin imagen");
  return { archivo: blob, vista: lienzo.toDataURL("image/jpeg", 0.6) };
}

/** Las fotos elegidas (doc 56), con su vista previa. `agregarA` las pone en el envío. */
export function useFotosDni(lados: readonly Lado[]) {
  const [fotos, setFotos] = useState<Partial<Record<Lado, Foto>>>({});
  const [error, setError] = useState("");
  async function elegir(lado: Lado, archivo: File | undefined) {
    if (!archivo) return;
    setError("");
    try {
      const foto = await reducirFoto(archivo);
      setFotos(f => ({ ...f, [lado]: foto }));
    } catch {
      setError("No pudimos leer esa foto. Probá sacarla de nuevo o elegí un archivo JPG o PNG.");
    }
  }
  return {
    completas: lados.every(l => fotos[l]), alguna: lados.some(l => fotos[l]),
    agregarA: (form: FormData) => { for (const l of lados) if (fotos[l]) form.set(`dni_${l}`, fotos[l].archivo, `${l.toLowerCase()}.jpg`); },
    campos: <>
      <div className="fotos-dni">{lados.map(l => <label key={l} className="foto-dni">
        <span>{NOMBRE[l]} del DNI</span>
        {fotos[l] ? <img src={fotos[l].vista} alt={`${NOMBRE[l]} del DNI elegido`} /> : <span className="foto-dni-vacia">Sacar la foto o elegirla</span>}
        <input type="file" accept="image/*" onChange={e => { void elegir(l, e.target.files?.[0]); e.target.value = ""; }} />
        {fotos[l] && <span className="ayuda">Tocá para cambiarla</span>}
      </label>)}</div>
      {error && <p className="alerta error" role="alert">{error}</p>}
    </>,
  };
}

/** Solo las fotos: para quien ya firmó, y para la administración desde la ficha (`exigirTodas` en false). */
export function FormularioFotosDni({ accion, lados, ocultos = {}, boton, exigirTodas = true }: {
  accion: (estado: Estado, form: FormData) => Promise<Estado>; lados: readonly Lado[]; ocultos?: Record<string, string>; boton: string; exigirTodas?: boolean;
}) {
  const [estado, ejecutar, pendiente] = useActionState(accion, undefined);
  const fotos = useFotosDni(lados);
  const ref = useAvisarGuardado(estado);
  function enviar(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const datos = new FormData(e.currentTarget);
    fotos.agregarA(datos);
    startTransition(() => ejecutar(datos));
  }
  return <form ref={ref} onSubmit={enviar} className="formulario">
    {Object.entries(ocultos).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
    {fotos.campos}
    <button disabled={pendiente || !(exigirTodas ? fotos.completas : fotos.alguna)}>{pendiente ? "Subiendo…" : boton}</button>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
    {estado?.ok && <p className="alerta ok" role="status">{estado.ok}</p>}
  </form>;
}

import type { ArchivosDni } from "@nailnet/database/fotos-dni";

/** Las fotos del DNI de un formulario (doc 56). El tamaño y el formato los valida quien las procesa. */
export async function archivosDni(form: FormData): Promise<ArchivosDni> {
  const leer = async (k: string) => { const v = form.get(k); return v instanceof File && v.size ? new Uint8Array(await v.arrayBuffer()) : null; };
  return { FRENTE: await leer("dni_FRENTE"), DORSO: await leer("dni_DORSO") };
}

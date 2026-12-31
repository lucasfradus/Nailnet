/**
 * Enlace «Cancelar turno» del email (doc 68): `/cancelar#<secreto>`. El secreto se saca de la dirección antes que nada,
 * para que no lo lean el pixel, la atribución ni Sentry, y no quede en el historial. Se guarda solo en esta pestaña,
 * para que recargar siga mostrando el turno.
 */
const CLAVE = "nailnet.cancelar";
export const RUTA_CANCELAR = "/cancelar";
let enMemoria: string | null = null;

type Almacen = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** Con las cookies bloqueadas, el solo hecho de nombrar `sessionStorage` tira un error. */
const almacenPropio = (): Almacen | undefined => { try { return globalThis.sessionStorage; } catch { return undefined; } };

/** Se llama una vez al abrir el portal. Devuelve la dirección ya limpia, o null si no hay nada que cambiar. */
export function capturarEnlaceCancelar(direccion: string, almacen = almacenPropio()): string | null {
  const url = new URL(direccion);
  if (url.pathname.replace(/\/+$/, "") !== RUTA_CANCELAR) return null;
  const nuevo = url.hash.slice(1);
  if (!nuevo) { try { enMemoria = almacen?.getItem(CLAVE) ?? null; } catch { /* sin almacenamiento */ } return null; }
  enMemoria = nuevo;
  try { almacen?.setItem(CLAVE, nuevo); } catch { /* queda en memoria */ }
  return RUTA_CANCELAR + url.search;
}
export const enlaceCancelar = () => enMemoria;
export function olvidarEnlaceCancelar(almacen = almacenPropio()) {
  enMemoria = null;
  try { almacen?.removeItem(CLAVE); } catch { /* nada que borrar */ }
}

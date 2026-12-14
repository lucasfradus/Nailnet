import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Desde dónde vino un cambio (D24, doc 38). El handler del MCP corre cada llamada dentro de
 * `conOrigen("MCP", …)` y `auditar()` lo lee; así no se tocan las llamadas a `auditar` que ya existen.
 * Fuera de ese contexto todo es PANEL.
 */
export type Origen = "PANEL" | "MCP";

// Una sola instancia por proceso aunque el bundler duplique el módulo (Next con transpilePackages).
const clave = Symbol.for("nailnet.origenAuditoria");
const global = globalThis as typeof globalThis & { [clave]?: AsyncLocalStorage<Origen> };
const almacen = global[clave] ??= new AsyncLocalStorage<Origen>();

export function conOrigen<T>(origen: Origen, fn: () => T): T {
  return almacen.run(origen, fn);
}

export function origenActual(): Origen {
  return almacen.getStore() ?? "PANEL";
}

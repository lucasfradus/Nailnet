import type { ProfesionalPublico, SedePublica, ServicioPublico, TurnoPublico } from "@nailnet/contracts/publico";

/**
 * Un servicio del carrito (doc 45). `profesional`: `null` es «cualquier profesional» (D16); `undefined`,
 * todavía sin elegir.
 */
export type ItemCarrito = { servicio: ServicioPublico; profesional?: ProfesionalPublico | null };

export type Seleccion = {
  /** `sedeFija`: la sede no se elige (es la única, o llegó en el link: `/lomada`) y el recorrido arranca en el servicio. */
  sede?: SedePublica; sedeFija?: boolean;
  /**
   * Carrito (doc 45): hasta `MAXIMO_SERVICIOS_RESERVA` servicios en una sola reserva, en el orden elegido. El
   * servidor los arma uno detrás del otro y pone a la vez los pares del catálogo (doc 44).
   */
  items?: ItemCarrito[];
  fecha?: string; turno?: TurnoPublico;
};

/**
 * Los servicios a pedir, en orden y sin `conAnterior`: así el servidor decide qué va a la vez (doc 44). Con
 * «cualquiera» no se fija el profesional: el backend asigna uno libre al tomar el turno.
 */
export const itemsDe = (items: ItemCarrito[]) => items.map(i => ({ servicioId: i.servicio.id, profesionalId: i.profesional?.id ?? null }));

/** Seña total de la reserva: la suma de la seña de cada servicio (hay un solo pago). */
export const senaTotal = (items: ItemCarrito[]) => String(items.reduce((t, i) => t + Number(i.servicio.sena), 0));
export const precioTotal = (items: ItemCarrito[]) => String(items.reduce((t, i) => t + Number(i.servicio.precio), 0));

/** Suma un servicio al final del carrito (si ya está, lo deja como estaba) y descarta el horario elegido. */
export function sumarServicio(sel: Seleccion, servicio: ServicioPublico): Seleccion {
  const items = sel.items ?? [];
  if (items.some(i => i.servicio.id === servicio.id)) return sel;
  return { ...sel, items: [...items, { servicio }], turno: undefined };
}
export function quitarServicio(sel: Seleccion, servicioId: string): Seleccion {
  return { ...sel, items: (sel.items ?? []).filter(i => i.servicio.id !== servicioId), turno: undefined };
}

/**
 * Los servicios del turno por hora de inicio (el turno los trae en el orden pedido, y un par a la vez puede
 * quedar separado). `aLaVez`: empieza junto con otro servicio.
 */
export function ordenSecuencia<T extends { inicio: string }>(turno: { items: T[] }) {
  return turno.items.map((i, n) => ({ ...i, n, aLaVez: turno.items.some(o => o !== i && o.inicio === i.inicio) }))
    .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio) || a.n - b.n);
}

/** «Manos», «Manos y Pies», «Manos, Cejas y Pies». */
export const conjuncionY = (nombres: string[]) => nombres.length <= 1 ? nombres.join("") : `${nombres.slice(0, -1).join(", ")} y ${nombres.at(-1)}`;

/** Busca sin distinguir mayúsculas ni tildes: «unas» encuentra «Uñas». */
export const normalizar = (texto: string) => texto.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
export function buscarServicios(lista: ServicioPublico[], consulta: string): ServicioPublico[] {
  const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
  if (!palabras.length) return lista;
  return lista.filter(s => { const texto = normalizar(`${s.nombre} ${s.categoria} ${s.descripcion ?? ""}`); return palabras.every(p => texto.includes(p)); });
}
export type NombrePaso = "sede" | "servicio" | "profesional" | "horario" | "datos";
export const ORDEN: NombrePaso[] = ["sede", "servicio", "profesional", "horario", "datos"];
export const NOMBRES: Record<NombrePaso, string> = { sede: "Sede", servicio: "Servicio", profesional: "Profesional", horario: "Día y horario", datos: "Tus datos" };

/** Lo que deja resuelto cada paso: el siguiente solo se puede mostrar si esto se cumple. */
const RESUELTO: Record<NombrePaso, (s: Seleccion) => boolean> = {
  sede: s => !!s.sede, servicio: s => !!s.items?.length, profesional: s => !!s.items?.length && s.items.every(i => i.profesional !== undefined),
  horario: s => !!s.turno, datos: () => false,
};

/**
 * Paso que corresponde mostrar: el pedido, salvo que falte algo de un paso anterior (por ejemplo, al avanzar
 * con el navegador hacia una entrada de una reserva ya descartada). Contador, resumen y contenido salen de acá.
 */
export function pasoVisible(paso: NombrePaso, sel: Seleccion, primero: NombrePaso): NombrePaso {
  const desde = ORDEN.indexOf(primero);
  if (ORDEN.indexOf(paso) <= desde) return primero;
  return ORDEN.slice(desde, ORDEN.indexOf(paso)).find(p => !RESUELTO[p](sel)) ?? paso;
}

/**
 * Cada paso es una entrada del historial del navegador, así el «atrás» del navegador o del celular vuelve un
 * paso en lugar de salir del sitio. La entrada guarda también la selección para sobrevivir a una recarga; los
 * datos de contacto no se guardan (el historial puede persistir en disco).
 */
/**
 * Sede pedida en la ruta (`/lomada` o `/lomada/`), en minúsculas. La ruta refleja siempre la sede elegida, así
 * que un link copiado en cualquier paso abre esa sede.
 */
export function slugDeRuta(ruta: string): string | null {
  try { return decodeURIComponent(ruta.split("/").find(Boolean) ?? "").trim().toLowerCase() || null; }
  catch { return null; }
}
export const rutaDeSede = (sede: SedePublica | undefined) => (sede ? `/${encodeURIComponent(sede.slug)}` : "/");

type Entrada = { paso: NombrePaso; sel: Seleccion };
const CLAVE = "nailnet.paso";
export const entradaHistorial = (paso: NombrePaso, sel: Seleccion) => ({ [CLAVE]: { paso, sel } satisfies Entrada });
export function leerEntrada(estado: unknown): Entrada | null {
  const e = (estado as Record<string, Entrada | undefined> | null)?.[CLAVE];
  return e && ORDEN.includes(e.paso) && e.sel && typeof e.sel === "object" ? { paso: e.paso, sel: migrar(e.sel) } : null;
}

/**
 * Una entrada guardada antes del carrito (un servicio, su profesional y quizás uno a la vez) se pasa a la forma
 * nueva, para que una pestaña abierta durante el cambio no pierda lo elegido al recargar.
 */
type SeleccionVieja = Seleccion & { servicio?: ServicioPublico; profesional?: ProfesionalPublico | null; aLaVez?: { servicio: ServicioPublico; profesional: ProfesionalPublico | null } | null };
function migrar(sel: SeleccionVieja): Seleccion {
  if (Array.isArray(sel.items) || !sel.servicio) return sel;
  const { servicio, profesional, aLaVez, ...resto } = sel;
  return { ...resto, items: [{ servicio, profesional }, ...(aLaVez ? [{ servicio: aLaVez.servicio, profesional: aLaVez.profesional }] : [])] };
}

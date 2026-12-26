// Ficha del staff en pestañas (doc 59): lo que manda la tabla de servicios, cómo se resume y se filtra, y qué le falta
// completar a la persona. Reglas puras: la pantalla las usa en el navegador y se prueban sin él.
import { aPorcentajeComision } from "./comisiones.ts";

export type ServicioFicha = { id: string; nombre: string };
export type CategoriaFicha<S extends ServicioFicha = ServicioFicha> = { id: string; nombre: string; servicios: S[] };
/** % por objetivo (`categoria:<id>` o `servicio:<id>`), como texto editable. Vacío o ausente: sin regla. */
export type Porcentajes = Readonly<Record<string, string>>;

/**
 * Lo que se guarda. Se arma con **todas** las categorías, nunca con las que se ven: una cerrada o filtrada viaja igual.
 * `vistos` dice qué objetivos conocía la pantalla. Lo que no conocía (un servicio inactivo, uno de otra sede) no se
 * reemplaza.
 */
export function camposServicios(categorias: readonly CategoriaFicha[], habilitados: ReadonlySet<string>, porcentajes: Porcentajes) {
  const vistos = categorias.flatMap(c => [`categoria:${c.id}`, ...c.servicios.map(s => `servicio:${s.id}`)]);
  return {
    vistos,
    servicioIds: categorias.flatMap(c => c.servicios.filter(s => habilitados.has(s.id)).map(s => s.id)),
    reglas: vistos.flatMap(objetivo => { const porcentaje = porcentajes[objetivo]?.trim(); return porcentaje ? [{ objetivo, porcentaje }] : []; }),
  };
}

/** «8 de 12 · 40 %», y cuántos servicios tienen un % propio. */
export function resumenCategoria(c: CategoriaFicha, habilitados: ReadonlySet<string>, porcentajes: Porcentajes) {
  return {
    habilitados: c.servicios.filter(s => habilitados.has(s.id)).length,
    total: c.servicios.length,
    porcentaje: porcentajes[`categoria:${c.id}`]?.trim() || null,
    propios: c.servicios.filter(s => porcentajes[`servicio:${s.id}`]?.trim()).length,
  };
}

/** Un % cargado que el servidor va a rechazar. Vacío es válido: sin comisión. */
export const porcentajeInvalido = (texto: string | undefined) => !!texto?.trim() && aPorcentajeComision(texto) === null;

const normalizar = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

/**
 * Qué se ve con el buscador y «Solo habilitados». Buscar el nombre de una categoría muestra todos sus servicios. Un
 * servicio con un % inválido se ve siempre, para poder corregirlo.
 */
export function filtrarCategorias<S extends ServicioFicha>(categorias: readonly CategoriaFicha<S>[], filtro: { busqueda: string; soloHabilitados: ReadonlySet<string> | null }, porcentajes: Porcentajes = {}): CategoriaFicha<S>[] {
  const palabras = normalizar(filtro.busqueda).split(/\s+/).filter(Boolean);
  const coincide = (t: string) => { const n = normalizar(t); return palabras.every(p => n.includes(p)); };
  return categorias.flatMap(c => {
    const servicios = c.servicios.filter(s => porcentajeInvalido(porcentajes[`servicio:${s.id}`])
      || ((coincide(c.nombre) || coincide(s.nombre)) && (!filtro.soloHabilitados || filtro.soloHabilitados.has(s.id))));
    return servicios.length || porcentajeInvalido(porcentajes[`categoria:${c.id}`]) ? [{ ...c, servicios }] : [];
  });
}

export type PestanaFicha = "datos" | "jornada" | "servicios" | "pagos" | "uniformes";
export type EstadoFicha = {
  activo: boolean; atiendeTurnos: boolean; puesto: string | null; conFoto: boolean; servicios: number; reglasComision: number;
  /** null: quien mira no ve el legajo. */
  legajo: { dni: string | null; sugeridos: number; fotosDni: number } | null;
  /** Sedes activas dentro del alcance de quien mira. */
  sedes: { nombre: string; conJornada: boolean; /** null: no ve cómo cobra. */ conModalidad: boolean | null }[];
  faltaFirmar: boolean;
};

/** Avisos de la cabecera: qué falta y en qué pestaña se completa. De alguien inactivo no falta nada. */
export function pendientesFicha(f: EstadoFicha): { texto: string; pestana: PestanaFicha }[] {
  if (!f.activo) return [];
  const r: { texto: string; pestana: PestanaFicha }[] = [];
  const falta = (si: boolean, texto: string, pestana: PestanaFicha) => { if (si) r.push({ texto, pestana }); };
  const nombres = (s: EstadoFicha["sedes"]) => s.map(x => x.nombre).join(" y ");
  falta(!f.puesto, "Definir el puesto", "datos");
  falta(f.atiendeTurnos && !f.conFoto, "Subir la foto para el portal", "datos");
  if (f.legajo) {
    falta(!f.legajo.dni && !f.legajo.sugeridos, "Cargar el DNI en el legajo", "datos");
    falta(f.legajo.sugeridos > 0, "Revisar los datos propuestos del legajo", "datos");
    falta(f.legajo.fotosDni < 2, f.legajo.fotosDni ? "Falta una foto del DNI" : "Faltan las fotos del DNI", "datos");
  }
  const sinJornada = f.atiendeTurnos ? f.sedes.filter(s => !s.conJornada) : [];
  falta(!f.sedes.length, "No está vinculada a ninguna sede activa", "jornada");
  falta(sinJornada.length > 0, `Cargar la jornada en ${nombres(sinJornada)}`, "jornada");
  falta(f.atiendeTurnos && !f.servicios, "Habilitar los servicios que hace", "servicios");
  const sinPago = f.sedes.filter(s => s.conModalidad === false && (!f.atiendeTurnos || !f.reglasComision));
  falta(sinPago.length > 0, `Definir cómo cobra en ${nombres(sinPago)}`, f.atiendeTurnos ? "servicios" : "pagos");
  falta(f.faltaFirmar, "Todavía no firmó el consentimiento", "pagos");
  return r;
}

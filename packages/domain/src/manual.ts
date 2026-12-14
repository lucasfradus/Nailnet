// Manual de uso partido en secciones, para el conector MCP (D24, etapa 2, doc 38). Funciones puras: quien
// llama lee el archivo (docs/manual/manual-usuario.md) y cachea el resultado.

/** Una unidad de búsqueda: un título ### o #### de un capítulo, o una pantalla de la Parte 4. */
export type SeccionManual = { slug: string; titulo: string; capitulo: string; texto: string };
/** Un capítulo (## N. …), una pantalla de la Parte 4, el glosario o «Cómo usar este manual». */
export type CapituloManual = { slug: string; titulo: string; numero: number | null; parte: string; texto: string; secciones: SeccionManual[] };
export type Manual = { version: string | null; capitulos: CapituloManual[] };

export function normalizarTexto(t: string): string {
  return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
export function slugManual(t: string): string {
  return normalizarTexto(t).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// Las imágenes no le sirven a Claude y ocupan lugar; los separadores tampoco.
const limpiar = (lineas: string[]) => lineas
  .filter(l => !/^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(l) && l.trim() !== "---")
  .map(l => l.replace(/!\[[^\]]*\]\([^)]*\)/g, ""))
  .join("\n").replace(/\n{3,}/g, "\n\n").trim();

export function parsearManual(md: string): Manual {
  const version = md.match(/^\*\*Versión:\*\*\s*(.+)$/m)?.[1]?.trim() ?? null;
  const capitulos: CapituloManual[] = [];
  const usados = new Set<string>();
  const unico = (s: string) => { let r = s, i = 2; while (usados.has(r)) r = `${s}-${i++}`; usados.add(r); return r; };

  let parte = "";
  let capitulo: { titulo: string; lineas: string[]; secciones: { titulo: string; lineas: string[] }[] } | null = null;
  let seccion: { titulo: string; lineas: string[] } | null = null;
  const cerrar = () => {
    if (!capitulo) return;
    const numero = Number(capitulo.titulo.match(/^(\d+)\./)?.[1]) || null;
    const esPantalla = parte.startsWith("Parte 4") && capitulo.titulo !== "Glosario";
    const slug = unico(esPantalla ? `pantalla-${slugManual(capitulo.titulo)}` : slugManual(capitulo.titulo));
    const secciones: SeccionManual[] = [];
    const intro = limpiar(capitulo.lineas);
    // Sin subtítulos (pantallas, glosario) el capítulo entero es una sola unidad.
    if (intro || !capitulo.secciones.length) secciones.push({ slug, titulo: capitulo.titulo, capitulo: capitulo.titulo, texto: intro });
    for (const s of capitulo.secciones) secciones.push({ slug: unico(`${slug}/${slugManual(s.titulo)}`), titulo: s.titulo, capitulo: capitulo.titulo, texto: limpiar(s.lineas) });
    const texto = [intro, ...capitulo.secciones.map(s => `### ${s.titulo}\n\n${limpiar(s.lineas)}`)].filter(Boolean).join("\n\n");
    capitulos.push({ slug, titulo: capitulo.titulo, numero, parte, texto, secciones });
    capitulo = null;
    seccion = null;
  };

  for (const linea of md.split(/\r?\n/)) {
    const h = linea.match(/^(#{1,4})\s+(.+?)\s*$/);
    if (h) {
      const nivel = h[1]!.length;
      const titulo = h[2]!;
      if (nivel === 1) { cerrar(); parte = titulo; continue; }
      if (nivel === 2) { cerrar(); capitulo = { titulo, lineas: [], secciones: [] }; continue; }
      if (capitulo) { seccion = { titulo, lineas: [] }; capitulo.secciones.push(seccion); continue; }
    }
    (seccion ?? capitulo)?.lineas.push(linea);
  }
  cerrar();
  return { version, capitulos };
}

// ── Búsqueda ─────────────────────────────────────────────────────────────────
// Por palabras, sin acentos ni mayúsculas, con una raíz simple para que «abro» encuentre «Abrir». BM25 con
// más peso al título de la sección: el manual está escrito con títulos que son la tarea.

const VACIAS = new Set(("a al algo algun alguna algunas alguno algunos ante antes aqui asi cada como con contra cual cuando de del desde donde dos e el ella ellas ellos en entre era es esa ese eso esta este esto estos estas hace hacer hago hay hasta la las le les lo los mas me mi mis mucho muy nada ni no nos o otra otro para pero poco por porque puede puedo que quien se ser si sin sobre son su sus tambien te tengo tiene todo todos tu tus un una uno unos y ya yo voy vez").split(" "));
const SUFIJOS = ["aciones", "acion", "imiento", "amente", "mente", "ando", "iendo", "aron", "ieron", "aban", "aste", "aria", "ados", "adas", "ado", "ada", "ido", "ida", "ar", "er", "ir", "as", "es", "os", "an", "en", "o", "a", "e", "s"];

export function raiz(palabra: string): string {
  for (const s of SUFIJOS) if (palabra.length - s.length >= 3 && palabra.endsWith(s)) return palabra.slice(0, -s.length);
  return palabra;
}
export function terminos(texto: string): string[] {
  return normalizarTexto(texto).split(/[^a-z0-9]+/).filter(p => p.length >= 2 && !VACIAS.has(p)).map(raiz);
}

type Indice = { docs: { seccion: SeccionManual; frec: Map<string, number>; largo: number }[]; df: Map<string, number>; promedio: number };
const indices = new WeakMap<Manual, Indice>();
const PESO_TITULO = 3;
const PESO_CAPITULO = 1;

function indice(manual: Manual): Indice {
  const hecho = indices.get(manual);
  if (hecho) return hecho;
  const docs = manual.capitulos.flatMap(c => c.secciones).map(seccion => {
    const frec = new Map<string, number>();
    const sumar = (t: string, peso: number) => { for (const p of terminos(t)) frec.set(p, (frec.get(p) ?? 0) + peso); };
    sumar(seccion.titulo, PESO_TITULO);
    if (seccion.capitulo !== seccion.titulo) sumar(seccion.capitulo, PESO_CAPITULO);
    sumar(seccion.texto, 1);
    return { seccion, frec, largo: [...frec.values()].reduce((a, b) => a + b, 0) };
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const p of d.frec.keys()) df.set(p, (df.get(p) ?? 0) + 1);
  const nuevo = { docs, df, promedio: docs.reduce((a, d) => a + d.largo, 0) / Math.max(docs.length, 1) };
  indices.set(manual, nuevo);
  return nuevo;
}

// Cómo pregunta la gente contra cómo está escrito el manual. Solo se expande la consulta, nunca el índice.
const SINONIMOS: Record<string, string> = {
  web: "online", internet: "online", pagina: "online",
  barato: "descuento", baratos: "descuento", caro: "recargo", caros: "recargo",
  plata: "efectivo", guita: "efectivo",
  chica: "profesional", chicas: "profesional", manicura: "profesional",
  falto: "ausente",
};

export function buscarEnManual(manual: Manual, consulta: string, cantidad = 3): { seccion: SeccionManual; puntaje: number }[] {
  const { docs, df, promedio } = indice(manual);
  const palabras = normalizarTexto(consulta).split(/[^a-z0-9]+/).map(p => SINONIMOS[p]).filter((p): p is string => !!p);
  const q = [...new Set([...terminos(consulta), ...palabras.flatMap(terminos)])];
  if (!q.length) return [];
  const k1 = 1.2, b = 0.75, n = docs.length;
  return docs.map(d => {
    let puntaje = 0;
    for (const t of q) {
      const f = d.frec.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (n - df.get(t)! + 0.5) / (df.get(t)! + 0.5));
      puntaje += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.largo / promedio));
    }
    return { seccion: d.seccion, puntaje };
  }).filter(r => r.puntaje > 0).sort((x, y) => y.puntaje - x.puntaje).slice(0, cantidad);
}

/**
 * Una sección por slug (de capítulo o de subsección), por número de capítulo («6») o por título. null si
 * no hay ninguna: quien llama lo dice en vez de inventar.
 */
export function leerSeccion(manual: Manual, pedido: string): { titulo: string; slug: string; texto: string } | null {
  const p = pedido.trim().replace(/^nailnet:\/\/manual\//, "");
  const n = normalizarTexto(p).replace(/^capitulo\s*/, "");
  const capitulo = manual.capitulos.find(c => c.slug === p)
    ?? manual.capitulos.find(c => c.numero !== null && String(c.numero) === n)
    ?? manual.capitulos.find(c => { const t = normalizarTexto(c.titulo); return t === n || t.replace(/^\d+\.\s*/, "") === n; });
  if (capitulo) return { titulo: capitulo.titulo, slug: capitulo.slug, texto: capitulo.texto };
  const s = manual.capitulos.flatMap(c => c.secciones).find(x => x.slug === p || normalizarTexto(x.titulo) === n);
  return s ? { titulo: `${s.capitulo} › ${s.titulo}`, slug: s.slug, texto: s.texto } : null;
}

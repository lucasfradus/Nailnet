/**
 * Consentimiento del staff (doc 47, D29, definido por el usuario el 2026-12-18). Quien tiene el rol Staff firma con
 * el dedo un texto que publica el master, la primera vez que entra al backoffice y cada vez que se publica una
 * versión nueva. Acá viven las reglas puras: qué es una firma válida y qué es un texto publicable.
 */

/** La firma viaja como PNG en data URL desde el lienzo del navegador. */
export const PREFIJO_FIRMA = "data:image/png;base64,";
/** Un trazo a mano en un lienzo de ~600×200 pesa entre 5 y 40 KB; el tope deja margen sin aceptar cualquier archivo. */
export const MAX_BYTES_FIRMA = 200_000;
/** Por debajo de esto el PNG es un lienzo vacío o casi: no cuenta como firma. */
export const MIN_BYTES_FIRMA = 1_000;
const CABECERA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Valida la firma dibujada. Devuelve los bytes del PNG o un error para mostrar. */
export function validarFirmaDibujada(dataUrl: string): { png: Uint8Array } | { error: string } {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(PREFIJO_FIRMA)) return { error: "Falta la firma" };
  const base64 = dataUrl.slice(PREFIJO_FIRMA.length);
  // Se mira el largo antes de decodificar: un envío enorme no llega a ocupar memoria.
  if (base64.length > Math.ceil(MAX_BYTES_FIRMA / 3) * 4) return { error: "La firma es demasiado grande" };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) return { error: "La firma no es una imagen válida" };
  const png = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  if (!CABECERA_PNG.every((b, i) => png[i] === b)) return { error: "La firma no es una imagen válida" };
  if (png.length < MIN_BYTES_FIRMA) return { error: "Firmá en el recuadro antes de aceptar" };
  return { png };
}

/** Título y texto del consentimiento del staff, normalizados. */
export function validarTextoConsentimientoStaff(datos: { titulo: string; texto: string }): { titulo: string; texto: string } | { error: string } {
  const titulo = (datos.titulo ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
  const texto = (datos.texto ?? "").normalize("NFC").replace(/\r\n/g, "\n").trim();
  if (!titulo || titulo.length > 120) return { error: "El título debe tener entre 1 y 120 caracteres" };
  if (texto.length < 20 || texto.length > 20000) return { error: "El texto debe tener entre 20 y 20.000 caracteres" };
  const desconocidos = marcadoresDesconocidos(texto);
  if (desconocidos.length) return { error: `El texto tiene marcadores que no existen: ${desconocidos.map(m => `{{${m}}}`).join(", ")}` };
  return { titulo, texto };
}

/*
 * Datos de quien firma (doc 53). El texto puede tener marcadores como `{{dni}}`: al firmar, la persona completa solo
 * los campos cuyos marcadores aparecen y ve el texto con sus datos puestos. Pensado para el acuerdo de uso del puesto
 * de Sicurella, que deja en blanco nombre, DNI, CUIT, domicilio y la fecha de firma.
 */

/** Campos que completa la persona. `{{fecha}}` no está: se pone sola con el día de la firma. */
export const CAMPOS_FIRMANTE = ["nombre", "dni", "cuit", "domicilio", "condicion_fiscal", "cuenta"] as const;
export type CampoFirmante = (typeof CAMPOS_FIRMANTE)[number];
export type DatosFirmante = Partial<Record<CampoFirmante, string>>;
export const MARCADOR_FECHA = "fecha";

export const ETIQUETAS_CAMPO: Record<CampoFirmante, string> = {
  nombre: "Nombre y apellido",
  dni: "DNI",
  cuit: "CUIT o CUIL",
  domicilio: "Domicilio",
  condicion_fiscal: "Condición fiscal",
  cuenta: "CBU, CVU o alias de tu cuenta",
};

export const CONDICIONES_FISCALES = ["Monotributista", "Responsable inscripta", "Exenta"] as const;

const MARCADOR = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** Los marcadores del texto, en orden de aparición y sin repetir (incluye los que no existen, para avisar). */
export function marcadoresDelTexto(texto: string): string[] {
  return [...new Set([...texto.matchAll(MARCADOR)].map(m => m[1]!))];
}

/** Los campos que la persona tiene que completar para firmar este texto, en el orden del formulario. */
export function camposDelTexto(texto: string): CampoFirmante[] {
  const hay = new Set(marcadoresDelTexto(texto));
  return CAMPOS_FIRMANTE.filter(c => hay.has(c));
}

export const soloDigitos = (v: string) => v.replace(/[\s.\-/]/g, "");
const limpiar = (v: unknown) => (typeof v === "string" ? v : "").normalize("NFC").trim().replace(/\s+/g, " ");

/** CUIT/CUIL: 11 dígitos con el verificador de AFIP (ARCA). */
export function cuitValido(v: string): boolean {
  const d = soloDigitos(v);
  if (!/^\d{11}$/.test(d)) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const resto = 11 - (pesos.reduce((s, p, i) => s + p * Number(d[i]), 0) % 11);
  const verificador = resto === 11 ? 0 : resto === 10 ? 9 : resto;
  return verificador === Number(d[10]);
}

/** CBU o CVU: 22 dígitos con los dos verificadores del BCRA. */
export function cbuValido(v: string): boolean {
  const d = soloDigitos(v);
  if (!/^\d{22}$/.test(d)) return false;
  const bloque = (digitos: string, pesos: number[]) => (10 - (pesos.reduce((s, p, i) => s + p * Number(digitos[i]), 0) % 10)) % 10;
  return bloque(d.slice(0, 7), [7, 1, 3, 9, 7, 1, 3]) === Number(d[7])
    && bloque(d.slice(8, 21), [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3]) === Number(d[21]);
}

/** Alias bancario: 6 a 20 caracteres, letras, números, puntos y guiones. */
const aliasValido = (v: string) => /^[a-zA-Z0-9.\-]{6,20}$/.test(v) && !/^\d+$/.test(v);

/** CBU o CVU de 22 números, o alias (en mayúsculas). */
export function normalizarCuenta(v: string): { cuenta: string } | { error: string } {
  const d = soloDigitos(v);
  if (/^\d+$/.test(d)) return cbuValido(d) ? { cuenta: d } : { error: "El CBU o CVU no es válido: revisá los 22 números" };
  return aliasValido(v) ? { cuenta: v.toUpperCase() } : { error: "Escribí un CBU o CVU de 22 números o un alias de 6 a 20 letras" };
}

/** El DNI tiene que estar dentro del CUIT, salvo los de persona jurídica (30/33/34). */
export function dniDentroDelCuit(dni: string, cuit: string): boolean {
  const d = soloDigitos(dni).padStart(8, "0"), c = soloDigitos(cuit);
  return !["20", "23", "24", "27"].includes(c.slice(0, 2)) || c.slice(2, 10) === d;
}

/** Formato con guiones del CUIT (20-12345678-3), para que el texto firmado se lea bien. */
export const formatoCuit = (v: string) => { const d = soloDigitos(v); return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`; };
/** DNI con puntos de miles (12.345.678). */
export const formatoDni = (v: string) => soloDigitos(v).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/**
 * Valida y normaliza los datos de los campos pedidos. Los campos que el texto no pide se descartan. Devuelve el
 * primer error para mostrar, con el nombre del campo.
 */
export function validarDatosFirmante(campos: readonly CampoFirmante[], datos: Record<string, unknown>): { datos: DatosFirmante } | { error: string } {
  const r: DatosFirmante = {};
  for (const c of campos) {
    const v = limpiar(datos[c]);
    const etiqueta = ETIQUETAS_CAMPO[c];
    if (!v) return { error: `Completá: ${etiqueta}` };
    switch (c) {
      case "nombre":
        if (v.length < 5 || v.length > 120 || !v.includes(" ")) return { error: "Escribí tu nombre y apellido completos" };
        r.nombre = v; break;
      case "dni":
        if (!/^\d{7,8}$/.test(soloDigitos(v))) return { error: "El DNI tiene que tener 7 u 8 números" };
        r.dni = formatoDni(v); break;
      case "cuit":
        if (!cuitValido(v)) return { error: "El CUIT o CUIL no es válido: revisá los 11 números" };
        r.cuit = formatoCuit(v); break;
      case "domicilio":
        if (v.length < 8 || v.length > 200) return { error: "Escribí el domicilio completo: calle, número y localidad" };
        r.domicilio = v; break;
      case "condicion_fiscal":
        if (!(CONDICIONES_FISCALES as readonly string[]).includes(v)) return { error: "Elegí tu condición fiscal" };
        r.condicion_fiscal = v; break;
      case "cuenta": {
        const cuenta = normalizarCuenta(v);
        if ("error" in cuenta) return cuenta;
        r.cuenta = cuenta.cuenta;
        break;
      }
    }
  }
  // Si el texto pide DNI y CUIT, el DNI tiene que estar dentro del CUIT (salvo los CUIT de persona jurídica, 30/33/34).
  if (r.dni && r.cuit && !dniDentroDelCuit(r.dni, r.cuit)) return { error: "El CUIT no corresponde a ese DNI" };
  return { datos: r };
}

/**
 * El texto con los marcadores reemplazados. Un dato que falta se ve como «……» (mientras la persona completa el
 * formulario). La fecha va como dd/mm/aaaa.
 */
export function completarTexto(texto: string, datos: DatosFirmante, fecha?: string): string {
  return texto.replace(MARCADOR, (todo, clave: string) => {
    if (clave === MARCADOR_FECHA) return fecha ?? "……";
    if ((CAMPOS_FIRMANTE as readonly string[]).includes(clave)) return datos[clave as CampoFirmante] || "……";
    return todo;
  });
}

/** Al publicar: un marcador mal escrito (`{{dnni}}`) se rechaza, porque quedaría impreso tal cual en lo firmado. */
export function marcadoresDesconocidos(texto: string): string[] {
  return marcadoresDelTexto(texto).filter(m => m !== MARCADOR_FECHA && !(CAMPOS_FIRMANTE as readonly string[]).includes(m));
}

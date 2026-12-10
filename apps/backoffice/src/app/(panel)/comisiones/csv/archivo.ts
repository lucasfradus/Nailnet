/** Nombre de archivo seguro (sin acentos ni espacios), como los CSV de Reportes. */
export const nombreArchivo = (texto: string) => texto.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();

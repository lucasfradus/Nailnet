/**
 * Cliente mínimo de la API REST de Facturante (JSON, token JWT). Portado del cliente de Clicnet, que está
 * calibrado contra Testing y Producción (ver docs/36-facturacion.md, «Calibración»). Sin SDK; `fetch` se
 * inyecta para las pruebas.
 *
 * Reglas que no son obvias y costaron rechazos:
 * - El éxito se decide por `communicationStatus` (200/201) del cuerpo, nunca por el HTTP status.
 * - `/Token` va en PascalCase; todo lo demás en camelCase.
 * - Fechas como `yyyy-MM-ddT00:00:00` (con dd/mm/yyyy Facturante invierte día y mes).
 * - Factura C: `vat` 3 (0 %) y precio bruto (`priceType` 2), así el total es lo cobrado.
 * - `good`, `sellCondition` y `dates` van dentro de `header.detail`; afuera se ignoran sin error.
 * - El POST de emisión **nunca** se reintenta a ciegas: Facturante no rechaza un código externo repetido y
 *   su búsqueda responde 401, así que un timeout sin respuesta deja la emisión incierta (ErrorEmisionIncierta).
 *
 * Nunca incluir usuario, contraseña ni token en un mensaje de error.
 */
type Fetch = typeof fetch;

const URL_PRUEBA = "https://synctest.facturante.com";
const URL_PRODUCCION = "https://sync.facturante.com";
const TIEMPO_LIMITE_MS = 12_000;
/** La emisión tarda 13–20 s y tiene arranques en frío: cortarla antes deja comprobantes inciertos. */
const TIEMPO_LIMITE_EMISION_MS = 45_000;
const VIGENCIA_TOKEN_MS = 23 * 3_600_000; // el token dura 24 h
const PAIS = 1;
/** `externalSoftwareId` 12 = OTHER, confirmado por Facturante. */
const SOFTWARE_EXTERNO = 12;

export type AmbienteFacturante = "PRUEBA" | "PRODUCCION";
export type CredencialesFacturante = { ambiente: AmbienteFacturante; usuario: string; password: string; companyId: number; subsidiaryId: number };

/** Error de Facturante que asegura que el comprobante **no** se emitió. `reintentable`: vale la pena volver a intentar más tarde. */
export class ErrorFacturante extends Error {
  constructor(mensaje: string, readonly codigos: number[], readonly reintentable: boolean) { super(mensaje); this.name = "ErrorFacturante"; }
}
/** La emisión pudo haberse hecho o no (timeout, red, 5xx sin detalle). No se reemite sin revisar el panel de Facturante. */
export class ErrorEmisionIncierta extends Error {
  constructor(mensaje: string) { super(mensaje); this.name = "ErrorEmisionIncierta"; }
}

export const baseUrl = (ambiente: AmbienteFacturante) =>
  (ambiente === "PRODUCCION" ? process.env.FACTURANTE_URL_PRODUCCION || URL_PRODUCCION : process.env.FACTURANTE_URL_PRUEBA || URL_PRUEBA).replace(/\/$/, "");

/** El usuario es un email; copiado de un mail trae «mailto:» y Facturante responde «usuario o contraseña incorrectos». */
export const normalizarUsuario = (u: string) => u.trim().replace(/^mailto:/i, "").trim();

type Sobre = { communicationStatus?: unknown; communicationMsg?: unknown; errors?: unknown; response?: unknown; title?: unknown };

/** Errores de los dos formatos que devuelve Facturante: `[{code, message}]` o el objeto de validación `{campo: [msg]}`. */
export function erroresDe(cuerpo: Sobre | null): { codigo: number | null; mensaje: string }[] {
  const e = cuerpo?.errors;
  if (Array.isArray(e)) return e.map(x => {
    const o = x as { code?: unknown; message?: unknown; msg?: unknown } | null;
    const codigo = typeof o?.code === "number" ? o.code : typeof o?.code === "string" && /^\d+$/.test(o.code) ? Number(o.code) : null;
    const mensaje = typeof o?.message === "string" ? o.message : typeof o?.msg === "string" ? o.msg : "";
    return { codigo, mensaje };
  });
  if (e && typeof e === "object") return Object.entries(e as Record<string, unknown>).map(([campo, v]) => ({ codigo: null, mensaje: `${campo}: ${Array.isArray(v) ? v.join(" ") : String(v)}` }));
  return [];
}
const codigosDe = (c: Sobre | null) => erroresDe(c).flatMap(e => e.codigo ? [e.codigo] : []);
const textoErrores = (cuerpo: Sobre | null, status: number) => {
  const lista = erroresDe(cuerpo).map(e => `${e.codigo ? `[${e.codigo}] ` : ""}${e.mensaje}`.trim()).filter(Boolean);
  const titulo = typeof cuerpo?.title === "string" ? cuerpo.title : typeof cuerpo?.communicationMsg === "string" ? cuerpo.communicationMsg : "";
  return `Facturante respondió ${typeof cuerpo?.communicationStatus === "number" ? cuerpo.communicationStatus : status}${lista.length ? `: ${lista.join("; ")}` : titulo ? `: ${titulo}` : ""}`.slice(0, 500);
};
const exito = (c: Sobre | null) => c?.communicationStatus === 200 || c?.communicationStatus === 201;
const noAutorizado = (status: number, c: Sobre | null) => status === 401 || c?.communicationStatus === 401 || codigosDe(c).includes(401);

async function leer(r: Response): Promise<Sobre | null> {
  try { return JSON.parse(await r.text()) as Sobre; } catch { return null; }
}

const tokens = new Map<string, { token: string; vence: number }>();
/** Para las pruebas. */
export const olvidarTokens = () => tokens.clear();

async function token(c: CredencialesFacturante, fetchImpl: Fetch, forzar = false): Promise<string> {
  const clave = `${c.ambiente}:${c.companyId}:${normalizarUsuario(c.usuario)}`;
  const previo = tokens.get(clave);
  if (!forzar && previo && previo.vence > Date.now()) return previo.token;
  let r: Response;
  try {
    r = await fetchImpl(`${baseUrl(c.ambiente)}/Token`, {
      method: "POST", signal: AbortSignal.timeout(TIEMPO_LIMITE_MS),
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ Username: normalizarUsuario(c.usuario), Password: c.password, CountryId: PAIS }),
    });
  } catch (e) {
    throw new ErrorFacturante(`Facturante no respondió al autenticar: ${e instanceof Error ? e.name : "error de red"}`, [], true);
  }
  const cuerpo = await leer(r);
  const t = (cuerpo?.response as { token?: unknown } | null | undefined)?.token;
  if (typeof t !== "string" || !t) throw new ErrorFacturante(`No se pudo autenticar en Facturante. ${textoErrores(cuerpo, r.status)}`, codigosDe(cuerpo), r.status >= 500);
  tokens.set(clave, { token: t, vence: Date.now() + VIGENCIA_TOKEN_MS });
  return t;
}

/** Llamada autenticada; ante un 401 renueva el token y repite una sola vez. */
async function llamar(c: CredencialesFacturante, fetchImpl: Fetch, ruta: string, init: RequestInit, limiteMs: number): Promise<{ status: number; cuerpo: Sobre | null }> {
  const una = async (t: string) => {
    const r = await fetchImpl(`${baseUrl(c.ambiente)}${ruta}`, {
      ...init, signal: AbortSignal.timeout(limiteMs),
      headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json", Accept: "application/json", CompanyId: String(c.companyId), SubsidiaryId: String(c.subsidiaryId) },
    });
    return { status: r.status, cuerpo: await leer(r) };
  };
  let res = await una(await token(c, fetchImpl));
  if (noAutorizado(res.status, res.cuerpo)) res = await una(await token(c, fetchImpl, true));
  return res;
}

// ─── Pedido ──────────────────────────────────────────────────────────────────

/** Tipo de documento del receptor con los códigos **de Facturante** (no los de ARCA: DNI es 5, no 96). */
const DOCUMENTO = { CUIT: 1, PASAPORTE: 4, DNI: 5, OTRO: 6, CUIL: 7 } as const;
const CONSUMIDOR_FINAL = 4; // taxTreatment (3 es Exento)
const LETRA_C = 4; // documentType del comprobante
const TIPO_GENERAL = { FACTURA: 1, NOTA_CREDITO: 2 } as const;
/** Condición de venta: 1 efectivo, 2 débito, 3 crédito, 5 transferencia, 6 pago electrónico (Mercado Pago y otros). */
export const CONDICION_VENTA: Record<string, number> = { EFECTIVO: 1, TARJETA_DEBITO: 2, TARJETA_CREDITO: 3, TRANSFERENCIA: 5, MERCADO_PAGO: 6, OTRO: 6 };

export type ReceptorFactura = { tipoDocumento: "DNI" | "CUIT" | "CUIL" | "PASAPORTE"; documento: string; nombre: string; email?: string | null } | null;
export type PedidoComprobante = {
  clase: "FACTURA" | "NOTA_CREDITO";
  /** Id interno del punto de venta en Facturante (no el prefijo de ARCA). */
  posId: number;
  /** Código externo único (máx. 100). Lo genera la base antes de enviar, así un reintento usa el mismo. */
  codigoExterno: string;
  /** Fecha local del comprobante, yyyy-MM-dd (ARCA acepta ±5 días para servicios). */
  fecha: string;
  /** Período del servicio (obligatorio con servicios). Por defecto, la fecha del comprobante. */
  servicioDesde?: string; servicioHasta?: string;
  /** Sin receptor: consumidor final anónimo. */
  receptor: ReceptorFactura;
  condicionVenta: number;
  /** Importes finales «12345.67» (Factura C: sin IVA discriminado). */
  items: { descripcion: string; cantidad: number; precioUnitario: string }[];
  /** Nota de crédito: la factura que revierte. */
  asociada?: { posId: number; prefijo: number; numero: number; cuit: string; fecha: string };
};

const fechaHora = (f: string) => `${f}T00:00:00`;

/** Arma el cuerpo de `POST /ElectronicDocument` (un arreglo con un documento). Letra C, consumidor final. */
export function armarComprobante(p: PedidoComprobante): unknown[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.fecha)) throw new Error("Fecha de comprobante inválida");
  if (!p.items.length) throw new Error("El comprobante necesita al menos un ítem");
  const receptor = p.receptor
    ? {
      countryId: PAIS, documentType: DOCUMENTO[p.receptor.tipoDocumento], documentNumber: p.receptor.documento.replace(/[^0-9A-Za-z]/g, ""),
      businessName: p.receptor.nombre.slice(0, 120), taxTreatment: CONSUMIDOR_FINAL,
      ...(p.receptor.email ? { mails: [{ mail: p.receptor.email, favorite: true }] } : {}),
    }
    // Anónimo: «Otro» con número 0. DNI 0 se rechaza (100045) y omitir los campos también (100037).
    : { countryId: PAIS, documentType: DOCUMENTO.OTRO, documentNumber: "0", businessName: "CONSUMIDOR FINAL", taxTreatment: CONSUMIDOR_FINAL };
  return [{
    header: {
      documentType: LETRA_C,
      documentGeneralType: TIPO_GENERAL[p.clase],
      detail: {
        pos: p.posId,
        good: 3, // productos y servicios: exige el período del servicio
        sellCondition: [{ conditionType: p.condicionVenta, currency: "ARS", currencyValue: 1 }],
        dates: [
          { dateType: 1, dateTime: fechaHora(p.fecha) },
          { dateType: 2, dateTime: fechaHora(p.servicioDesde ?? p.fecha) },
          { dateType: 3, dateTime: fechaHora(p.servicioHasta ?? p.fecha) },
          { dateType: 4, dateTime: fechaHora(p.fecha) },
        ],
        currencySettings: { currency: "ARS", currencyValue: 1 },
      },
      receiver: receptor,
      identification: [{ externalSoftwareId: SOFTWARE_EXTERNO, code: p.codigoExterno.slice(0, 100), primary: true }],
      ...(p.asociada ? { fiscalAssociations: [{ pos: p.asociada.posId, posPrefix: p.asociada.prefijo, generalDocumentType: TIPO_GENERAL.FACTURA, documentType: LETRA_C, number: p.asociada.numero, cuit: p.asociada.cuit, date: fechaHora(p.asociada.fecha) }] } : {}),
    },
    items: p.items.map(i => ({
      quantity: i.cantidad, name: i.descripcion.slice(0, 200), description: i.descripcion.slice(0, 200), measureUnit: 1,
      vat: 3, // Factura C: 0 %. Otro valor → 10035
      price: { unitPrice: Number(i.precioUnitario), priceType: 2 }, // bruto: el total es lo cobrado
    })),
  }];
}

// ─── Respuesta ───────────────────────────────────────────────────────────────

export type ComprobanteFacturante = {
  idInterno: string | null;
  estado: "AUTORIZADO" | "RECHAZADO" | "EN_PROCESO";
  /** «FC 00002-00000011». */
  numeroCompleto: string | null;
  numero: number | null;
  prefijo: number | null;
  cae: string | null;
  caeVence: string | null; // yyyy-MM-dd
  pdfUrl: string | null;
  total: string | null;
  observaciones: string | null;
};

const texto = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : null;
/** «dd/mm/yyyy» (como responde Facturante) → yyyy-MM-dd. */
export function fechaDeFacturante(v: unknown): string | null {
  const s = texto(v);
  const m = s?.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

export function leerDocumento(doc: unknown): ComprobanteFacturante {
  const d = (doc ?? {}) as { identifications?: { internalId?: unknown }; state?: { state?: unknown }; fiscalData?: Record<string, unknown>; accessData?: { pdfUrl?: unknown }; total?: unknown; comments?: unknown };
  const estadoTexto = typeof d.state?.state === "string" ? d.state.state.toUpperCase() : "";
  const fd = d.fiscalData ?? {};
  const numeroCompleto = texto(fd.fullNumber);
  const numero = typeof fd.number === "number" ? fd.number : Number(numeroCompleto?.match(/-(\d+)\s*$/)?.[1] ?? NaN);
  const prefijo = typeof fd.pos === "string" && /^\d+$/.test(fd.pos.trim()) ? Number(fd.pos) : Number(numeroCompleto?.match(/(\d+)\s*-\s*\d+\s*$/)?.[1] ?? NaN);
  const id = d.identifications?.internalId;
  const cae = texto(fd.nationalAuthorizationCode);
  const pdf = texto(d.accessData?.pdfUrl);
  return {
    idInterno: typeof id === "number" || (typeof id === "string" && id) ? String(id) : null,
    estado: estadoTexto === "AUTHORIZED" ? "AUTORIZADO" : estadoTexto === "REJECTED" ? "RECHAZADO" : "EN_PROCESO",
    numeroCompleto, numero: Number.isFinite(numero) ? numero : null, prefijo: Number.isFinite(prefijo) ? prefijo : null,
    cae: cae && cae !== "0" ? cae : null,
    caeVence: fechaDeFacturante(fd.nationalAuthorizationCodeExpires),
    pdfUrl: pdf?.startsWith("https://") ? pdf : null,
    total: typeof d.total === "number" ? d.total.toFixed(2) : null,
    observaciones: Array.isArray(d.comments) ? d.comments.map(c => typeof c === "string" ? c : JSON.stringify(c)).join(" · ").slice(0, 1000) || null : texto(d.comments),
  };
}

// ─── Operaciones ─────────────────────────────────────────────────────────────

/**
 * Emite un comprobante. Devuelve su estado (normalmente AUTORIZADO en el acto; algunos puntos de venta
 * responden EN_PROCESO y se consulta después). Lanza ErrorFacturante si es seguro que no se emitió y
 * ErrorEmisionIncierta si no se puede saber.
 */
export async function emitirComprobante(c: CredencialesFacturante, pedido: PedidoComprobante, fetchImpl: Fetch = fetch): Promise<ComprobanteFacturante> {
  const cuerpo = armarComprobante(pedido);
  await token(c, fetchImpl); // un fallo acá es seguro: todavía no se envió nada
  let res: { status: number; cuerpo: Sobre | null };
  try {
    res = await llamar(c, fetchImpl, "/ElectronicDocument", { method: "POST", body: JSON.stringify(cuerpo) }, TIEMPO_LIMITE_EMISION_MS);
  } catch (e) {
    if (e instanceof ErrorFacturante) throw e; // falló la renovación del token: no se emitió
    throw new ErrorEmisionIncierta(`Facturante no respondió a la emisión (${e instanceof Error ? e.name : "error de red"}): revisá en su panel si el comprobante ${pedido.codigoExterno} existe antes de reintentar`);
  }
  if (!exito(res.cuerpo)) {
    const codigos = codigosDe(res.cuerpo);
    if (!codigos.length && (res.status >= 500 || !res.cuerpo)) throw new ErrorEmisionIncierta(`${textoErrores(res.cuerpo, res.status)}. Revisá en el panel de Facturante si el comprobante ${pedido.codigoExterno} existe antes de reintentar`);
    // 100013: sin créditos; vale la pena reintentar cuando se carguen.
    throw new ErrorFacturante(textoErrores(res.cuerpo, res.status), codigos, codigos.includes(100013));
  }
  const doc = (res.cuerpo!.response as { documents?: unknown[] } | null)?.documents?.[0];
  if (!doc) throw new ErrorEmisionIncierta("Facturante respondió sin el comprobante: revisá su panel antes de reintentar");
  return leerDocumento(doc);
}

/** Estado actual de un comprobante por su id interno (solo lectura: nunca emite). */
export async function consultarComprobante(c: CredencialesFacturante, idInterno: string, fetchImpl: Fetch = fetch): Promise<ComprobanteFacturante> {
  if (!/^\d{1,20}$/.test(idInterno)) throw new ErrorFacturante("Id de comprobante inválido", [], false);
  let res: { status: number; cuerpo: Sobre | null };
  try {
    res = await llamar(c, fetchImpl, `/company/${c.companyId}/ElectronicDocument/${idInterno}`, { method: "GET" }, TIEMPO_LIMITE_MS);
  } catch (e) {
    if (e instanceof ErrorFacturante) throw e;
    throw new ErrorFacturante(`Facturante no respondió: ${e instanceof Error ? e.name : "error de red"}`, [], true);
  }
  if (!exito(res.cuerpo)) throw new ErrorFacturante(textoErrores(res.cuerpo, res.status), codigosDe(res.cuerpo), res.status >= 500);
  const r = res.cuerpo!.response as { documents?: unknown[] } | null;
  return leerDocumento(Array.isArray(r?.documents) ? r.documents[0] : r);
}

/** Prueba la conexión: autentica y lee el punto de venta. Devuelve los libros (letras) que puede emitir. */
export async function probarConexion(c: CredencialesFacturante, posId: number, fetchImpl: Fetch = fetch): Promise<{ libros: string[] }> {
  let res: { status: number; cuerpo: Sobre | null };
  try {
    await token(c, fetchImpl, true);
    res = await llamar(c, fetchImpl, `/Pos/${posId}`, { method: "GET" }, TIEMPO_LIMITE_MS);
  } catch (e) {
    if (e instanceof ErrorFacturante) throw e;
    throw new ErrorFacturante(`Facturante no respondió: ${e instanceof Error ? e.name : "error de red"}`, [], true);
  }
  if (!exito(res.cuerpo)) throw new ErrorFacturante(textoErrores(res.cuerpo, res.status), codigosDe(res.cuerpo), res.status >= 500);
  // La API real (verificado en producción el 2026-12-04) responde `response.pos[0].books` y cada libro trae
  // `type: { generalType: "Factura", type: "C", … }`. Se acepta también `response.books` por las dudas.
  type Libro = { type?: { generalType?: unknown; type?: unknown } | null; name?: unknown; description?: unknown } | null;
  const r = res.cuerpo!.response as { books?: Libro[]; pos?: { id?: unknown; books?: Libro[] }[] } | null;
  const pos = r?.pos?.find(p => Number(p.id) === posId) ?? r?.pos?.[0];
  const libros = pos?.books ?? r?.books ?? [];
  return {
    libros: libros.map(b => {
      const t = b?.type;
      if (t && typeof t.generalType === "string") return `${t.generalType} ${typeof t.type === "string" ? t.type : ""}`.trim();
      return String(b?.name ?? b?.description ?? JSON.stringify(b));
    }),
  };
}

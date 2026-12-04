import { test } from "node:test";
import assert from "node:assert/strict";
import { ErrorEmisionIncierta, ErrorFacturante, armarComprobante, consultarComprobante, emitirComprobante, fechaDeFacturante, olvidarTokens, probarConexion, type PedidoComprobante } from "../src/facturante.ts";

type Llamada = { url: string; init: RequestInit };
type Respuesta = { status: number; cuerpo: unknown } | Error;
/** fetch falso: /Token responde un token; el resto, la cola de respuestas en orden. */
function falso(respuestas: Respuesta[], llamadas: Llamada[] = [], tokens = ["tok-1", "tok-2"]) {
  let t = 0;
  return (async (url: string | URL | Request, init?: RequestInit) => {
    llamadas.push({ url: String(url), init: init ?? {} });
    if (String(url).endsWith("/Token")) return new Response(JSON.stringify({ communicationStatus: 200, response: { token: tokens[t++] ?? "tok-x" } }), { status: 200 });
    const r = respuestas.shift();
    if (!r) throw new Error("respuesta no prevista");
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.cuerpo), { status: r.status });
  }) as typeof fetch;
}
const cred = { ambiente: "PRUEBA" as const, usuario: "mailto:api@example.invalid", password: "secreto", companyId: 405384, subsidiaryId: 1 };
const pedido: PedidoComprobante = {
  clase: "FACTURA", posId: 9493, codigoExterno: "NN-F-1", fecha: "2099-12-03", receptor: null, condicionVenta: 6,
  items: [{ descripcion: "Semi", cantidad: 1, precioUnitario: "9000.00" }],
};
const autorizado = {
  communicationStatus: 201, errors: [],
  response: { documents: [{
    identifications: { internalId: 778899, externalId: "NN-F-1" }, state: { state: "AUTHORIZED" },
    fiscalData: { fullNumber: "FC 00002-00000011", number: 11, pos: "00002", nationalAuthorizationCode: "75123456789012", nationalAuthorizationCodeExpires: "13/12/2099" },
    accessData: { pdfUrl: "https://synctest.facturante.com/pdf/x" }, total: 9000, comments: ["Se usó la dirección del punto de venta"],
  }] },
};
type Doc = { header: Record<string, any>; items: Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any

test("Factura C a consumidor final anónimo: forma calibrada del pedido", () => {
  const [doc] = armarComprobante(pedido) as [Doc];
  assert.equal(doc.header.documentType, 4);
  assert.equal(doc.header.documentGeneralType, 1);
  // good, condición de venta y fechas van dentro de detail (afuera se ignoran).
  assert.equal(doc.header.detail.pos, 9493);
  assert.equal(doc.header.detail.good, 3);
  assert.deepEqual(doc.header.detail.sellCondition, [{ conditionType: 6, currency: "ARS", currencyValue: 1 }]);
  assert.deepEqual(doc.header.detail.dates.map((d: { dateType: number }) => d.dateType), [1, 2, 3, 4]);
  assert.equal(doc.header.detail.dates[0].dateTime, "2099-12-03T00:00:00");
  assert.deepEqual(doc.header.receiver, { countryId: 1, documentType: 6, documentNumber: "0", businessName: "CONSUMIDOR FINAL", taxTreatment: 4 });
  assert.deepEqual(doc.header.identification, [{ externalSoftwareId: 12, code: "NN-F-1", primary: true }]);
  assert.equal(doc.header.fiscalAssociations, undefined);
  assert.deepEqual(doc.items[0]!.price, { unitPrice: 9000, priceType: 2 });
  assert.equal(doc.items[0]!.vat, 3);
});

test("receptor identificado y nota de crédito asociada", () => {
  const [doc] = armarComprobante({ ...pedido, clase: "NOTA_CREDITO", receptor: { tipoDocumento: "DNI", documento: "30.123.456", nombre: "Pérez, Marta", email: "m@example.invalid" }, asociada: { posId: 9493, prefijo: 2, numero: 11, cuit: "20123456786", fecha: "2099-12-01" } }) as [Doc];
  assert.equal(doc.header.documentGeneralType, 2);
  assert.equal(doc.header.documentType, 4);
  assert.deepEqual(doc.header.receiver, { countryId: 1, documentType: 5, documentNumber: "30123456", businessName: "Pérez, Marta", taxTreatment: 4, mails: [{ mail: "m@example.invalid", favorite: true }] });
  assert.deepEqual(doc.header.fiscalAssociations, [{ pos: 9493, posPrefix: 2, generalDocumentType: 1, documentType: 4, number: 11, cuit: "20123456786", date: "2099-12-01T00:00:00" }]);
});

test("emisión autorizada: token, cabeceras y lectura del comprobante", async () => {
  olvidarTokens();
  const llamadas: Llamada[] = [];
  const r = await emitirComprobante(cred, pedido, falso([{ status: 200, cuerpo: autorizado }], llamadas));
  assert.deepEqual(r, {
    idInterno: "778899", estado: "AUTORIZADO", numeroCompleto: "FC 00002-00000011", numero: 11, prefijo: 2, cae: "75123456789012",
    caeVence: "2099-12-13", pdfUrl: "https://synctest.facturante.com/pdf/x", total: "9000.00", observaciones: "Se usó la dirección del punto de venta",
  });
  const token = JSON.parse(String(llamadas[0]!.init.body));
  assert.deepEqual(token, { Username: "api@example.invalid", Password: "secreto", CountryId: 1 }, "sin mailto: y en PascalCase");
  assert.equal(llamadas[1]!.url, "https://synctest.facturante.com/ElectronicDocument");
  const h = llamadas[1]!.init.headers as Record<string, string>;
  assert.equal(h.Authorization, "Bearer tok-1");
  assert.equal(h.CompanyId, "405384");
  assert.equal(h.SubsidiaryId, "1");
});

test("éxito por communicationStatus, no por HTTP: un 200 con error de negocio no se emitió", async () => {
  olvidarTokens();
  await assert.rejects(
    emitirComprobante(cred, pedido, falso([{ status: 200, cuerpo: { communicationStatus: 400, communicationMsg: "Error", errors: [{ code: 10035, message: "Para Documentos del Tipo 4 el VAT debe ser 3" }] } }])),
    (e: unknown) => e instanceof ErrorFacturante && e.codigos.includes(10035) && !e.reintentable && /\[10035\]/.test(e.message),
  );
  // Sin créditos (100013): no se emitió, pero vale la pena reintentar.
  await assert.rejects(
    emitirComprobante(cred, pedido, falso([{ status: 400, cuerpo: { communicationStatus: 400, errors: [{ code: 100013, message: "Sin créditos" }] } }])),
    (e: unknown) => e instanceof ErrorFacturante && e.reintentable,
  );
});

test("timeout, red o 5xx sin detalle: emisión incierta (nunca se reintenta sola)", async () => {
  olvidarTokens();
  await assert.rejects(emitirComprobante(cred, pedido, falso([new DOMException("tiempo", "TimeoutError")])), ErrorEmisionIncierta);
  await assert.rejects(emitirComprobante(cred, pedido, falso([{ status: 502, cuerpo: null }])), ErrorEmisionIncierta);
});

test("un 401 renueva el token y repite una sola vez", async () => {
  olvidarTokens();
  const llamadas: Llamada[] = [];
  await emitirComprobante(cred, pedido, falso([{ status: 401, cuerpo: { communicationStatus: 401 } }, { status: 200, cuerpo: autorizado }], llamadas));
  assert.deepEqual(llamadas.map(l => l.url.split("/").pop()), ["Token", "ElectronicDocument", "Token", "ElectronicDocument"]);
  assert.equal((llamadas[3]!.init.headers as Record<string, string>).Authorization, "Bearer tok-2");
});

test("token inválido: error seguro, sin enviar el comprobante", async () => {
  olvidarTokens();
  const llamadas: Llamada[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    llamadas.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ communicationStatus: 400, errors: [{ code: 400, message: "Username or Password incorrect" }] }), { status: 400 });
  }) as typeof fetch;
  await assert.rejects(emitirComprobante(cred, pedido, f), (e: unknown) => e instanceof ErrorFacturante && !/secreto/.test(e.message));
  assert.equal(llamadas.length, 1);
});

test("consulta por id interno y prueba de conexión", async () => {
  olvidarTokens();
  const llamadas: Llamada[] = [];
  const r = await consultarComprobante(cred, "778899", falso([{ status: 200, cuerpo: autorizado }], llamadas));
  assert.equal(r.estado, "AUTORIZADO");
  assert.equal(llamadas.at(-1)!.url, "https://synctest.facturante.com/company/405384/ElectronicDocument/778899");
  await assert.rejects(consultarComprobante(cred, "../x", falso([])), ErrorFacturante);
  const p = await probarConexion(cred, 9493, falso([{ status: 200, cuerpo: { communicationStatus: 200, response: { books: [{ name: "Factura C" }, { name: "Nota de Crédito C" }] } } }]));
  assert.deepEqual(p.libros, ["Factura C", "Nota de Crédito C"]);
  // Forma real de GET /Pos/{id} (producción, 2026-12-04): response.pos[] con books[].type.
  const real = { communicationStatus: 200, response: { pos: [{ id: 13564, prefix: "00006", subsidiary: { id: 11084 }, books: [
    { type: { generalType: "Factura", type: "C", generalTypeInitial: "FC", generalTypeId: 1, typeId: 4 }, lastNumber: 109 },
    { type: { generalType: "Nota de Crédito", type: "C", generalTypeInitial: "NCC", generalTypeId: 2, typeId: 4 }, lastNumber: 0 },
    { type: { generalType: "Proforma", type: "X", generalTypeInitial: "PX", generalTypeId: 5, typeId: 11 }, lastNumber: 0 },
  ] }] } };
  const q = await probarConexion(cred, 13564, falso([{ status: 200, cuerpo: real }]));
  assert.deepEqual(q.libros, ["Factura C", "Nota de Crédito C", "Proforma X"]);
});

test("fechas de Facturante (dd/mm/yyyy) a ISO", () => {
  assert.equal(fechaDeFacturante("13/12/2099"), "2099-12-13");
  assert.equal(fechaDeFacturante("2099-12-13T00:00:00"), "2099-12-13");
  assert.equal(fechaDeFacturante(""), null);
});

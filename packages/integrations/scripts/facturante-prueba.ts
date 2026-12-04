/**
 * Prueba real contra Facturante Testing (synctest): prueba la conexión y emite una Factura C de $1 a consumidor
 * final. Solo ambiente de prueba. Las credenciales se leen de variables de entorno, nunca de la línea de comandos:
 *
 *   FACTURANTE_USUARIO, FACTURANTE_PASSWORD, FACTURANTE_COMPANY_ID, FACTURANTE_SUBSIDIARY_ID, FACTURANTE_POS_ID
 *
 *   npm run facturante:prueba -w @nailnet/integrations
 */
import { randomUUID } from "node:crypto";
import { emitirComprobante, probarConexion, type CredencialesFacturante } from "../src/facturante.ts";

const leer = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Falta ${k}`); return v; };
const cred: CredencialesFacturante = {
  ambiente: "PRUEBA", usuario: leer("FACTURANTE_USUARIO"), password: leer("FACTURANTE_PASSWORD"),
  companyId: Number(leer("FACTURANTE_COMPANY_ID")), subsidiaryId: Number(leer("FACTURANTE_SUBSIDIARY_ID")),
};
const posId = Number(leer("FACTURANTE_POS_ID"));

const { libros } = await probarConexion(cred, posId);
console.log("Conexión correcta. Libros del punto de venta:", libros.join(", ") || "(sin informar)");
const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
const r = await emitirComprobante(cred, {
  clase: "FACTURA", posId, codigoExterno: `NN-PRUEBA-${randomUUID()}`, fecha: hoy, receptor: null, condicionVenta: 6,
  items: [{ descripcion: "Prueba de integración NailNet", cantidad: 1, precioUnitario: "1.00" }],
});
console.log(JSON.stringify({ estado: r.estado, numero: r.numeroCompleto, cae: r.cae, caeVence: r.caeVence, pdf: r.pdfUrl, observaciones: r.observaciones }, null, 2));

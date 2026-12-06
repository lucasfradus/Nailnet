import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { hashToken } from "@nailnet/domain/credenciales";
import { llaveroDesde } from "@nailnet/domain/secretos";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { guardarConfiguracionFiscal, guardarCredencial, vincularMercadoPago } from "../src/configuracion.ts";
import { comprobantesDeVenta, emitirComprobante, facturarVenta, type Facturador } from "../src/facturacion.ts";
import { consultarCompraGiftCard, iniciarCompraGiftCard, verificarPagoCompra } from "../src/gift-cards-online.ts";
import { procesarPagoMercadoPago, type PagoExterno, type PasarelaMercadoPago } from "../src/pagos.ts";
import { ACTOR_SISTEMA, anularVenta } from "../src/ventas.ts";
import { listarIncidencias } from "../src/incidencias.ts";
import { crearFixture } from "../prisma/fixture.ts";

const ahora = new Date("2099-10-01T12:00:00Z");
const mas = (min: number) => new Date(ahora.getTime() + min * 60_000);
const llavero = llaveroDesde(`v1:${randomBytes(32).toString("base64")}`, "v1");
// Cuenta e ids propios: la cuenta y el id externo de un pago son únicos en toda la base (otros tests usan los suyos).
const CUENTA = "555000777";
const ACCESS = `TEST-${"b".repeat(30)}`;
let siguienteId = 61_000_000 + Math.floor(Math.random() * 1_000_000) * 10;

test("gift cards compradas online con Mercado Pago (doc 35, etapa 2)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!.id;
    const servicio = async (nombre: string, online: boolean) => {
      const id = (await guardarServicio(db, M, O, { categoriaId: cat, nombre, duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "PORCENTAJE", valor: "30" }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
      await guardarServicioSede(db, M, O, centro, id, { habilitado: true, precio: "30000", duracionMinutos: null, sena: null, reservableOnline: online });
      return id;
    };
    const semi = await servicio("Semi", true), soloLocal = await servicio("Solo en el local", false);

    const preferencias: Parameters<PasarelaMercadoPago["crearPreferencia"]>[1][] = [];
    const pagos = new Map<string, PagoExterno>();
    const pasarela: PasarelaMercadoPago = {
      crearPreferencia: async (_t, p) => { preferencias.push(p); return { id: `pref-${preferencias.length}`, url: `https://sandbox.mercadopago.com.ar/checkout?pref=${preferencias.length}` }; },
      obtenerPago: async (_t, id) => { const p = pagos.get(id); if (!p) throw new Error("pago inexistente"); return p; },
    };
    const urls = { urlApi: "https://api.example", urlPortal: "https://portal.example" };
    const comprar = (extra: Partial<Parameters<typeof iniciarCompraGiftCard>[2]> = {}) => iniciarCompraGiftCard(db, pasarela, {
      sedeId: centro, servicioIds: [semi], comprador: { nombre: "Marta", email: "marta@example.invalid" }, destinatario: { nombre: "Lucía", email: null }, mensaje: "¡Feliz cumple!", ip: null, ...urls, ...extra,
    }, ahora, llavero);
    const compraDe = (token: string) => db.compraGiftCard.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } });
    const pagar = async (token: string, extra: Partial<PagoExterno> = {}, cuando = mas(2)) => {
      const id = String(++siguienteId);
      const checkout = await db.checkoutPago.findFirstOrThrow({ where: { compraGiftCardId: (await compraDe(token)).id } });
      pagos.set(id, { id, status: "approved", statusDetail: "accredited", monto: "30000.00", moneda: "ARS", referenciaExterna: checkout.id, cobradorId: CUENTA, aprobadoEn: cuando, ...extra });
      return { id, r: await procesarPagoMercadoPago(db, pasarela, { sedeId: centro, ambiente: "PRUEBA", pagoId: id }, cuando, llavero) };
    };

    await t.test("sin cuenta de Mercado Pago no se vende online", async () => {
      await assert.rejects(comprar(), (e: unknown) => e instanceof DatosInvalidos && /no vende gift cards online/.test(e.message));
      await vincularMercadoPago(db, M, O, centro, "PRUEBA", { cuentaId: CUENTA, publicKey: "TEST-public-key-123", accessToken: ACCESS, refreshToken: "TG-refresh", expiraEn: new Date(ahora.getTime() + 180 * 86_400_000) }, llavero);
    });

    let token = "";
    await t.test("iniciar: precio de lista, link de pago y retorno al portal", async () => {
      await assert.rejects(comprar({ servicioIds: [soloLocal] }), /ya no se ofrece online/);
      await assert.rejects(comprar({ comprador: { nombre: "Marta", email: "no-es-email" } }), /email es inválido/);
      const r = await comprar();
      assert.match(r.url, /^https:\/\/sandbox\.mercadopago/);
      const p = preferencias.at(-1)!;
      assert.deepEqual([p.monto, p.urlRetorno, p.urlNotificacion], ["30000.00", "https://portal.example/?giftcard=retorno", `https://api.example/api/webhooks/mercadopago/${centro}`]);
      assert.match(p.titulo, /^Gift card · Semi/);
      assert.equal((await consultarCompraGiftCard(db, r.token)).estado, "PENDIENTE");
      token = r.token;
    });

    let externoAprobado = "";
    await t.test("aprobado: venta de sistema cobrada por Mercado Pago, tarjeta emitida y código en el portal", async () => {
      const { id, r } = await pagar(token);
      assert.equal(r.resultado, "APROBADO");
      externoAprobado = id;
      const c = await consultarCompraGiftCard(db, token);
      assert.equal(c.estado, "PAGADA");
      assert.match(c.codigo ?? "", /^SIC-/);
      assert.equal(c.email, "marta@example.invalid", "sin email del destinatario, el código le llega a quien la compró");
      const g = await db.giftCard.findFirstOrThrow({ where: { codigo: c.codigo! }, include: { venta: { include: { cobros: true, items: true } } } });
      assert.deepEqual([g.sedeId, g.destinatarioNombre, g.destinatarioEmail], [centro, "Lucía", "marta@example.invalid"]);
      assert.deepEqual([g.venta.estado, g.venta.registradoPorId, g.venta.total.toFixed(2), g.venta.reservaId], ["COMPLETADA", ACTOR_SISTEMA, "30000.00", null]);
      assert.deepEqual(g.venta.cobros.map(x => [x.medio, x.monto.toFixed(2), x.cajaId]), [["MERCADO_PAGO", "30000.00", null]]);
      assert.equal(g.venta.items[0]!.tipo, "GIFT_CARD");
      assert.ok(await db.job.findUnique({ where: { clave: `email.gift_card:${g.id}` } }), "email encolado");
    });

    await t.test("idempotente; otro pago aprobado de la misma compra queda a devolver", async () => {
      const otra = await procesarPagoMercadoPago(db, pasarela, { sedeId: centro, ambiente: "PRUEBA", pagoId: externoAprobado }, mas(3), llavero);
      assert.equal(otra.resultado, "SIN_CAMBIOS");
      const { r } = await pagar(token);
      assert.deepEqual([r.resultado, r.motivo], ["A_DEVOLVER", "la compra ya estaba pagada"]);
      assert.equal(await db.giftCard.count({ where: { venta: { claveIdempotencia: `gift-online-${(await compraDe(token)).id}` } } }), 1, "una sola tarjeta");
    });

    await t.test("monto distinto: a devolver; pago tardío: se emite igual", async () => {
      const r1 = await comprar();
      assert.equal((await pagar(r1.token, { monto: "100.00" })).r.resultado, "A_DEVOLVER");
      assert.equal((await consultarCompraGiftCard(db, r1.token)).estado, "PENDIENTE");
      const r2 = await comprar();
      assert.equal((await pagar(r2.token, {}, mas(120))).r.resultado, "APROBADO", "el link venció a los 30 minutos, pero el dinero entró");
      assert.equal((await consultarCompraGiftCard(db, r2.token)).estado, "PAGADA");
    });

    await t.test("retorno del portal y token inválido", async () => {
      const r = await comprar();
      await verificarPagoCompra(db, r.token, "555");
      assert.ok(await db.job.findFirst({ where: { clave: { endsWith: `:555:retorno-gift:${(await compraDe(r.token)).id}` } } }));
      await assert.rejects(consultarCompraGiftCard(db, "x".repeat(43)), AccesoDenegado);
      await assert.rejects(verificarPagoCompra(db, r.token, "abc"), DatosInvalidos);
    });

    await t.test("facturada y devuelta por Mercado Pago: factura a quien la compró y nota de crédito automática (doc 36)", async () => {
      await guardarConfiguracionFiscal(db, M, O, centro, "PRUEBA", { cuit: "20123456786", razonSocial: "Sicurella SRL", puntoVenta: 2 });
      await guardarCredencial(db, M, O, centro, "FACTURANTE", "PRUEBA", { companyId: "1", subsidiaryId: "1", posId: "9493", usuario: "api@example.invalid", password: "secreto-123" }, llavero);
      const facturador: Facturador = {
        emitir: async (_c, p) => ({ idInterno: "1", estado: "AUTORIZADO", numero: p.clase === "FACTURA" ? 5 : 1, prefijo: 2, numeroCompleto: "X", cae: "75123456789012", caeVence: "2099-12-13", pdfUrl: null, observaciones: null }),
        consultar: async () => { throw new Error("no se usa"); },
      };
      const r = await comprar();
      const { id } = await pagar(r.token);
      const ventaId = (await db.giftCard.findFirstOrThrow({ where: { compraOnline: { tokenHash: hashToken(r.token) } } })).ventaId;
      const [f] = await db.comprobanteFiscal.findMany({ where: { ventaId } });
      assert.deepEqual([f!.clase, f!.origen, f!.receptorEmail], ["FACTURA", "AUTOMATICO", "marta@example.invalid"], "la factura le llega a quien la compró");
      await emitirComprobante(db, facturador, { comprobanteId: f!.id }, llavero);
      assert.ok(await db.job.findUnique({ where: { clave: `email.comprobante:${f!.id}:auto` } }));

      // Mercado Pago informa la devolución: nota de crédito asociada; repetir el aviso no crea otra.
      const devolver = async (status: string) => { pagos.set(id, { ...pagos.get(id)!, status }); return procesarPagoMercadoPago(db, pasarela, { sedeId: centro, ambiente: "PRUEBA", pagoId: id }, mas(10), llavero); };
      assert.equal((await devolver("refunded")).resultado, "REEMBOLSADO");
      assert.equal((await devolver("charged_back")).resultado, "SIN_CAMBIOS");
      const notas = await db.comprobanteFiscal.findMany({ where: { ventaId, clase: "NOTA_CREDITO" } });
      assert.deepEqual(notas.map(n => [n.asociadoId, n.origen, n.monto.toFixed(2)]), [[f!.id, "ANULACION", "30000.00"]]);
      const c = await comprobantesDeVenta(db, M, O, ventaId);
      assert.deepEqual([c.devuelta, c.puede.facturar, c.emailCliente], [true, false, "marta@example.invalid"]);
      await assert.rejects(facturarVenta(db, M, O, ventaId), /devolvió esta compra/);
      assert.equal((await db.giftCard.findFirstOrThrow({ where: { ventaId } })).anuladaEn, null, "la tarjeta la resuelve una persona");

      // Incidencias: la tarjeta vigente con el pago devuelto aparece; los pagos a devolver de gift cards también.
      const pagoDevuelto = await db.pago.findFirstOrThrow({ where: { externoId: id } });
      const deGift = async () => (await listarIncidencias(db, M, O, { fuente: "PAGO" })).incidencias.filter(i => i.pago?.giftCard);
      const antes = await deGift();
      const inc = antes.find(i => i.id === pagoDevuelto.id);
      assert.equal(inc?.tipo, "PAGO_GIFT_CARD_DEVUELTA");
      assert.deepEqual([inc!.pago!.giftCard!.ventaId, inc!.pago!.reservaId, inc!.sedeId], [ventaId, null, centro]);
      assert.ok(antes.some(i => i.tipo === "PAGO_A_DEVOLVER" && i.detalle === "la compra ya estaba pagada"));
      // Anular la venta anula la tarjeta: la incidencia se cierra sola (la nota de crédito ya existía, no se duplica).
      await anularVenta(db, M, O, ventaId, { motivo: "Gift card devuelta en Mercado Pago", reponerStock: false });
      assert.ok(!(await deGift()).some(i => i.id === pagoDevuelto.id));
      assert.equal(await db.comprobanteFiscal.count({ where: { ventaId, clase: "NOTA_CREDITO" } }), 1);

      // Devuelta antes de emitirse: la factura se descarta.
      const r2 = await comprar();
      const p2 = await pagar(r2.token);
      const venta2 = (await db.giftCard.findFirstOrThrow({ where: { compraOnline: { tokenHash: hashToken(r2.token) } } })).ventaId;
      pagos.set(p2.id, { ...pagos.get(p2.id)!, status: "refunded" });
      await procesarPagoMercadoPago(db, pasarela, { sedeId: centro, ambiente: "PRUEBA", pagoId: p2.id }, mas(10), llavero);
      const [f2] = await db.comprobanteFiscal.findMany({ where: { ventaId: venta2 } });
      assert.deepEqual([f2!.estado, f2!.error], ["DESCARTADO", "Gift card devuelta antes de emitirse"]);
    });
  } finally {
    await db.$disconnect();
  }
});

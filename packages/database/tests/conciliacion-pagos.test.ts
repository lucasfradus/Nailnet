import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { hashToken } from "@nailnet/domain/credenciales";
import { llaveroDesde } from "@nailnet/domain/secretos";
import { createDatabase } from "../src/client.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { vincularMercadoPago } from "../src/configuracion.ts";
import { iniciarCompraGiftCard } from "../src/gift-cards-online.ts";
import { conciliarPagos, procesarPagoMercadoPago, type PagoExterno, type PasarelaMercadoPago } from "../src/pagos.ts";
import { crearFixture } from "../prisma/fixture.ts";

const ahora = new Date("2099-11-01T12:00:00Z");
const mas = (min: number) => new Date(ahora.getTime() + min * 60_000);
const llavero = llaveroDesde(`v1:${randomBytes(32).toString("base64")}`, "v1");
// Cuenta e ids propios: la cuenta y el id externo de un pago son únicos en toda la base (otros tests usan los suyos).
const CUENTA = "555000888";
let siguienteId = 71_000_000 + Math.floor(Math.random() * 1_000_000) * 10;

/**
 * La base es compartida con otros tests: la conciliación también ve sus checkouts (y no puede descifrar
 * sus credenciales). Por eso se mira solo lo propio: los trabajos de nuestros pagos y las búsquedas de
 * nuestros checkouts.
 */
test("conciliación de pagos de Mercado Pago (doc 23)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "PORCENTAJE", valor: "30" }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, precio: "30000", duracionMinutos: null, sena: null, reservableOnline: true });
    await vincularMercadoPago(db, M, O, centro, "PRUEBA", { cuentaId: CUENTA, publicKey: "TEST-public-key-123", accessToken: `TEST-${"c".repeat(30)}`, refreshToken: "TG-refresh", expiraEn: new Date(ahora.getTime() + 180 * 86_400_000) }, llavero);

    const pagos = new Map<string, PagoExterno>();
    const porReferencia = new Map<string, string[]>();
    const buscados: string[] = [];
    const pasarela: PasarelaMercadoPago = {
      crearPreferencia: async (_t, p) => ({ id: `pref-${p.referenciaExterna}`, url: "https://www.mercadopago.com.ar/checkout" }),
      obtenerPago: async (_t, id) => { const p = pagos.get(id); if (!p) throw new Error("pago inexistente"); return p; },
      buscarPagos: async (_t, ref) => { buscados.push(ref); return porReferencia.get(ref) ?? []; },
    };
    /** Compra con checkout y link creados (el checkout nace con la hora real de la base, muy anterior a `ahora`). */
    const comprar = async () => {
      const r = await iniciarCompraGiftCard(db, pasarela, { sedeId: centro, servicioIds: [semi], comprador: { nombre: "Marta", email: "marta@example.invalid" }, destinatario: { nombre: null, email: null }, mensaje: null, ip: null, urlApi: "https://api.example", urlPortal: "https://portal.example" }, ahora, llavero);
      const compra = await db.compraGiftCard.findUniqueOrThrow({ where: { tokenHash: hashToken(r.token) } });
      return { compra, checkout: await db.checkoutPago.findFirstOrThrow({ where: { compraGiftCardId: compra.id } }) };
    };
    /** Pago que Mercado Pago tiene registrado para el checkout, sin que haya llegado aviso. */
    const enMercadoPago = (checkoutId: string, extra: Partial<PagoExterno> = {}) => {
      const id = String(++siguienteId);
      pagos.set(id, { id, status: "approved", statusDetail: "accredited", monto: "30000.00", moneda: "ARS", referenciaExterna: checkoutId, cobradorId: CUENTA, aprobadoEn: mas(5), ...extra });
      porReferencia.set(checkoutId, [...porReferencia.get(checkoutId) ?? [], id]);
      return id;
    };
    const trabajos = (pagoId: string) => db.job.findMany({ where: { tipo: "pagos.mercadopago", clave: `mp:PRUEBA:${pagoId}:conciliacion` } });

    const { compra, checkout } = await comprar();

    await t.test("sin búsqueda en la pasarela no concilia", async () => {
      const sinBuscar: PasarelaMercadoPago = { crearPreferencia: pasarela.crearPreferencia, obtenerPago: pasarela.obtenerPago };
      assert.deepEqual(await conciliarPagos(db, sinBuscar, mas(10), llavero), { revisados: 0, encolados: 0, fallas: 0, sedesSinCuenta: 0 });
    });

    await t.test("un checkout recién creado espera al webhook", async () => {
      buscados.length = 0;
      // Con la hora real, el checkout tiene segundos: todavía no se busca.
      await conciliarPagos(db, pasarela, new Date(), llavero);
      assert.ok(!buscados.includes(checkout.id));
    });

    let aprobado = "";
    await t.test("pago aprobado sin aviso: se encola la consulta una sola vez y se aplica", async () => {
      aprobado = enMercadoPago(checkout.id);
      buscados.length = 0;
      const r = await conciliarPagos(db, pasarela, mas(10), llavero);
      assert.ok(buscados.includes(checkout.id));
      assert.ok(r.encolados >= 1);
      // Otras sedes de la base compartida no frenan la vuelta (sus credenciales no se descifran con este llavero).
      assert.equal((await trabajos(aprobado)).length, 1);
      await conciliarPagos(db, pasarela, mas(20), llavero);
      assert.equal((await trabajos(aprobado)).length, 1, "la clave deduplica entre vueltas");

      const job = (await trabajos(aprobado))[0]!;
      const aplicado = await procesarPagoMercadoPago(db, pasarela, job.payload, mas(20), llavero);
      assert.equal(aplicado.resultado, "APROBADO");
      assert.equal((await db.compraGiftCard.findUniqueOrThrow({ where: { id: compra.id } })).estado, "PAGADA");
    });

    await t.test("con el pago aplicado, el checkout ya no se busca", async () => {
      buscados.length = 0;
      await conciliarPagos(db, pasarela, mas(30), llavero);
      assert.ok(!buscados.includes(checkout.id));
    });

    await t.test("un pago rechazado no se vuelve a consultar; uno nuevo del mismo checkout sí", async () => {
      const otra = await comprar();
      const rechazado = enMercadoPago(otra.checkout.id, { status: "rejected", statusDetail: "cc_rejected_other_reason", aprobadoEn: null });
      assert.equal((await procesarPagoMercadoPago(db, pasarela, { sedeId: centro, ambiente: "PRUEBA", pagoId: rechazado }, mas(6), llavero)).resultado, "RECHAZADO");
      const reintento = enMercadoPago(otra.checkout.id);
      await conciliarPagos(db, pasarela, mas(10), llavero);
      assert.equal((await trabajos(rechazado)).length, 0);
      assert.equal((await trabajos(reintento)).length, 1);
    });

    await t.test("un link vencido hace más de 3 horas ya no se mira", async () => {
      const vieja = await comprar();
      buscados.length = 0;
      // El link vence a los 30 minutos de `ahora`: 4 horas después queda fuera de la ventana.
      await conciliarPagos(db, pasarela, mas(30 + 4 * 60), llavero);
      assert.ok(!buscados.includes(vieja.checkout.id));
      await conciliarPagos(db, pasarela, mas(30 + 2 * 60), llavero);
      assert.ok(buscados.includes(vieja.checkout.id));
    });
  } finally {
    await db.$disconnect();
  }
});

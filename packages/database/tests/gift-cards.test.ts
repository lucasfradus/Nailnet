import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { aUtc } from "@nailnet/domain/agenda";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { guardarReglaComision } from "../src/comisiones.ts";
import { buscarGiftCard, listarGiftCards } from "../src/gift-cards.ts";
import { guardarMediosPago, listarMediosPago } from "../src/medios-pago.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { anularVenta, cambiarPrecioVenta, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");

test("gift cards: venta en caja, código, canje de a un servicio y anulación (doc 35)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const nuevoServicio = async (nombre: string) => (await guardarServicio(db, M, O, { categoriaId: nails, nombre, duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    const semi = await nuevoServicio("Semi"), kapping = await nuevoServicio("Kapping"), sinPrecio = await nuevoServicio("Sin precio");
    // Efectivo −10 % con redondeo a $100 hacia abajo; Kapping tiene precio fijo en efectivo.
    const medios = (await listarMediosPago(db, M, O, centro)).medios;
    await guardarMediosPago(db, M, O, centro, { medios: medios.map((m, i) => ({ id: m.id, nombre: m.nombre, ajuste: m.tipo === "EFECTIVO" ? "-10" : "0", habilitado: m.habilitado, orden: i + 1 })), redondeo: { paso: "100", sentido: "ABAJO" } });
    const efectivo = medios.find(m => m.tipo === "EFECTIVO")!.id;
    const sinSena = { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true };
    await guardarServicioSede(db, M, O, centro, semi, { ...sinSena, precio: "15500" });
    await guardarServicioSede(db, M, O, centro, kapping, { ...sinSena, precio: "10000", preciosMedio: [{ medioPagoId: efectivo, precio: "8000" }] });
    await guardarServicioSede(db, M, O, centro, sinPrecio, { ...sinSena, habilitado: false, precio: null });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "09:00-20:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [semi, kapping] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "09:00-18:00" }));
    await guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${semi}`, porcentaje: "30" });

    const turno = async (hhmm: string, servicioId = semi) => {
      const { reservaId } = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteProvisional: "Lucía", items: [{ servicioId, profesionalId: ana }], inicio: en(hhmm) }, ahora);
      await marcarAtendida(db, R, O, reservaId, en(hhmm));
      const item = await db.reservaItem.findFirstOrThrow({ where: { reservaId }, select: { id: true } });
      return { reservaId, reservaItemId: item.id };
    };
    const vender = (servicioIds: string[], extra: { medioPrecio?: string | null; monto?: string | null; email?: string | null } = {}) => registrarVenta(db, R, O, {
      sedeId: centro, productos: [], medioPrecio: extra.medioPrecio ?? null, claveIdempotencia: randomUUID(),
      giftCard: { servicioIds, comprador: "Marta", destinatario: "Lucía", email: extra.email === undefined ? "lucia@example.invalid" : extra.email, mensaje: "¡Feliz cumple!" },
      cobros: extra.monto ? [{ medio: "TARJETA_DEBITO", monto: extra.monto }] : [],
    });
    const cobrarConCanje = (t: { reservaId: string; reservaItemId: string }, giftCardItemId: string, servicioId = semi) => registrarVenta(db, R, O, {
      sedeId: centro, reservaId: t.reservaId, productos: [], cobros: [], claveIdempotencia: randomUUID(),
      servicios: [{ servicioId, profesionalId: ana, reservaItemId: t.reservaItemId, giftCardItemId }],
    });
    const tarjeta = (ventaId: string) => db.giftCard.findFirstOrThrow({ where: { ventaId }, include: { items: { orderBy: { posicion: "asc" } } } });

    let g1 = "", itemSemi = "", itemKapping = "";
    await t.test("vender: cuesta lo que sus servicios, emite un código al portador y encola el email", async () => {
      const v = await vender([semi, kapping], { monto: "25500" });
      assert.equal(v.estado, "COMPLETADA");
      const [item] = await db.ventaItem.findMany({ where: { ventaId: v.id } });
      assert.deepEqual([item!.tipo, item!.subtotal.toFixed(2), item!.servicioId, item!.descripcion], ["GIFT_CARD", "25500.00", null, "Gift card · Semi + Kapping"]);
      const g = await tarjeta(v.id);
      assert.match(g.codigo, /^SIC-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      assert.deepEqual(g.items.map(i => [i.servicioNombre, i.precio.toFixed(2), i.canjeadoEn]), [["Semi", "15500.00", null], ["Kapping", "10000.00", null]]);
      const meses = (g.venceEn.getUTCFullYear() - g.emitidaEn.getUTCFullYear()) * 12 + g.venceEn.getUTCMonth() - g.emitidaEn.getUTCMonth();
      assert.equal(meses, 6, "vence a los 6 meses");
      assert.ok(await db.job.findUnique({ where: { clave: `email.gift_card:${g.id}` } }), "email encolado");
      g1 = g.codigo; itemSemi = g.items[0]!.id; itemKapping = g.items[1]!.id;
    });

    await t.test("vender: con el precio del medio y validaciones", async () => {
      // Efectivo: Semi 15.500 −10 % = 13.950 → 13.900; Kapping, precio fijo 8.000.
      const v = await vender([semi, kapping], { medioPrecio: efectivo, monto: "21900", email: null });
      const g = await tarjeta(v.id);
      assert.deepEqual(g.items.map(i => i.precio.toFixed(2)), ["13900.00", "8000.00"]);
      assert.equal(await db.job.count({ where: { clave: `email.gift_card:${g.id}` } }), 0, "sin email no se encola");
      await assert.rejects(vender([sinPrecio], { monto: "1" }), /no está habilitado en la sede/);
      await assert.rejects(vender([]), /al menos un servicio/);
      await assert.rejects(registrarVenta(db, R, O, { sedeId: centro, productos: [], cobros: [], claveIdempotencia: randomUUID(), giftCard: { servicioIds: [semi], comprador: "  " } }), /quién compra/);
      await assert.rejects(registrarVenta(db, a.profesional.id, O, { sedeId: centro, productos: [], cobros: [], claveIdempotencia: randomUUID(), giftCard: { servicioIds: [semi], comprador: "X" } }));
    });

    await t.test("buscar: tolera cómo se tipea y avisa si no se puede usar en la sede", async () => {
      const r = await buscarGiftCard(db, R, O, centro, g1.toLowerCase().replace(/-/g, " ").replace("sic ", ""));
      assert.deepEqual([r.codigo, r.estado, r.problema, r.items.length], [g1, "VIGENTE", null, 2]);
      const otra = await buscarGiftCard(db, M, O, a.norte.id, g1);
      assert.match(otra.problema ?? "", /solo se canjea donde se compró/);
      await assert.rejects(buscarGiftCard(db, R, O, centro, "SIC-AAAA-AAAA"), /No encontramos/);
      await assert.rejects(buscarGiftCard(db, R, O, centro, "123"), DatosInvalidos);
      assert.ok((await listarGiftCards(db, R, O, centro)).some(x => x.codigo === g1));
    });

    let ventaCanje = "";
    await t.test("canjear: se cobra 0, la profesional cobra su comisión y el servicio queda usado", async () => {
      const t1 = await turno("10:00");
      await assert.rejects(cobrarConCanje(t1, itemKapping), /no incluye «Semi»/);
      const v = await cobrarConCanje(t1, itemSemi);
      assert.equal(v.estado, "COMPLETADA", "no queda nada por cobrar");
      const [item] = await db.ventaItem.findMany({ where: { ventaId: v.id } });
      assert.deepEqual([item!.precioUnitario.toFixed(2), item!.bonificado, item!.comisionPct?.toFixed(2), item!.precioEfectivo?.toFixed(2)], ["0.00", false, "30.00", "13900.00"]);
      const usado = await db.giftCardItem.findUniqueOrThrow({ where: { id: itemSemi } });
      assert.ok(usado.canjeadoEn && usado.ventaItemId === item!.id);
      // Mismo servicio en otro cobro: ya se usó.
      await assert.rejects(cobrarConCanje(await turno("11:00"), itemSemi), /ya se canjeó/);
      assert.equal((await buscarGiftCard(db, R, O, centro, g1)).estado, "VIGENTE", "le queda Kapping");
      ventaCanje = v.id;
    });

    await t.test("anular: el cobro libera el canje; la venta de la tarjeta no se anula con canjes", async () => {
      const venta = await db.venta.findFirstOrThrow({ where: { giftCard: { codigo: g1 } }, select: { id: true } });
      await assert.rejects(anularVenta(db, ADM, O, venta.id, { motivo: "Error de carga", reponerStock: false }), /ya tiene servicios canjeados/);
      await anularVenta(db, ADM, O, ventaCanje, { motivo: "Error de carga", reponerStock: false });
      assert.equal((await db.giftCardItem.findUniqueOrThrow({ where: { id: itemSemi } })).canjeadoEn, null, "vuelve a estar disponible");
      await anularVenta(db, ADM, O, venta.id, { motivo: "Se arrepintió", reponerStock: false });
      assert.equal((await buscarGiftCard(db, R, O, centro, g1)).estado, "ANULADA");
      await assert.rejects(cobrarConCanje(await turno("12:00"), itemSemi), /anulada/);
    });

    await t.test("sin cobrar no se canjea; cobro total, cambio de precio, dos cobros a la vez y vencida", async () => {
      const pendiente = await vender([semi], { email: null });
      assert.equal(pendiente.estado, "PENDIENTE", "sin cobros queda pendiente");
      await assert.rejects(cambiarPrecioVenta(db, ADM, O, pendiente.id, { medioPrecio: efectivo, claveIdempotencia: randomUUID() }), /gift card no cambia de precio/);
      await assert.rejects(cobrarConCanje(await turno("16:00"), (await tarjeta(pendiente.id)).items[0]!.id), /todavía no está cobrada/);
      // «Cobrá todo con este medio»: el monto lo calcula el repositorio con el precio del medio.
      const debito = medios.find(m => m.tipo === "TARJETA_DEBITO")!.id;
      const v = await registrarVenta(db, R, O, { sedeId: centro, productos: [], cobros: [], claveIdempotencia: randomUUID(), cobroTotal: { medio: debito }, giftCard: { servicioIds: [semi], comprador: "Marta" } });
      assert.equal(v.estado, "COMPLETADA");
      const g = await tarjeta(v.id);
      // Dos recepcionistas canjean el mismo servicio a la vez: entra uno solo.
      const [t13, t14] = [await turno("13:00"), await turno("14:00")];
      const resultados = await Promise.allSettled([cobrarConCanje(t13, g.items[0]!.id), cobrarConCanje(t14, g.items[0]!.id)]);
      assert.equal(resultados.filter(r => r.status === "fulfilled").length, 1);
      await db.giftCardItem.updateMany({ where: { giftCardId: g.id }, data: { canjeadoEn: null, ventaItemId: null } });
      await db.giftCard.update({ where: { id: g.id }, data: { venceEn: new Date(Date.now() - 1000) } });
      await assert.rejects(cobrarConCanje(await turno("15:00"), g.items[0]!.id), /vencida/);
    });
  } finally {
    await db.$disconnect();
  }
});

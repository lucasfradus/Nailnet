import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { llaveroDesde } from "@nailnet/domain/secretos";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { guardarConfiguracionFiscal, guardarCredencial, guardarFacturaAutomatica } from "../src/configuracion.ts";
import { comprobantesDeVenta, conciliarComprobantes, emitirComprobante, emitirRecibo, encabezadoRecibo, enviarComprobantePorEmail, enviarReciboPorEmail, estadoFacturacionSede, facturarVenta, reintentarComprobante, type Facturador, type PedidoFacturante, type ResultadoFacturante } from "../src/facturacion.ts";
import { procesarEmail, type TransporteEmail } from "../src/emails.ts";
import { detalleIncidencia, listarIncidencias, registrarAccionIncidencia } from "../src/incidencias.ts";
import { guardarMediosPago, listarMediosPago } from "../src/medios-pago.ts";
import { anularVenta, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const llavero = llaveroDesde(`v1:${randomBytes(32).toString("base64")}`, "v1");
const errorFacturante = (mensaje: string, reintentable: boolean) => Object.assign(new Error(mensaje), { name: "ErrorFacturante", reintentable });
const autorizado = (numero: number): ResultadoFacturante => ({
  idInterno: String(500 + numero), estado: "AUTORIZADO", numeroCompleto: `FC 00002-${String(numero).padStart(8, "0")}`, numero, prefijo: 2,
  cae: `7512345678${numero}`, caeVence: "2099-12-13", pdfUrl: `https://synctest.facturante.com/pdf/${numero}`, observaciones: null,
});
const enProceso = (id: string): ResultadoFacturante => ({ ...autorizado(0), estado: "EN_PROCESO", numero: null, numeroCompleto: null, cae: null, idInterno: id });

test("facturación con Facturante y recibos (doc 36)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, centro = a.centro.id;
    const cat = (await crearCategoria(db, M, O, "Nails"))!.id;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat, nombre: "Semi", duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, precio: "15500", duracionMinutos: null, sena: null, reservableOnline: true });
    const medios = (await listarMediosPago(db, M, O, centro)).medios;
    await guardarMediosPago(db, M, O, centro, { medios: medios.map((m, i) => ({ id: m.id, nombre: m.nombre, ajuste: "0", habilitado: true, orden: i + 1 })), redondeo: { paso: "0", sentido: "ABAJO" } });
    const mp = medios.find(m => m.tipo === "MERCADO_PAGO")!.id, debito = medios.find(m => m.tipo === "TARJETA_DEBITO")!.id;
    /** Venta de una gift card cobrada en el acto con el medio indicado (la forma más corta de una venta completada). */
    const vender = async (medio: string) => (await registrarVenta(db, R, O, { sedeId: centro, productos: [], cobros: [], claveIdempotencia: randomUUID(), cobroTotal: { medio }, giftCard: { servicioIds: [semi], comprador: "Marta" } })).id;
    const deVenta = (ventaId: string) => db.comprobanteFiscal.findMany({ where: { ventaId }, orderBy: { createdAt: "asc" } });

    // Facturante falso: devuelve lo que diga `respuesta` y registra cada envío.
    const enviados: PedidoFacturante[] = [];
    let respuesta: (p: PedidoFacturante) => ResultadoFacturante | Error = () => autorizado(enviados.length);
    let consulta: ResultadoFacturante = autorizado(99);
    const facturador: Facturador = {
      emitir: async (cred, p) => { assert.equal(cred.usuario, "api@example.invalid"); enviados.push(p); const r = respuesta(p); if (r instanceof Error) throw r; return r; },
      consultar: async () => consulta,
    };
    const emitir = (comprobanteId: string) => emitirComprobante(db, facturador, { comprobanteId }, llavero);

    await t.test("sin configurar: no factura sola y la manual explica qué falta", async () => {
      assert.deepEqual(await estadoFacturacionSede(db, O, centro), { ambiente: "PRUEBA", lista: false, automatica: true });
      const v = await vender(mp);
      assert.equal((await deVenta(v)).length, 0);
      await assert.rejects(facturarVenta(db, R, O, v), (e: unknown) => e instanceof DatosInvalidos && /no tiene configurada la facturación/.test(e.message));
      // Datos fiscales sin cuenta de Facturante tampoco alcanzan.
      await guardarConfiguracionFiscal(db, M, O, centro, "PRUEBA", { cuit: "20123456786", razonSocial: "Sicurella SRL", puntoVenta: 2 });
      assert.equal((await estadoFacturacionSede(db, O, centro)).lista, false);
      await guardarCredencial(db, M, O, centro, "FACTURANTE", "PRUEBA", { companyId: "405384", subsidiaryId: "1", posId: "9493", usuario: "api@example.invalid", password: "secreto-123" }, llavero);
      assert.equal((await estadoFacturacionSede(db, O, centro)).lista, true);
    });

    let facturada = "";
    await t.test("cobro por Mercado Pago: se factura solo y se emite una sola vez", async () => {
      facturada = await vender(mp);
      const [f] = await deVenta(facturada);
      assert.ok(f);
      assert.deepEqual([f.clase, f.origen, f.estado, f.monto.toFixed(2), f.condicionVenta, f.cuit, f.razonSocial, f.puntoVenta, f.receptorDocumento], ["FACTURA", "AUTOMATICO", "PENDIENTE", "15500.00", 6, "20123456786", "Sicurella SRL", 2, null]);
      assert.ok(f.cobroVentaId);
      assert.ok(await db.job.findUnique({ where: { clave: `factura:${f.id}:0` } }));
      const c = await comprobantesDeVenta(db, R, O, facturada);
      assert.deepEqual([c.faltaFacturar, c.puede.facturar], ["0.00", false]);

      const r = await emitir(f.id);
      assert.equal(r.resultado, "AUTORIZADO");
      const pedido = enviados.at(-1)!;
      assert.deepEqual([pedido.clase, pedido.posId, pedido.codigoExterno, pedido.receptor, pedido.items[0]!.precioUnitario], ["FACTURA", 9493, `NN-F-${f.id}`, null, "15500.00"]);
      const g = await db.comprobanteFiscal.findUniqueOrThrow({ where: { id: f.id } });
      assert.deepEqual([g.estado, g.numero, g.prefijo, g.numeroCompleto, g.cae, g.intentos], ["AUTORIZADO", 1, 2, "FC 00002-00000001", "75123456781", 1]);
      // El mismo trabajo otra vez (reentrega de la cola) no vuelve a enviar.
      const antes = enviados.length;
      assert.equal((await emitir(f.id)).resultado, "AUTORIZADO");
      assert.equal(enviados.length, antes);
    });

    await t.test("factura manual: cualquier venta completada, por lo que falta, con receptor", async () => {
      const v = await vender(debito);
      assert.equal((await deVenta(v)).length, 0, "con débito no se factura sola");
      await assert.rejects(facturarVenta(db, a.profesional.id, O, v), AccesoDenegado);
      await assert.rejects(facturarVenta(db, R, O, v, { tipoDocumento: "DNI", documento: "12", nombre: "Marta" }), /DNI inválido/);
      const r = await facturarVenta(db, R, O, v, { tipoDocumento: "DNI", documento: "30.123.456", nombre: "Pérez, Marta" });
      assert.equal(r.monto, "15500.00");
      const [f] = await deVenta(v);
      assert.deepEqual([f!.origen, f!.condicionVenta, f!.receptorTipoDocumento, f!.receptorDocumento, f!.receptorNombre], ["MANUAL", 2, "DNI", "30123456", "Pérez, Marta"]);
      await assert.rejects(facturarVenta(db, R, O, v), /ya está facturada/);
      await emitir(f!.id);
      assert.deepEqual(enviados.at(-1)!.receptor, { tipoDocumento: "DNI", documento: "30123456", nombre: "Pérez, Marta", email: null });
      // La automática ya facturó la venta por Mercado Pago: no hay nada más que facturar.
      await assert.rejects(facturarVenta(db, R, O, facturada), /ya está facturada/);
    });

    await t.test("apagar la automática: Mercado Pago deja de facturarse solo; la manual sigue", async () => {
      await assert.rejects(guardarFacturaAutomatica(db, R, O, centro, false), AccesoDenegado);
      await guardarFacturaAutomatica(db, M, O, centro, false);
      assert.equal((await estadoFacturacionSede(db, O, centro)).automatica, false);
      const v = await vender(mp);
      assert.equal((await deVenta(v)).length, 0);
      await facturarVenta(db, R, O, v);
      assert.equal((await deVenta(v))[0]!.origen, "MANUAL");
      await guardarFacturaAutomatica(db, M, O, centro, true);
    });

    await t.test("errores: seguro → ERROR (se reintenta a mano), pasajero → cola, incierto → INCIERTO", async () => {
      const v = await vender(mp);
      const [f] = await deVenta(v);
      respuesta = () => errorFacturante("Facturante respondió 400: [100045] documento inválido", false);
      assert.equal((await emitir(f!.id)).resultado, "ERROR");
      assert.match((await db.comprobanteFiscal.findUniqueOrThrow({ where: { id: f!.id } })).error!, /100045/);
      // Pasajero: vuelve a PENDIENTE y la cola reintenta (el manejador relanza).
      await reintentarComprobante(db, R, O, f!.id);
      respuesta = () => errorFacturante("sin créditos", true);
      await assert.rejects(emitir(f!.id), /sin créditos/);
      assert.equal((await db.comprobanteFiscal.findUniqueOrThrow({ where: { id: f!.id } })).estado, "PENDIENTE");
      // Incierto: no se sabe si se emitió; queda para revisar y no se reenvía solo.
      respuesta = () => Object.assign(new Error("Facturante no respondió"), { name: "ErrorEmisionIncierta" });
      assert.equal((await emitir(f!.id)).resultado, "INCIERTO");
      const antes = enviados.length;
      assert.equal((await emitir(f!.id)).resultado, "INCIERTO");
      assert.equal(enviados.length, antes);
      await assert.rejects(reintentarComprobante(db, a.profesional.id, O, f!.id), AccesoDenegado);
      await reintentarComprobante(db, R, O, f!.id);
      const job = await db.job.findUniqueOrThrow({ where: { clave: `factura:${f!.id}:3` } });
      respuesta = () => autorizado(50);
      assert.equal((await emitirComprobante(db, facturador, job.payload, llavero)).resultado, "AUTORIZADO");
      await assert.rejects(reintentarComprobante(db, R, O, f!.id), /no se puede reintentar/);
    });

    await t.test("incidencias: el comprobante que no salió aparece en la bandeja y se reintenta desde ahí", async () => {
      const v = await vender(mp);
      const [f] = await deVenta(v);
      respuesta = () => errorFacturante("Facturante respondió 400: [100045] documento inválido", false);
      await emitir(f!.id);
      const { incidencias } = await listarIncidencias(db, M, O, { fuente: "COMPROBANTE" });
      const inc = incidencias.find(i => i.id === f!.id)!;
      assert.deepEqual([inc.tipo, inc.sede, inc.comprobante?.ventaId, inc.comprobante?.codigoExterno], ["COMPROBANTE_ERROR", a.centro.nombre, v, `NN-F-${f!.id}`]);
      assert.ok(inc.acciones.includes("REINTENTADA"));
      // Recepción también la ve: es de su sede (doc 28, 2026-12-17).
      assert.ok((await listarIncidencias(db, R, O, { fuente: "COMPROBANTE" })).incidencias.some(i => i.id === f!.id));
      await registrarAccionIncidencia(db, M, O, { fuente: "COMPROBANTE", id: f!.id, accion: "REINTENTADA", nota: "Se corrigió el documento" });
      const g = await db.comprobanteFiscal.findUniqueOrThrow({ where: { id: f!.id } });
      assert.equal(g.estado, "PENDIENTE");
      assert.ok(await db.job.findUnique({ where: { clave: `factura:${f!.id}:${g.intentos}` } }));
      // Ya en la cola, deja de ser incidencia; si se autoriza, no vuelve.
      assert.ok(!(await listarIncidencias(db, M, O, { fuente: "COMPROBANTE" })).incidencias.some(i => i.id === f!.id));
      respuesta = () => autorizado(55);
      assert.equal((await emitir(f!.id)).resultado, "AUTORIZADO");
      const ficha = await detalleIncidencia(db, M, O, "COMPROBANTE", f!.id);
      assert.deepEqual([ficha.incidencia.tipo, ficha.historial.map(h => h.accion)], [null, ["REINTENTADA"]]);
    });

    await t.test("en proceso en ARCA: la conciliación lo consulta; un envío colgado pasa a incierto", async () => {
      const v = await vender(mp);
      const [f] = await deVenta(v);
      respuesta = () => enProceso("4242");
      assert.equal((await emitir(f!.id)).resultado, "EN_PROCESO");
      consulta = autorizado(60);
      const r = await conciliarComprobantes(db, facturador, new Date(), llavero);
      assert.ok(r.resueltos >= 1);
      assert.equal((await db.comprobanteFiscal.findUniqueOrThrow({ where: { id: f!.id } })).estado, "AUTORIZADO");

      const otra = await vender(mp);
      const [g] = await deVenta(otra);
      await db.comprobanteFiscal.update({ where: { id: g!.id }, data: { estado: "EMITIENDO" } });
      await conciliarComprobantes(db, facturador, new Date(Date.now() + 20 * 60_000), llavero);
      assert.equal((await db.comprobanteFiscal.findUniqueOrThrow({ where: { id: g!.id } })).estado, "INCIERTO");
    });

    await t.test("anular la venta: nota de crédito para lo emitido, descarte para lo pendiente", async () => {
      respuesta = () => autorizado(70);
      const r = await anularVenta(db, R, O, facturada, { motivo: "Se cargó por error", reponerStock: false });
      assert.equal(r.notasCredito, 1);
      const [factura, nc] = await deVenta(facturada);
      assert.deepEqual([nc!.clase, nc!.origen, nc!.estado, nc!.asociadoId, nc!.monto.toFixed(2)], ["NOTA_CREDITO", "ANULACION", "PENDIENTE", factura!.id, "15500.00"]);
      assert.equal((await emitir(nc!.id)).resultado, "AUTORIZADO");
      assert.deepEqual(enviados.at(-1)!.asociada, { posId: 9493, prefijo: 2, numero: 1, cuit: "20123456786", fecha: factura!.fecha.toISOString().slice(0, 10) });
      assert.equal(enviados.at(-1)!.clase, "NOTA_CREDITO");

      // Una factura que todavía no salió se descarta: nada que revertir.
      const v = await vender(mp);
      const [p] = await deVenta(v);
      assert.equal((await anularVenta(db, R, O, v, { motivo: "Se cargó por error", reponerStock: false })).notasCredito, 0);
      assert.equal((await db.comprobanteFiscal.findUniqueOrThrow({ where: { id: p!.id } })).estado, "DESCARTADO");
      assert.equal((await emitir(p!.id)).resultado, "DESCARTADO");

      // Con la factura todavía en ARCA, la nota de crédito espera (la cola reintenta) hasta que se autorice.
      const w = await vender(mp);
      const [q] = await deVenta(w);
      respuesta = () => enProceso("4343");
      await emitir(q!.id);
      await anularVenta(db, R, O, w, { motivo: "Se cargó por error", reponerStock: false });
      const nc2 = (await deVenta(w)).find(c => c.clase === "NOTA_CREDITO")!;
      await assert.rejects(emitir(nc2.id), /todavía no está autorizada/);
      consulta = autorizado(80);
      await conciliarComprobantes(db, facturador, new Date(), llavero);
      respuesta = () => autorizado(81);
      assert.equal((await emitir(nc2.id)).resultado, "AUTORIZADO");
    });

    await t.test("recibos: número correlativo por sede, uno por venta, sin anuladas", async () => {
      const v1 = await vender(debito), v2 = await vender(debito), v3 = await vender(debito);
      await assert.rejects(emitirRecibo(db, a.profesional.id, O, v1), AccesoDenegado);
      const r1 = await emitirRecibo(db, R, O, v1);
      assert.deepEqual(await emitirRecibo(db, R, O, v1), { numero: r1.numero, nuevo: false });
      // Dos pedidos simultáneos de recibos distintos no comparten número.
      const [r2, r3] = await Promise.all([emitirRecibo(db, R, O, v2), emitirRecibo(db, R, O, v3)]);
      assert.deepEqual([r2.numero, r3.numero].sort((x, y) => x - y), [r1.numero + 1, r1.numero + 2]);
      await assert.rejects(emitirRecibo(db, R, O, facturada), /anulada/);
      const e = await encabezadoRecibo(db, R, O, v1);
      assert.deepEqual([e!.numero, e!.emisor], [String(r1.numero).padStart(8, "0"), { cuit: "20123456786", razonSocial: "Sicurella SRL" }]);
      assert.equal((await comprobantesDeVenta(db, R, O, v1)).recibo?.numero, r1.numero);
    });

    await t.test("email: la factura autorizada le llega al receptor; a pedido, factura y recibo", async () => {
      const mandados: { para: string; asunto: string; html: string; claveIdempotencia: string }[] = [];
      const transporte: TransporteEmail = { nombre: "simulado", enviar: async m => { mandados.push(m); return { id: `sim-${mandados.length}` }; } };
      const procesar = async (clave: string) => { const j = await db.job.findUniqueOrThrow({ where: { clave } }); return procesarEmail(db, transporte, { ...j, intentos: 1 }); };

      // Con email del receptor, al autorizarse se encola el envío (una sola vez, aunque la cola repita el trabajo).
      respuesta = () => autorizado(90);
      const v = await vender(mp);
      const [f] = await deVenta(v);
      await db.comprobanteFiscal.update({ where: { id: f!.id }, data: { receptorEmail: "marta@example.invalid" } });
      await emitir(f!.id);
      await emitir(f!.id);
      assert.equal(await db.job.count({ where: { clave: { startsWith: `email.comprobante:${f!.id}:` } } }), 1);
      const auto = await procesar(`email.comprobante:${f!.id}:auto`);
      assert.equal(auto.estado, "SIMULADO");
      const m = mandados.at(-1)!;
      assert.equal(m.para, "marta@example.invalid");
      assert.match(m.asunto, /^Factura C FC 00002-00000090 · /);
      assert.match(m.html, /\$ 15\.500,00/);
      assert.match(m.html, /20-12345678-6/);
      assert.match(m.html, /href="https:\/\/synctest\.facturante\.com\/pdf\/90"/);
      // Sin email del receptor no se encola nada.
      const w = await vender(mp);
      const [g] = await deVenta(w);
      await emitir(g!.id);
      assert.equal(await db.job.count({ where: { clave: { startsWith: `email.comprobante:${g!.id}:` } } }), 0);

      // A pedido: solo autorizados, con email válido y permiso; el doble clic no manda dos.
      await assert.rejects(enviarComprobantePorEmail(db, R, O, g!.id, "no-es-email"), /Email inválido/);
      await assert.rejects(enviarComprobantePorEmail(db, a.profesional.id, O, g!.id, "sol@example.invalid"), AccesoDenegado);
      const pendiente = await vender(mp);
      const [p] = await deVenta(pendiente);
      await assert.rejects(enviarComprobantePorEmail(db, R, O, p!.id, "sol@example.invalid"), /autorizado/);
      const cuando = new Date();
      assert.deepEqual(await enviarComprobantePorEmail(db, R, O, g!.id, " Sol@Example.invalid ", cuando), { para: "sol@example.invalid" });
      await enviarComprobantePorEmail(db, R, O, g!.id, "sol@example.invalid", cuando);
      const pedidos = await db.job.findMany({ where: { clave: { startsWith: `email.comprobante:${g!.id}:` } } });
      assert.equal(pedidos.length, 1);
      await procesar(pedidos[0]!.clave);
      assert.equal(mandados.at(-1)!.para, "sol@example.invalid");

      // Recibo: hay que emitirlo antes; el email trae lo vendido, el total y la leyenda.
      await assert.rejects(enviarReciboPorEmail(db, R, O, w, "sol@example.invalid"), /Emití el recibo/);
      const recibo = await emitirRecibo(db, R, O, w);
      await enviarReciboPorEmail(db, R, O, w, "sol@example.invalid", cuando);
      const jr = await db.job.findFirstOrThrow({ where: { clave: { startsWith: `email.recibo:${w}:` } } });
      assert.equal((await procesar(jr.clave)).estado, "SIMULADO");
      const mr = mandados.at(-1)!;
      assert.match(mr.asunto, new RegExp(`^Recibo N\\.º ${String(recibo.numero).padStart(8, "0")} · `));
      assert.match(mr.html, /Gift card/);
      assert.match(mr.html, /Pagado · Mercado Pago/);
      assert.match(mr.html, /Documento no válido como factura/);
    });
  } finally {
    await db.$disconnect();
  }
});

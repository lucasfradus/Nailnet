import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aUtc } from "@nailnet/domain/agenda";
import { tokenCancelacion } from "@nailnet/domain/enlace-cancelacion";
import { llaveroDesde } from "@nailnet/domain/secretos";
import { DatosInvalidos } from "../src/access.ts";
import { cancelarTurnoConEnlace, verTurnoACancelar } from "../src/cancelar-turno.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { createDatabase } from "../src/client.ts";
import { crearCliente } from "../src/clientes.ts";
import { actualizarConfiguracionOrganizacion, configurarCancelacionOnline, guardarConfiguracionFiscal, guardarCredencial } from "../src/configuracion.ts";
import { sesionCliente, solicitarCodigoCliente, turnosCliente, verificarCodigoCliente } from "../src/cuenta-cliente.ts";
import { TIPO_EMAIL, procesarEmail, type TransporteEmail } from "../src/emails.ts";
import { comprobantesDeVenta } from "../src/facturacion.ts";
import { listarIncidencias } from "../src/incidencias.ts";
import { aplicarPago } from "../src/pagos.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { cancelarReserva, marcarAtendida, marcarAusente, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { saldoAFavorDeFicha, saldoDisponible } from "../src/saldo-favor.ts";
import { anularVenta, cambiarPrecioVenta, listarVentas, obtenerVenta, prepararVenta, registrarCobro, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires", FECHA = "2099-10-13";
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");
const antes = (hhmm: string, min: number) => new Date(en(hhmm).getTime() - min * 60_000);
const llavero = llaveroDesde(`v1:${randomBytes(32).toString("base64")}`, "v1");
let externo = 8_100_000;

test("cancelar desde el email y saldo a favor (doc 68)", async t => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL), db2 = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db), b = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, centro = a.centro.id;
    const slug = `cancelar-${O.slice(0, 8)}`;
    await db.organizacion.update({ where: { id: O }, data: { slug, nombre: "Sicurella" } });
    const cat = (await crearCategoria(db, M, O, "Nails"))!;
    const semi = (await guardarServicio(db, M, O, { categoriaId: cat.id, nombre: "Semi", duracionMinutos: 30, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "PORCENTAJE", valor: "30" }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    await guardarServicioSede(db, M, O, centro, semi, { habilitado: true, precio: "30000", duracionMinutos: null, sena: null, reservableOnline: true });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana" })).id;
    await guardarHabilidades(db, M, O, ana, { skillIds: [], servicioIds: [semi] });
    await guardarHorarioProfesional(db, M, O, ana, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30 });

    let n = 0;
    const clienta = async () => (await crearCliente(db, M, O, centro, { nombre: "Lucía", email: `lucia-${++n}-${O}@example.invalid` }))!.id;
    const tomar = async (hhmm: string, clienteId: string) => (await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteId, items: [{ servicioId: semi, profesionalId: ana }], inicio: en(hhmm) }, ahora)).reservaId;
    const mercadoPago = async (reservaId: string, status: string, previo?: { id: string; referencia: string }) => {
      const referencia = previo?.referencia ?? (await db.checkoutPago.create({ data: { organizacionId: O, sedeId: centro, reservaId, proveedor: "MERCADO_PAGO", ambiente: "PRUEBA", monto: "9000", expiraEn: new Date(ahora.getTime() + 900_000) } })).id;
      const id = previo?.id ?? String(++externo);
      const { resultado } = await aplicarPago(db, { sedeId: centro, ambiente: "PRUEBA", cuentaId: "cuenta-1" }, { id, status, statusDetail: null, monto: "9000.00", moneda: "ARS", referenciaExterna: referencia, cobradorId: "cuenta-1", aprobadoEn: ahora }, ahora);
      return { id, referencia, resultado, pagoId: (await db.pago.findFirstOrThrow({ where: { externoId: id } })).id };
    };
    const senar = async (reservaId: string) => { const p = await mercadoPago(reservaId, "approved"); assert.equal(p.resultado, "APROBADO"); return p; };
    const saldo = (c: string) => saldoDisponible(db, O, c, centro);
    const enlace = (id: string) => tokenCancelacion(llavero, id);
    const ver = (id: string, cuando = ahora) => verTurnoACancelar(db, enlace(id), cuando, () => llavero);
    const cancelar = (id: string, cuando = ahora) => cancelarTurnoConEnlace(db, enlace(id), cuando, () => llavero);
    const estado = async (id: string) => (await db.reserva.findUniqueOrThrow({ where: { id } })).estado;
    /** Clienta con $9.000 a favor (canceló un turno señado) y un turno atendido para cobrar. */
    const conSaldo = async (cancelado: string, hhmm: string) => {
      const c = await clienta(), viejo = await tomar(cancelado, c), pago = await senar(viejo);
      await cancelar(viejo);
      const reservaId = await tomar(hhmm, c);
      await marcarAtendida(db, R, O, reservaId, en(hhmm));
      return { c, reservaId, pago, viejo };
    };
    const vender = (reservaId: string, saldoAFavor: string | null, extra: Partial<Parameters<typeof registrarVenta>[3]> = {}, con = db) =>
      registrarVenta(con, R, O, { sedeId: centro, reservaId, productos: [], cobros: [], saldoAFavor, claveIdempotencia: randomUUID(), ...extra });

    await t.test("abrir el enlace no cancela; confirmar libera el horario y la seña queda a favor", async () => {
      const c = await clienta(), id = await tomar("08:00", c);
      await senar(id);
      const v = await ver(id);
      assert.deepEqual([v.estado, v.puedeCancelar, v.plazoMinutos, v.sena, v.saldoAFavor, v.items[0]!.servicio], ["CONFIRMADA", true, 30, "9000.00", null, "Semi"]);
      await ver(id);
      assert.equal(await estado(id), "CONFIRMADA", "mirar no cambia nada");
      assert.ok(!JSON.stringify(v).includes("Lucía"), "sin datos de la clienta");

      const r = await cancelar(id);
      assert.deepEqual([r.estado, r.puedeCancelar, r.saldoAFavor], ["CANCELADA", false, "9000.00"]);
      assert.equal(await saldo(c), 900_000n);
      const evento = await db.reservaEvento.findFirstOrThrow({ where: { reservaId: id, tipo: "CANCELADA" } });
      assert.deepEqual([evento.actorId, (evento.detalle as { canal: string }).canal], [null, "EMAIL"]);
      assert.equal(await estado(await tomar("08:00", await clienta())), "CONFIRMADA", "el horario quedó libre");
      // Tocar dos veces no falla ni acredita de nuevo.
      assert.equal((await cancelar(id)).estado, "CANCELADA");
      assert.equal(await saldo(c), 900_000n);
    });

    await t.test("plazo: a 30 minutos se puede, a 29 no; el enlace vence al empezar y es de ese turno", async () => {
      const id = await tomar("08:30", await clienta());
      const tarde = await ver(id, antes("08:30", 29));
      assert.deepEqual([tarde.puedeCancelar, tarde.estado], [false, "CONFIRMADA"]);
      await assert.rejects(cancelar(id, antes("08:30", 29)), (e: unknown) => e instanceof DatosInvalidos && /plazo para cancelar online/.test(e.message));
      assert.equal(await estado(id), "CONFIRMADA");
      await assert.rejects(ver(id, en("08:30")), AccesoDenegado, "ya empezó");
      await assert.rejects(verTurnoACancelar(db, `${enlace(id)}x`, ahora, () => llavero), AccesoDenegado);
      await assert.rejects(verTurnoACancelar(db, null, ahora, () => llavero), AccesoDenegado);
      await assert.rejects(verTurnoACancelar(db, enlace(randomUUID()), ahora, () => llavero), AccesoDenegado);
      assert.equal((await cancelar(id, antes("08:30", 30))).estado, "CANCELADA");

      await configurarCancelacionOnline(db, M, O, 90);
      const otro = await tomar("08:30", await clienta());
      assert.equal((await ver(otro, antes("08:30", 60))).puedeCancelar, false);
      await configurarCancelacionOnline(db, M, O, null);
      assert.equal((await ver(otro, antes("08:30", 60))).puedeCancelar, true);
      await assert.rejects(configurarCancelacionOnline(db, M, O, 10_081), DatosInvalidos);
    });

    await t.test("reprogramado: el enlace viejo no cancela el turno nuevo; la seña acompaña al nuevo", async () => {
      const c = await clienta(), id = await tomar("09:00", c);
      await senar(id);
      const nuevo = (await reprogramarReserva(db, R, O, id, { fecha: FECHA, inicio: en("09:30") }, ahora)).reservaId;
      assert.equal((await ver(id)).estado, "REPROGRAMADA");
      assert.equal((await cancelar(id)).estado, "REPROGRAMADA");
      assert.equal(await estado(nuevo), "CONFIRMADA");
      assert.equal(await saldo(c), 0n);
      assert.equal((await ver(nuevo)).sena, "9000.00");
      await cancelar(nuevo);
      assert.equal(await saldo(c), 900_000n);
    });

    await t.test("recepción también acredita; faltar sin avisar no", async () => {
      const c = await clienta(), id = await tomar("09:00", c);
      await senar(id);
      await cancelarReserva(db, R, O, id, "La clienta avisó por teléfono", ahora);
      assert.equal(await saldo(c), 900_000n);
      const otra = await clienta(), falta = await tomar("09:00", otra);
      await senar(falta);
      await marcarAusente(db, R, O, falta, en("10:00"));
      assert.equal(await saldo(otra), 0n);
      assert.ok(!(await listarIncidencias(db, M, O)).incidencias.some(i => i.tipo === "PAGO_SIN_IMPUTAR"), "lo acreditado no es una incidencia");
    });

    await t.test("se descuenta una sola vez, sin contar como cobro, y vuelve si la venta se anula", async () => {
      const { c, reservaId } = await conSaldo("10:00", "10:30");
      assert.equal((await prepararVenta(db, R, O, centro, reservaId)).turno!.saldoAFavor, "9000.00");
      const v = await vender(reservaId, "9000");
      assert.equal(v.saldo, "21000.00");
      assert.equal(await saldo(c), 0n);
      const vista = await obtenerVenta(db, R, O, v.id);
      assert.deepEqual([vista.total, vista.anticipo, vista.saldoAFavor, vista.cobrado], ["30000.00", "0.00", "9000.00", "0.00"]);
      const dia = await listarVentas(db, R, O, { sedeId: centro });
      assert.deepEqual([dia.totales.saldoAFavorAplicado, dia.totales.cobrado], ["9000.00", "0.00"]);
      await registrarCobro(db, R, O, v.id, { medio: "TRANSFERENCIA", monto: "21000", claveIdempotencia: randomUUID() });
      assert.equal((await obtenerVenta(db, R, O, v.id)).estado, "COMPLETADA");

      const otro = await tomar("11:00", c);
      await marcarAtendida(db, R, O, otro, en("11:00"));
      await assert.rejects(vender(otro, "9000"), /saldo a favor de la clienta cambió/);
      await anularVenta(db, R, O, v.id, { motivo: "Se cobró mal", reponerStock: false });
      assert.equal(await saldo(c), 900_000n);
      assert.equal((await vender(otro, "9000")).saldo, "21000.00");
    });

    await t.test("dos cobros a la vez no usan el mismo saldo; sobrar no se pierde", async () => {
      const { c, reservaId } = await conSaldo("11:30", "12:00");
      const otro = await tomar("12:30", c);
      await marcarAtendida(db, R, O, otro, en("12:30"));
      const r = await Promise.allSettled([vender(reservaId, "9000"), vender(otro, "9000", {}, db2)]);
      assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(await saldo(c), 0n);

      const chica = await conSaldo("13:00", "13:30");
      const v = await vender(chica.reservaId, "9000", { descuento: "25000" });
      assert.deepEqual([v.estado, v.saldo], ["COMPLETADA", "0.00"], "alcanza para todo: queda cobrada");
      assert.equal(await saldo(chica.c), 400_000n);
      await assert.rejects(registrarVenta(db, R, O, { sedeId: centro, productos: [], cobros: [], saldoAFavor: "100", claveIdempotencia: randomUUID() }), DatosInvalidos);
    });

    await t.test("cambiar el precio de la venta conserva el saldo usado", async () => {
      const { c, reservaId } = await conSaldo("14:00", "14:30");
      const medio = await db.medioPagoSede.findFirstOrThrow({ where: { sedeId: centro, tipo: "EFECTIVO" } });
      const v = await vender(reservaId, "9000");
      const nueva = await cambiarPrecioVenta(db, M, O, v.id, { medioPrecio: medio.id, claveIdempotencia: randomUUID() });
      assert.equal((await obtenerVenta(db, R, O, nueva.id)).saldoAFavor, "9000.00");
      assert.equal(await saldo(c), 0n);
    });

    await t.test("Mercado Pago devuelve la seña: sale del saldo; si ya se usó, avisa", async () => {
      const sinUsar = await conSaldo("15:00", "15:30");
      assert.equal((await mercadoPago(sinUsar.viejo, "refunded", sinUsar.pago)).resultado, "REEMBOLSADO");
      assert.equal(await saldo(sinUsar.c), 0n);
      await mercadoPago(sinUsar.viejo, "refunded", sinUsar.pago);
      assert.equal(await db.movimientoSaldoFavor.count({ where: { clienteId: sinUsar.c, tipo: "RETIRO" } }), 1, "repetir el aviso no retira dos veces");

      const usada = await conSaldo("16:00", "16:30");
      const v = await vender(usada.reservaId, "9000");
      await mercadoPago(usada.viejo, "charged_back", usada.pago);
      const incidencia = async () => (await listarIncidencias(db, M, O)).incidencias.find(i => i.id === usada.pago.pagoId)?.tipo;
      assert.equal(await incidencia(), "PAGO_DEVUELTO_SALDO_USADO");
      // Anular la venta no le devuelve un saldo que Mercado Pago ya reintegró.
      await anularVenta(db, R, O, v.id, { motivo: "Desconoció el pago", reponerStock: false });
      assert.equal(await saldo(usada.c), 0n);
      assert.equal(await incidencia(), undefined);
    });

    await t.test("ficha y cuenta: cada quien ve su sede; la clienta ve lo suyo", async () => {
      const { c } = await conSaldo("17:00", "17:30");
      const [s] = await saldoAFavorDeFicha(db, R, O, c);
      assert.deepEqual([s!.saldo, s!.movimientos.map(m => [m.tipo, m.monto])], ["9000.00", [["ACREDITACION", "9000.00"]]]);
      assert.deepEqual(await saldoAFavorDeFicha(db, b.master.id, b.org.id, c), [], "otra organización");
      const { email } = await db.cliente.findUniqueOrThrow({ where: { id: c } });
      const { codigo } = await solicitarCodigoCliente(db, { slug, email: email! }, ahora);
      const { token } = await verificarCodigoCliente(db, { slug, email: email!, codigo }, ahora);
      assert.ok(await sesionCliente(db, token, ahora));
      const cuenta = await turnosCliente(db, token, ahora);
      assert.deepEqual([cuenta.saldosAFavor.map(x => x.monto), cuenta.plazoCancelacionMinutos], [["9000.00"], 30]);
    });

    await t.test("emails: botón en la confirmación y en la reprogramación, igual al reintentar; aviso de la seña", async () => {
      const c = await clienta(), id = await tomar("18:00", c);
      await senar(id);
      const enviados: Parameters<TransporteEmail["enviar"]>[0][] = [];
      let falla = true;
      const tr: TransporteEmail = { nombre: "resend", async enviar(m) { enviados.push(m); if (falla) { falla = false; throw new Error("sin red"); } return { id: randomUUID() }; } };
      const procesar = async (clave: string, portal: string | null = "https://turnos.example") => procesarEmail(db, tr, await db.job.findUniqueOrThrow({ where: { clave } }), { ahora, llavero: () => llavero, portal });
      await assert.rejects(procesar(`${TIPO_EMAIL.confirmada}:${id}`));
      await procesar(`${TIPO_EMAIL.confirmada}:${id}`);
      assert.deepEqual(enviados[0], enviados[1]);
      assert.ok(enviados[1]!.html.includes(`https://turnos.example/cancelar#${enlace(id)}`));
      assert.ok(enviados[1]!.texto.includes("cancelalo con el botón hasta 30 minutos antes"));

      const nuevo = (await reprogramarReserva(db, R, O, id, { fecha: FECHA, inicio: en("18:30") }, ahora)).reservaId;
      const job = await db.job.findFirstOrThrow({ where: { organizacionId: O, tipo: TIPO_EMAIL.reprogramada, payload: { path: ["reservaId"], equals: nuevo } } });
      await procesar(job.clave);
      assert.ok(enviados.at(-1)!.html.includes(enlace(nuevo)), "el enlace es del turno nuevo");

      await cancelar(nuevo);
      await procesar(`${TIPO_EMAIL.cancelada}:${nuevo}`);
      assert.match(enviados.at(-1)!.texto, /Tu seña de \$\s?9\.000.* quedó a tu favor en Sicurella/);
      assert.ok(!enviados.at(-1)!.html.includes("/cancelar#"));

      const sin = await tomar("18:00", await clienta());
      await procesar(`${TIPO_EMAIL.confirmada}:${sin}`, null);
      assert.ok(!enviados.at(-1)!.html.includes("Cancelar turno"), "sin portal configurado, sin botón");
    });

    await t.test("facturación: la seña ya facturada no se factura otra vez al usarla", async () => {
      await guardarConfiguracionFiscal(db, M, O, centro, "PRUEBA", { cuit: "20123456786", razonSocial: "Sicurella SRL", puntoVenta: 2 });
      await guardarCredencial(db, M, O, centro, "FACTURANTE", "PRUEBA", { companyId: "405384", subsidiaryId: "1", posId: "9493", usuario: "api@example.invalid", password: "secreto-123" }, llavero);
      const { reservaId } = await conSaldo("19:00", "19:30");
      const v = await vender(reservaId, "9000", { cobros: [{ medio: "TRANSFERENCIA", monto: "21000" }] });
      assert.equal(v.estado, "COMPLETADA");
      const c = await comprobantesDeVenta(db, R, O, v.id);
      assert.deepEqual([c.faltaFacturar, c.comprobantes.map(x => [x.deSena, x.monto])], ["21000.00", [[true, "9000.00"]]]);
    });

    await t.test("la base no deja tocar los movimientos, pasarse del saldo ni reusar la seña", async () => {
      const { c, reservaId, pago, viejo } = await conSaldo("20:00", "20:30");
      const credito = await db.movimientoSaldoFavor.findFirstOrThrow({ where: { clienteId: c } });
      await assert.rejects(db.movimientoSaldoFavor.update({ where: { id: credito.id }, data: { monto: "1" } }), /solo inserción/);
      await assert.rejects(db.movimientoSaldoFavor.delete({ where: { id: credito.id } }), /solo inserción/);
      const base = { organizacionId: O, sedeId: centro, clienteId: c };
      await assert.rejects(db.movimientoSaldoFavor.create({ data: { ...base, tipo: "RETIRO", monto: "-9000.01", acreditacionId: credito.id, motivo: "Retiro de más" } }), /no alcanza/);
      await assert.rejects(db.movimientoSaldoFavor.create({ data: { ...base, tipo: "ACREDITACION", monto: "9000", pagoId: pago.pagoId, reservaId: viejo } }));
      const venta = { organizacionId: O, sedeId: centro, reservaId, fecha: new Date("2099-10-13"), subtotal: "30000", descuento: "0", total: "30000", estado: "PENDIENTE" as const, registradoPorId: R };
      await assert.rejects(db.venta.create({ data: { ...venta, anticipo: "9000", pagoAnticipoId: pago.pagoId, claveIdempotencia: randomUUID() } }), /ya pasó a saldo a favor/);
      await assert.rejects(db.venta.create({ data: { ...venta, anticipo: "0", saldoAFavor: "9000", claveIdempotencia: randomUUID() } }), /no coincide con sus movimientos/);
    });
  } finally { await Promise.all([db.$disconnect(), db2.$disconnect()]); }
});

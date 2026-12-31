import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { createDatabase } from "../src/client.ts";
import { crearCliente } from "../src/clientes.ts";
import { comisionesProfesional, guardarReglaComision, resumenComisionesSede } from "../src/comisiones.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { corregirProfesionalVenta, quienHizoVenta } from "../src/correcciones-profesional.ts";
import { historialCliente } from "../src/historial-cliente.ts";
import { cargarLiquidacion, propuestaLiquidacion } from "../src/liquidaciones.ts";
import { guardarMediosPago, listarMediosPago } from "../src/medios-pago.ts";
import { devolverSesion, guardarPack, listarPacks, packsDeFicha, packsDeSede, packsParaReservar } from "../src/packs.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos } from "../src/profesionales.ts";
import { consultarReservaPublica, crearReservaPublica, packsPublicos } from "../src/publico.ts";
import { reporteSede } from "../src/reportes.ts";
import { cancelarReserva, cancelarReservaDeCliente, marcarAtendida, marcarAusente, reprogramarReserva, tomarTurno } from "../src/reservas.ts";
import { anularVenta, cambiarPrecioVenta, obtenerVenta, prepararVenta, registrarCobro, registrarVenta, type DatosVenta, type ServicioComanda } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
/** Martes de la semana n: las anteriores a hoy (2024) son las visitas previas; las de 2099, las del pack. */
const MARTES = (n: number, base = "2099-10-13") => new Date(Date.parse(`${base}T12:00:00Z`) + n * 7 * 86_400_000).toISOString().slice(0, 10);
const en = (fecha: string, hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(fecha, h! * 60 + m!, TZ); };
const diaAntes = (d: Date) => new Date(d.getTime() - 86_400_000);

test("packs de sesiones (doc 69, D45)", async t => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL), db2 = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db), otra = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
    const slug = `packs-${O.slice(0, 8)}`;
    await db.organizacion.update({ where: { id: O }, data: { slug } });
    const corporales = (await crearCategoria(db, M, O, "Corporales"))!.id, nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const servicio = async (nombre: string, categoriaId: string, precio: string) => {
      const { id } = (await guardarServicio(db, M, O, { categoriaId, nombre, duracionMinutos: 30, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "PORCENTAJE", valor: "30" }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!;
      await guardarServicioSede(db, M, O, centro, id, { habilitado: true, precio, duracionMinutos: null, sena: null, reservableOnline: true });
      return id;
    };
    const masaje = await servicio("Masaje", corporales, "75000"), drenaje = await servicio("Drenaje", corporales, "50000"), semi = await servicio("Semi", nails, "30000");
    const medios = (await listarMediosPago(db, M, O, centro)).medios;
    await guardarMediosPago(db, M, O, centro, { medios: medios.map((m, i) => ({ id: m.id, nombre: m.nombre, ajuste: m.tipo === "EFECTIVO" ? "-20" : "0", habilitado: true, orden: i + 1 })), redondeo: { paso: "100", sentido: "CERCANO" } });
    const debito = medios.find(m => m.tipo !== "EFECTIVO" && m.tipo !== "MERCADO_PAGO")!.id;
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 30, horizonteReservaDias: 60, anticipacionMinimaMinutos: 60 });
    const pro = async (nombre: string, servicioIds: string[]) => {
      const { id } = await crearProfesional(db, M, O, centro, { nombre });
      await guardarHabilidades(db, M, O, id, { skillIds: [], servicioIds });
      await guardarHorarioProfesional(db, M, O, id, centro, semanaDesdeTextos({ 2: "08:00-22:00" }));
      return id;
    };
    const ana = await pro("Ana", [masaje, drenaje]), bea = await pro("Bea", [masaje, drenaje]), cami = await pro("Cami", [semi]);
    // Su regla general es otra: la sesión de un pack paga lo del pack.
    await guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${masaje}`, porcentaje: "35" });

    let n = 0;
    const clienta = async () => (await crearCliente(db, M, O, centro, { nombre: "Lucía", email: `packs-${++n}-${O}@example.invalid` }))!.id;
    type Extra = { packs?: ({ packClienteId: string } | null)[]; base?: string; servicio?: string };
    const tomar = async (semana: number, hhmm: string, clienteId: string | null, profesionalId: string, x: Extra = {}, con = db) => {
      const fecha = MARTES(semana, x.base), inicio = en(fecha, hhmm);
      const { reservaId } = await tomarTurno(con, R, O, { sedeId: centro, fecha, canal: "RECEPCION", ...(clienteId ? { clienteId } : { clienteProvisional: "Sin ficha" }), items: [{ servicioId: x.servicio ?? masaje, profesionalId }], inicio, ...(x.packs ? { packs: x.packs } : {}) }, diaAntes(inicio));
      return { reservaId, inicio };
    };
    const atender = async (...args: Parameters<typeof tomar>) => { const r = await tomar(...args); await marcarAtendida(db, R, O, r.reservaId, r.inicio); return r.reservaId; };
    /** Una visita de 2024, cobrada o no: quien la atendió antes de comprar. */
    const visitaPrevia = (semana: number, hhmm: string, c: string, p: string, s = masaje) => atender(semana, hhmm, c, p, { base: "2024-10-08", servicio: s });
    const vender = (d: Partial<DatosVenta>, con = db) => registrarVenta(con, R, O, { sedeId: centro, productos: [], cobros: [], claveIdempotencia: randomUUID(), ...d });
    const pagado = { medioPrecio: debito, cobroTotal: { medio: debito } };
    const comanda = async (reservaId: string, x: Partial<ServicioComanda>): Promise<ServicioComanda[]> =>
      (await db.reservaItem.findMany({ where: { reservaId }, orderBy: { posicion: "asc" } })).map(i => ({ servicioId: i.servicioId, profesionalId: i.profesionalId, reservaItemId: i.id, ...x }));
    const propio = async (c: string) => (await db.packCliente.findFirstOrThrow({ where: { clienteId: c, anuladoEn: null }, orderBy: { createdAt: "desc" } })).id;
    const ficha = async (c: string) => (await packsDeFicha(db, ADM, O, c, diaAntes(en(MARTES(0), "08:00"))))[0]!;
    const items = (ventaId: string) => db.ventaItem.findMany({ where: { ventaId }, orderBy: { posicion: "asc" } });
    const comisiones = (ventaIds: string[]) => db.ventaItem.findMany({ where: { ventaId: { in: ventaIds }, tipo: { in: ["SERVICIO", "PACK"] } }, orderBy: [{ venta: { createdAt: "asc" } }, { posicion: "asc" }] })
      .then(xs => xs.map(i => [i.tipo, i.profesionalId, i.precioEfectivo!.mul(i.comisionPct!).div(100).toFixed(2)]));

    const datos = { nombre: "Masajes 4 + 1", servicioId: masaje, sesionesPagas: "4", sesionesBonificadas: "1", precio: "300000", vigenciaDias: "60", comisionSesion: "5", comisionVenta: "25", reservableOnline: true, activo: true };
    const pack = (await guardarPack(db, ADM, O, centro, datos)).id;
    /** Vende el pack sin turno, pagado por completo. */
    const comprar = async (c: string) => { const { id } = await vender({ pack: { packId: pack, clienteId: c }, ...pagado }); return { ventaId: id, packClienteId: await propio(c) }; };

    await t.test("catálogo: configurable, por sede y con permiso", async () => {
      await assert.rejects(guardarPack(db, R, O, centro, { ...datos, nombre: "Otro" }), AccesoDenegado, "recepción");
      await assert.rejects(guardarPack(db, ADM, O, a.sur.id, { ...datos, nombre: "Otro" }), AccesoDenegado, "otra sede");
      await assert.rejects(guardarPack(db, otra.master.id, otra.org.id, centro, datos, pack), AccesoDenegado, "otra organización");
      await assert.rejects(guardarPack(db, ADM, O, centro, datos), /Ya hay un pack con ese nombre/);
      await assert.rejects(guardarPack(db, ADM, O, centro, { ...datos, nombre: "Otro", sesionesPagas: "0" }), DatosInvalidos);
      const l = await listarPacks(db, R, O, centro);
      assert.equal(l.puedeEditar, false);
      assert.deepEqual([l.packs[0]!.sesiones, l.packs[0]!.precio, l.packs[0]!.precioEfectivo, l.packs[0]!.comisionSesionPct, l.packs[0]!.comisionVentaPct], ["4 + 1", "300000.00", "240000.00", 500n, 2500n]);
    });

    await t.test("4 + 1: cinco comisiones del 5 %, una sola del 25 % y ninguna sexta sesión", async () => {
      const c = await clienta();
      await visitaPrevia(0, "08:00", c, bea);
      const primero = await atender(0, "08:00", c, ana);
      const v1 = await vender({ reservaId: primero, pack: { packId: pack }, servicios: await comanda(primero, { sesionPack: "NUEVO" }), ...pagado });
      const its = await items(v1.id);
      assert.deepEqual(its.map(i => [i.tipo, i.subtotal.toFixed(2)]), [["SERVICIO", "0.00"], ["PACK", "300000.00"]]);
      const packClienteId = await propio(c), ventas = [v1.id];
      for (let s = 1; s <= 4; s++) {
        const r = await atender(s, "08:00", c, s % 2 ? bea : ana, { packs: [{ packClienteId }] });
        const v = await vender({ reservaId: r });
        assert.equal(v.estado, "COMPLETADA", "una sesión se cierra en $0");
        ventas.push(v.id);
      }
      // Compró en el local después de atenderse con Ana: el 25 % es de quien la atendió último.
      assert.deepEqual(await comisiones(ventas), [["SERVICIO", ana, "3000.00"], ["PACK", ana, "60000.00"], ["SERVICIO", bea, "3000.00"], ["SERVICIO", ana, "3000.00"], ["SERVICIO", bea, "3000.00"], ["SERVICIO", ana, "3000.00"]]);
      const f = await ficha(c);
      assert.deepEqual([f.estado, f.usadas, f.disponibles, f.total], ["TERMINADO", 5, 0, 5]);
      await assert.rejects(tomar(5, "08:00", c, ana, { packs: [{ packClienteId }] }), /ya no tiene sesiones/);
      const sexto = await atender(5, "08:00", c, ana);
      await assert.rejects(vender({ reservaId: sexto, servicios: await comanda(sexto, { sesionPack: packClienteId }) }), /ya no tiene sesiones/);
      await assert.rejects(db.sesionPack.create({ data: { organizacionId: O, packClienteId, numero: 6, estado: "USADA", reservaId: sexto, inicio: new Date() } }), "la base tampoco la deja pasar");
      const h = await historialCliente(db, R, O, c);
      assert.equal(h.visitas.flatMap(v => v.turnos.flatMap(x => x.servicios)).filter(x => x.sinCargo === "PACK").length, 5);
    });

    await t.test("no se usa vencido, y la vigencia corre desde el primer turno", async () => {
      const c = await clienta(), { packClienteId } = await comprar(c);
      assert.equal((await ficha(c)).vence, null, "sin turnos no corre");
      await atender(0, "09:00", c, ana, { packs: [{ packClienteId }] });
      assert.equal((await ficha(c)).vence, "2099-12-12");
      await assert.rejects(tomar(9, "09:00", c, ana, { packs: [{ packClienteId }] }), /vence el 12\/12\/2099/);
      const tarde = await atender(9, "09:00", c, ana);
      await assert.rejects(vender({ reservaId: tarde, servicios: await comanda(tarde, { sesionPack: packClienteId }) }), /vence/);
      const vencido = (await packsDeFicha(db, ADM, O, c, en(MARTES(10), "08:00")))[0]!;
      assert.deepEqual([vencido.estado, vencido.disponibles, vencido.vencidas], ["VENCIDO", 0, 4]);
    });

    await t.test("sin masajista previa no se paga el 25 %; administración puede asignarlo con motivo hasta que se liquide", async () => {
      const c = await clienta();
      await visitaPrevia(0, "09:00", c, cami, semi);
      const { ventaId } = await comprar(c);
      const [item] = await items(ventaId);
      assert.equal(item!.profesionalId, null, "la atendió una manicura, no una masajista");
      const hoy = aLocal(new Date(), TZ).fecha, p = { sedeId: centro, desde: hoy, hasta: hoy };
      const antes = await comisionesProfesional(db, ADM, O, { profesionalId: bea, ...p });
      assert.ok(!antes.servicios.some(s => s.ventaId === ventaId));
      await resumenComisionesSede(db, ADM, O, p);
      const q = await quienHizoVenta(db, ADM, O, ventaId);
      assert.deepEqual([q.servicios[0]!.esPack, q.servicios[0]!.profesionalId], [true, null]);
      const corregir = (figuraId: string | null, profesionalId: string, motivo = "La recomendó ella", quien = ADM) => corregirProfesionalVenta(db, quien, O, { ventaItemId: item!.id, figuraId, profesionalId, motivo });
      await assert.rejects(corregir(null, bea, ""), DatosInvalidos);
      await assert.rejects(corregir(null, bea, "x motivo", R), AccesoDenegado);
      await corregir(null, bea);
      const despues = await comisionesProfesional(db, ADM, O, { profesionalId: bea, ...p });
      const linea = despues.servicios.find(s => s.ventaId === ventaId)!;
      assert.deepEqual([linea.comision, linea.clienta], [6_000_000n, "Lucía"]);
      assert.equal(despues.resumen.realizados, antes.resumen.realizados, "vender un pack no es un servicio hecho");
      assert.ok(await db.auditLog.count({ where: { organizacionId: O, accion: "venta.corregirProfesional", entidadId: ventaId } }));
      const l = await propuestaLiquidacion(db, ADM, O, { ...p, profesionalId: bea });
      assert.ok(JSON.stringify(l, (_, v) => typeof v === "bigint" ? v.toString() : v).includes("Pack · Masajes 4 + 1"));
      await cargarLiquidacion(db, ADM, O, { ...p, profesionalId: bea });
      await assert.rejects(corregir(bea, ana), /ya está en una liquidación/);
      // Anulada la venta, se descuenta en la próxima.
      await anularVenta(db, ADM, O, ventaId, { motivo: "Se arrepintió", reponerStock: false });
      assert.equal((await packsDeFicha(db, ADM, O, c))[0]!.estado, "ANULADO");
    });

    await t.test("la comisión de la venta espera el pago completo", async () => {
      const c = await clienta();
      await visitaPrevia(1, "09:00", c, bea);
      const v = await vender({ pack: { packId: pack, clienteId: c }, medioPrecio: debito, cobros: [{ medio: debito, monto: "100000" }] });
      const packClienteId = await propio(c), hoy = aLocal(new Date(), TZ).fecha;
      const estado = async () => (await comisionesProfesional(db, ADM, O, { profesionalId: bea, desde: hoy, hasta: hoy })).servicios.find(s => s.ventaId === v.id)!.estado;
      assert.equal(await estado(), "PENDIENTE");
      await assert.rejects(tomar(0, "10:00", c, ana, { packs: [{ packClienteId }] }), /todavía no está pagado/);
      await registrarCobro(db, R, O, v.id, { medio: debito, monto: "200000", claveIdempotencia: randomUUID() });
      assert.equal(await estado(), "A_COBRAR");
      await tomar(0, "10:00", c, ana, { packs: [{ packClienteId }] });
    });

    await t.test("es personal y de la sede: ni otra clienta, ni otro servicio, ni otra organización", async () => {
      const c = await clienta(), { packClienteId } = await comprar(c), ajena = await clienta();
      await assert.rejects(tomar(0, "11:00", ajena, ana, { packs: [{ packClienteId }] }), /personal/);
      await assert.rejects(tomar(0, "11:00", null, ana, { packs: [{ packClienteId }] }), /ficha/);
      await assert.rejects(tomar(0, "11:00", c, ana, { packs: [{ packClienteId }], servicio: drenaje }), /es de Masaje/);
      await assert.rejects(vender({ pack: { packId: pack }, ...pagado }), /ficha de la clienta/);
      await assert.rejects(registrarVenta(db, R, O, { sedeId: a.sur.id, productos: [], cobros: [], claveIdempotencia: randomUUID(), pack: { packId: pack, clienteId: c } }), AccesoDenegado);
      await assert.rejects(packsDeFicha(db, otra.master.id, O, c), AccesoDenegado);
      const r = await atender(0, "11:00", ajena, ana);
      await assert.rejects(vender({ reservaId: r, servicios: await comanda(r, { sesionPack: packClienteId }) }), /personal/);
      assert.equal((await packsParaReservar(db, R, O, centro, c))[0]!.disponibles, 5);
    });

    await t.test("faltar pierde la sesión; cancelar a tiempo la conserva; tarde la pierde y se puede devolver", async () => {
      const c = await clienta(), { packClienteId } = await comprar(c), usar = { packs: [{ packClienteId }] };
      const falta = await tomar(0, "12:00", c, ana, usar);
      await marcarAusente(db, R, O, falta.reservaId, new Date(falta.inicio.getTime() + 3_600_000));
      assert.deepEqual([(await ficha(c)).perdidas, (await ficha(c)).disponibles], [1, 4]);
      const aTiempo = await tomar(1, "12:00", c, ana, usar);
      await cancelarReservaDeCliente(db, O, c, aTiempo.reservaId, { minutos: 30, canal: "PORTAL" }, diaAntes(aTiempo.inicio));
      assert.equal((await ficha(c)).disponibles, 4);
      const tarde = await tomar(2, "12:00", c, ana, usar);
      await cancelarReserva(db, R, O, tarde.reservaId, "Avisó sobre la hora", new Date(tarde.inicio.getTime() - 5 * 60_000));
      const f = await ficha(c), perdida = f.turnos.find(x => x.reservaId === tarde.reservaId)!;
      assert.deepEqual([f.perdidas, f.disponibles, perdida.motivo], [2, 3, "Canceló fuera del plazo"]);
      await assert.rejects(devolverSesion(db, R, O, perdida.id, "Fue el local"), AccesoDenegado, "recepción no");
      await assert.rejects(devolverSesion(db, ADM, O, perdida.id, " "), DatosInvalidos);
      await devolverSesion(db, ADM, O, perdida.id, "Fue el local");
      assert.equal((await ficha(c)).disponibles, 4);
      await assert.rejects(devolverSesion(db, ADM, O, perdida.id, "Fue el local"), /Solo se devuelve/);
    });

    await t.test("reprogramar muda la sesión y respeta el vencimiento", async () => {
      const c = await clienta(), { packClienteId } = await comprar(c);
      await atender(0, "13:00", c, ana, { packs: [{ packClienteId }] });
      const r = await tomar(1, "13:00", c, ana, { packs: [{ packClienteId }] });
      const mover = (semana: number) => reprogramarReserva(db, R, O, r.reservaId, { fecha: MARTES(semana), inicio: en(MARTES(semana), "13:00") }, diaAntes(r.inicio));
      await assert.rejects(mover(9), /vence/);
      const nueva = await mover(2);
      const s = (await ficha(c)).turnos.filter(x => x.estado === "RESERVADA");
      assert.deepEqual(s.map(x => [x.numero, x.reservaId, x.inicio.getTime()]), [[2, nueva.reservaId, en(MARTES(2), "13:00").getTime()]]);
    });

    await t.test("dos turnos simultáneos no usan la misma última sesión", async () => {
      const c = await clienta(), { packClienteId } = await comprar(c), usar = { packs: [{ packClienteId }] };
      for (let s = 0; s < 4; s++) await tomar(s, "14:00", c, ana, usar);
      const r = await Promise.allSettled([tomar(4, "14:00", c, ana, usar), tomar(4, "15:00", c, bea, usar, db2)]);
      assert.deepEqual(r.map(x => x.status).sort(), ["fulfilled", "rejected"]);
      assert.equal(await db.sesionPack.count({ where: { packClienteId, estado: { not: "LIBERADA" } } }), 5);
    });

    await t.test("anular: el cobro de una sesión se rehace; la venta del pack, solo si no se usó en otra visita", async () => {
      const c = await clienta(), r0 = await atender(0, "16:00", c, ana);
      const v0 = await vender({ reservaId: r0, pack: { packId: pack }, servicios: await comanda(r0, { sesionPack: "NUEVO" }), ...pagado });
      const packClienteId = await propio(c), r1 = await atender(1, "16:00", c, bea, { packs: [{ packClienteId }] }), v1 = await vender({ reservaId: r1 });
      await assert.rejects(anularVenta(db, ADM, O, v0.id, { motivo: "Error", reponerStock: false }), /ya se usó en otra visita/);
      await anularVenta(db, ADM, O, v1.id, { motivo: "Error de carga", reponerStock: false });
      assert.equal((await ficha(c)).usadas, 2, "se hizo: sigue usada");
      const p = await prepararVenta(db, R, O, centro, r1);
      assert.equal(p.packs.clienta[0]!.reservaItemId, p.turno!.items[0]!.reservaItemId);
      const v2 = await vender({ reservaId: r1 });
      assert.equal((await obtenerVenta(db, R, O, v2.id)).items[0]!.sesionPack!.numero, 2);
      await assert.rejects(cambiarPrecioVenta(db, ADM, O, v0.id, { medioPrecio: null, claveIdempotencia: randomUUID() }), DatosInvalidos);
      // Cobrarla sin el pack devuelve la sesión.
      await anularVenta(db, ADM, O, v2.id, { motivo: "Lo paga aparte", reponerStock: false });
      await vender({ reservaId: r1, servicios: await comanda(r1, {}), ...pagado });
      assert.deepEqual([(await ficha(c)).usadas, (await ficha(c)).disponibles], [1, 4]);
      const reservado = await tomar(2, "16:00", c, ana, { packs: [{ packClienteId }] });
      await anularVenta(db, ADM, O, v0.id, { motivo: "Se arrepintió", reponerStock: false });
      const f = await ficha(c);
      assert.deepEqual([f.estado, f.turnos.find(x => x.reservaId === reservado.reservaId)!.estado], ["ANULADO", "LIBERADA"]);
    });

    await t.test("portal: solo el primer turno, sin seña, y se paga completo en el local", async () => {
      const cuando = diaAntes(en(MARTES(0), "17:00")), email = `portal-${O}@example.invalid`;
      const [ofrecido] = await packsPublicos(db, centro);
      assert.deepEqual([ofrecido!.sesiones, ofrecido!.total, ofrecido!.preciosMedio[0]!.precio], ["4 + 1", 5, "240000.00"]);
      const reservar = (hhmm: string, packId?: string, servicioId = masaje) => crearReservaPublica(db, { claveIdempotencia: randomUUID(), solicitud: { sedeId: centro, fecha: MARTES(0), inicio: en(MARTES(0), hhmm).toISOString(), items: [{ servicioId, profesionalId: ana }], cliente: { nombre: "Paula", email, telefono: "+54 9 11 5555-0101" }, aceptaTerminos: true, ...(packId ? { packId } : {}) } }, cuando);
      const r = await reservar("17:00", pack);
      assert.equal(r.codigo, 201, JSON.stringify(r.cuerpo));
      const cuerpo = r.cuerpo as { reservaId: string; estado: string; sena: string; token: string };
      assert.deepEqual([cuerpo.estado, cuerpo.sena], ["CONFIRMADA", "0.00"]);
      assert.deepEqual((await consultarReservaPublica(db, cuerpo.token, cuando)).pack, { nombre: "Masajes 4 + 1", sesiones: "4 + 1", precio: "300000.00" });
      assert.match(JSON.stringify((await reservar("18:00", pack)).cuerpo), /Ya tenés un pack reservado/);
      assert.equal((await reservar("18:00", pack, drenaje)).codigo, 422);
      const c = (await db.reserva.findUniqueOrThrow({ where: { id: cuerpo.reservaId } })).clienteId!, packClienteId = await propio(c);
      await assert.rejects(tomar(1, "17:00", c, ana, { packs: [{ packClienteId }] }), /todavía no está pagado/);
      await marcarAtendida(db, R, O, cuerpo.reservaId, en(MARTES(0), "17:00"));
      const prep = await prepararVenta(db, R, O, centro, cuerpo.reservaId);
      assert.deepEqual([prep.packs.clienta[0]!.porPagar, prep.packs.clienta[0]!.precio], [true, "300000.00"]);
      const v = await vender({ reservaId: cuerpo.reservaId, pack: { packClienteId }, servicios: await comanda(cuerpo.reservaId, { sesionPack: "NUEVO" }), ...pagado });
      const its = await items(v.id);
      assert.deepEqual(its.map(i => [i.tipo, i.profesionalId]), [["SERVICIO", ana], ["PACK", null]], "compró antes de atenderse: nadie la había atendido");
      // Anularla la deja como estaba: sin pagar y con su turno.
      await anularVenta(db, ADM, O, v.id, { motivo: "Error de medio", reponerStock: false });
      assert.deepEqual([(await ficha(c)).estado, (await ficha(c)).usadas], ["SIN_PAGAR", 1]);
      await vender({ reservaId: cuerpo.reservaId, pack: { packClienteId }, servicios: await comanda(cuerpo.reservaId, { sesionPack: "NUEVO" }), ...pagado });
      assert.equal((await ficha(c)).estado, "VIGENTE");
    });

    await t.test("portal: si no viene o cancela, el pack impago se da de baja; si no lo quiere, se cobra el servicio", async () => {
      const armar = async (hhmm: string) => {
        const inicio = en(MARTES(3), hhmm);
        const r = await crearReservaPublica(db, { claveIdempotencia: randomUUID(), solicitud: { sedeId: centro, fecha: MARTES(3), inicio: inicio.toISOString(), items: [{ servicioId: masaje, profesionalId: ana }], cliente: { nombre: "Paula", email: `p${hhmm.slice(0, 2)}-${O}@example.invalid`, telefono: "+54 9 11 5555-0101" }, aceptaTerminos: true, packId: pack } }, diaAntes(inicio));
        const id = (r.cuerpo as { reservaId: string }).reservaId;
        return { id, inicio, c: (await db.reserva.findUniqueOrThrow({ where: { id } })).clienteId! };
      };
      const x = await armar("18:00");
      await cancelarReserva(db, R, O, x.id, "No puede", diaAntes(x.inicio));
      assert.equal((await ficha(x.c)).estado, "ANULADO");
      const y = await armar("19:00");
      await marcarAtendida(db, R, O, y.id, y.inicio);
      const v = await vender({ reservaId: y.id, servicios: await comanda(y.id, {}), ...pagado });
      assert.equal((await items(v.id))[0]!.subtotal.toFixed(2), "75000.00");
      assert.equal((await ficha(y.c)).estado, "ANULADO");
    });

    await t.test("editar el pack no cambia los vendidos; reportes y listado los muestran aparte", async () => {
      const c = await clienta(), { packClienteId } = await comprar(c);
      await guardarPack(db, ADM, O, centro, { ...datos, sesionesPagas: "2", precio: "150000", comisionSesion: "" }, pack);
      const vendido = await db.packCliente.findUniqueOrThrow({ where: { id: packClienteId } });
      assert.deepEqual([vendido.sesionesPagas, vendido.precio.toFixed(2), vendido.comisionSesionPct!.toFixed(2)], [4, "300000.00", "5.00"]);
      await assert.rejects(db.packCliente.update({ where: { id: packClienteId }, data: { precio: "1" } }), "la base tampoco");
      const hoy = aLocal(new Date(), TZ).fecha, rep = await reporteSede(db, ADM, O, { sedeId: centro, desde: hoy, hasta: hoy });
      assert.ok((rep.ventas.packs ?? 0n) > 0n);
      const lista = await packsDeSede(db, R, O, centro);
      assert.ok(lista.some(p => p.id === packClienteId && p.cliente.id === c));
      await guardarPack(db, ADM, O, centro, { ...datos, activo: false }, pack);
      assert.deepEqual(await packsPublicos(db, centro), []);
      await assert.rejects(vender({ pack: { packId: pack, clienteId: c }, ...pagado }), /ya no está a la venta/);
    });
  } finally { await db.$disconnect(); await db2.$disconnect(); }
});

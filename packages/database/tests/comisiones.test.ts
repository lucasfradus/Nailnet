import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, aUtc } from "@nailnet/domain/agenda";
import { hashPassword } from "@nailnet/domain/credenciales";
import { camposServicios } from "@nailnet/domain/ficha-staff";
import { createDatabase } from "../src/client.ts";
import { DatosInvalidos } from "../src/access.ts";
import { crearCategoria, guardarServicio, guardarServicioSede } from "../src/catalogo.ts";
import { actualizarConfiguracionOrganizacion } from "../src/configuracion.ts";
import { comisionesProfesional, desvincularUsuarioProfesional, eliminarReglaComision, guardarReglaComision, invitarProfesional, obtenerReglasComision, reemplazarReglasComision, restablecerProfesional, resumenComisionesSede, vincularUsuarioProfesional } from "../src/comisiones.ts";
import { guardarMediosPago, listarMediosPago } from "../src/medios-pago.ts";
import { crearProfesional, guardarHabilidades, guardarHorarioProfesional, guardarHorarioSede, semanaDesdeTextos, vincularSede } from "../src/profesionales.ts";
import { marcarAtendida, tomarTurno } from "../src/reservas.ts";
import { anularVenta, cambiarPrecioVenta, obtenerVenta, prepararVenta, registrarCobro, registrarVenta } from "../src/ventas.ts";
import { crearFixture } from "../prisma/fixture.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13"; // martes
const en = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return aUtc(FECHA, h! * 60 + m!, TZ); };
const ahora = new Date("2099-10-01T12:00:00Z");
const $ = (pesos: number) => BigInt(pesos) * 100n;

test("comisiones de las profesionales (L01, doc 33)", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const M = a.master.id, O = a.org.id, R = a.recepcion.id, ADM = a.admin.id, centro = a.centro.id;
    const nails = (await crearCategoria(db, M, O, "Nails"))!.id;
    const nuevoServicio = async (nombre: string) => (await guardarServicio(db, M, O, { categoriaId: nails, nombre, duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [] }))!.id;
    const semi = await nuevoServicio("Semi"), kapping = await nuevoServicio("Kapping");
    // Efectivo −10 % con redondeo a $100 hacia abajo; Kapping tiene precio fijo en efectivo.
    const medios = (await listarMediosPago(db, M, O, centro)).medios;
    await guardarMediosPago(db, M, O, centro, { medios: medios.map((m, i) => ({ id: m.id, nombre: m.nombre, ajuste: m.tipo === "EFECTIVO" ? "-10" : "0", habilitado: m.habilitado, orden: i + 1 })), redondeo: { paso: "100", sentido: "ABAJO" } });
    const efectivo = medios.find(m => m.tipo === "EFECTIVO")!.id;
    const sinSena = { habilitado: true, duracionMinutos: null, sena: null, reservableOnline: true };
    await guardarServicioSede(db, M, O, centro, semi, { ...sinSena, precio: "15500" });
    await guardarServicioSede(db, M, O, centro, kapping, { ...sinSena, precio: "10000", preciosMedio: [{ medioPagoId: efectivo, precio: "8000" }] });
    await guardarHorarioSede(db, M, O, centro, semanaDesdeTextos({ 2: "09:00-20:00" }));
    await actualizarConfiguracionOrganizacion(db, M, O, { pasoGrillaMinutos: 60 });
    const ana = (await crearProfesional(db, M, O, centro, { nombre: "Ana", apellido: "Pérez" })).id;
    const bea = (await crearProfesional(db, M, O, centro, { nombre: "Bea" })).id;
    for (const p of [ana, bea]) {
      await guardarHabilidades(db, M, O, p, { skillIds: [], servicioIds: [semi, kapping] });
      await guardarHorarioProfesional(db, M, O, p, centro, semanaDesdeTextos({ 2: "09:00-18:00" }));
    }
    const turno = async (hhmm: string, items: { servicioId: string; profesionalId: string }[]) => {
      const { reservaId } = await tomarTurno(db, R, O, { sedeId: centro, fecha: FECHA, canal: "RECEPCION", clienteProvisional: "Lucía", items, inicio: en(hhmm) }, ahora);
      await marcarAtendida(db, R, O, reservaId, en(hhmm));
      return reservaId;
    };
    const hoy = aLocal(new Date(), TZ).fecha;
    const periodo = { desde: hoy, hasta: hoy };

    await t.test("reglas: por categoría y por servicio; solo la administración las configura", async () => {
      await guardarReglaComision(db, ADM, O, ana, { objetivo: `categoria:${nails}`, porcentaje: "30" });
      const r = await guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${kapping}`, porcentaje: "40" });
      assert.equal(r.nueva, true);
      assert.equal((await guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${kapping}`, porcentaje: "40" })).nueva, false, "guardar de nuevo actualiza");
      await assert.rejects(guardarReglaComision(db, R, O, ana, { objetivo: `servicio:${semi}`, porcentaje: "30" }), AccesoDenegado, "recepción");
      await assert.rejects(guardarReglaComision(db, a.profesional.id, O, ana, { objetivo: `servicio:${semi}`, porcentaje: "30" }), AccesoDenegado, "la profesional");
      await assert.rejects(guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${semi}`, porcentaje: "0" }), DatosInvalidos);
      await assert.rejects(guardarReglaComision(db, ADM, O, ana, { objetivo: `servicio:${randomUUID()}`, porcentaje: "30" }), AccesoDenegado, "servicio inexistente");
      const otra = await crearFixture(db);
      await assert.rejects(guardarReglaComision(db, otra.master.id, otra.org.id, ana, { objetivo: `servicio:${semi}`, porcentaje: "30" }), AccesoDenegado, "otra organización");
      const reglas = await obtenerReglasComision(db, ADM, O, ana);
      assert.deepEqual(reglas.reglas.map(x => [x.nombre, x.tipo, x.porcentaje]), [["Nails", "categoria", 3000n], ["Kapping", "servicio", 4000n]]);
      assert.equal(reglas.editable, true);
    });

    await t.test("reemplazar todas las reglas de una vez (tabla por categoría, doc 34)", async () => {
      const resumen = async () => (await obtenerReglasComision(db, ADM, O, ana)).reglas.map(x => [x.nombre, x.porcentaje]);
      await reemplazarReglasComision(db, ADM, O, ana, [{ objetivo: `categoria:${nails}`, porcentaje: "25" }, { objetivo: `servicio:${semi}`, porcentaje: "35,5" }]);
      assert.deepEqual(await resumen(), [["Nails", 2500n], ["Semi", 3550n]], "la de Kapping se fue: no vino en la tabla");
      // Todo o nada: un error no deja reglas a medias.
      await assert.rejects(reemplazarReglasComision(db, ADM, O, ana, [{ objetivo: `servicio:${semi}`, porcentaje: "30" }, { objetivo: `servicio:${semi}`, porcentaje: "40" }]), /repetida/);
      await assert.rejects(reemplazarReglasComision(db, ADM, O, ana, [{ objetivo: `servicio:${kapping}`, porcentaje: "150" }]), DatosInvalidos);
      await assert.rejects(reemplazarReglasComision(db, ADM, O, ana, [{ objetivo: `servicio:${randomUUID()}`, porcentaje: "30" }]), AccesoDenegado);
      await assert.rejects(reemplazarReglasComision(db, R, O, ana, []), AccesoDenegado, "recepción no configura comisiones");
      assert.deepEqual(await resumen(), [["Nails", 2500n], ["Semi", 3550n]]);
      await reemplazarReglasComision(db, ADM, O, ana, []);
      assert.deepEqual(await resumen(), [], "sin % no va a comisión");
      // Las de antes, para los casos que siguen.
      await reemplazarReglasComision(db, ADM, O, ana, [{ objetivo: `categoria:${nails}`, porcentaje: "30" }, { objetivo: `servicio:${kapping}`, porcentaje: "40" }]);
    });

    await t.test("la ficha guarda lo que muestra y no pierde lo que no muestra (doc 59)", async () => {
      const cat = (await crearCategoria(db, M, O, "Ficha"))!.id;
      const alta = async (nombre: string, extra = {}) => (await guardarServicio(db, M, O, { categoriaId: cat, nombre, duracionMinutos: 60, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, sena: { tipo: "NINGUNA", valor: null }, activo: true, consentimientos: [], skillIds: [], recursos: [], ...extra }))!.id;
      const x = await alta("Uno"), y = await alta("Dos"), viejo = await alta("Discontinuado");
      const eva = (await crearProfesional(db, M, O, centro, { nombre: "Eva" })).id;
      await guardarHabilidades(db, ADM, O, eva, { skillIds: [], servicioIds: [x, y, viejo] });
      await reemplazarReglasComision(db, ADM, O, eva, [{ objetivo: `categoria:${cat}`, porcentaje: "30" }, { objetivo: `servicio:${y}`, porcentaje: "45" }, { objetivo: `servicio:${viejo}`, porcentaje: "50" }]);
      await db.servicio.update({ where: { id: viejo }, data: { activo: false } });
      const estado = async () => ({
        servicios: (await db.profesionalServicio.findMany({ where: { profesionalId: eva } })).map(s => s.servicioId).sort(),
        reglas: Object.fromEntries((await db.reglaComision.findMany({ where: { profesionalId: eva } })).map(r => [r.servicioId ?? r.categoriaId, r.porcentaje.toFixed(2)])),
      });
      // Lo que arma la pantalla: solo los servicios activos, todos aunque la categoría esté cerrada o filtrada.
      const categorias = [{ id: cat, nombre: "Ficha", servicios: [{ id: x, nombre: "Uno" }, { id: y, nombre: "Dos" }] }];
      const guardar = async (habilitados: string[], porcentajes: Record<string, string>) => {
        const e = camposServicios(categorias, new Set(habilitados), porcentajes);
        await guardarHabilidades(db, ADM, O, eva, { skillIds: [], servicioIds: e.servicioIds, vistos: e.vistos.filter(o => o.startsWith("servicio:")).map(o => o.slice(9)) });
        await reemplazarReglasComision(db, ADM, O, eva, e.reglas, e.vistos);
      };
      const antes = await estado();
      await guardar([x, y], { [`categoria:${cat}`]: "30", [`servicio:${y}`]: "45" });
      assert.deepEqual(await estado(), antes, "guardar sin tocar nada no cambia nada");
      await guardar([x], { [`categoria:${cat}`]: "35" });
      assert.deepEqual(await estado(), { servicios: [x, viejo].sort(), reglas: { [cat]: "35.00", [viejo]: "50.00" } }, "se quita lo destildado; el inactivo conserva habilitación y %");
      await assert.rejects(reemplazarReglasComision(db, ADM, O, eva, [{ objetivo: `servicio:${x}`, porcentaje: "150" }], [`servicio:${x}`]), DatosInvalidos);
      await assert.rejects(reemplazarReglasComision(db, R, O, eva, [], [`categoria:${cat}`]), AccesoDenegado);
      // Un objetivo que se manda sin declararlo visto igual reemplaza al suyo, sin duplicarlo.
      await reemplazarReglasComision(db, ADM, O, eva, [{ objetivo: `servicio:${viejo}`, porcentaje: "20" }], []);
      assert.deepEqual((await estado()).reglas, { [cat]: "35.00", [viejo]: "20.00" });
      await db.profesional.update({ where: { id: eva }, data: { activo: false } }); // fuera del resumen de la sede
    });

    let cobrada = "", pendiente = "";
    await t.test("al vender se congela el precio en efectivo y el porcentaje, aunque se pague con tarjeta", async () => {
      const r1 = await turno("10:00", [{ servicioId: semi, profesionalId: ana }]);
      cobrada = (await registrarVenta(db, R, O, { sedeId: centro, reservaId: r1, productos: [], cobros: [{ medio: "TARJETA_DEBITO", monto: "15500" }], claveIdempotencia: randomUUID() })).id;
      const items = await db.ventaItem.findMany({ where: { ventaId: cobrada } });
      assert.equal(items[0]!.precioEfectivo!.toFixed(2), "13900.00", "15.500 −10 % = 13.950 → 13.900");
      assert.equal(items[0]!.comisionPct!.toFixed(2), "30.00");
    });

    await t.test("bonificado: precio 0 con motivo; la profesional sin regla no va a comisión", async () => {
      const r2 = await turno("12:00", [{ servicioId: kapping, profesionalId: ana }, { servicioId: semi, profesionalId: bea }]);
      const base = { sedeId: centro, reservaId: r2, productos: [], cobros: [], claveIdempotencia: randomUUID() };
      await assert.rejects(registrarVenta(db, R, O, { ...base, servicios: [{ servicioId: kapping, profesionalId: ana }, { servicioId: semi, profesionalId: ana, bonificado: true, motivoBonificacion: "" }] }), /motivo de la bonificación/);
      await assert.rejects(registrarVenta(db, R, O, { ...base, servicios: [{ servicioId: semi, profesionalId: ana, bonificado: true, motivoBonificacion: "Mal hecho", bonificaProfesionalId: randomUUID() }] }), AccesoDenegado);
      // Doc 49: $0 a mano en un servicio con precio no se acepta: si no se cobra, es una bonificación con motivo.
      for (const precio of ["0", "0,00"]) await assert.rejects(registrarVenta(db, R, O, { ...base, servicios: [{ servicioId: kapping, profesionalId: ana }, { servicioId: semi, profesionalId: ana, precio }] }), /quedó en \$0: si no se le cobra, usá «Bonificar»/);
      const v = await registrarVenta(db, R, O, { ...base, servicios: [
        { servicioId: kapping, profesionalId: ana },
        { servicioId: semi, profesionalId: ana, precio: "9999", bonificado: true, motivoBonificacion: "Trabajo mal realizado por otra profesional", bonificaProfesionalId: bea },
        { servicioId: semi, profesionalId: bea },
      ] });
      pendiente = v.id;
      assert.equal(v.saldo, "25500.00", "el bonificado no se cobra: 10.000 + 15.500");
      const detalle = await obtenerVenta(db, R, O, v.id);
      assert.deepEqual(detalle.items[1]!.bonificacion, { motivo: "Trabajo mal realizado por otra profesional", trabajoDe: "Bea" });
      assert.equal(detalle.items[1]!.precioUnitario, "0.00");
    });

    await t.test("comisiones de una profesional: a cobrar, pendientes y bonificados", async () => {
      const c = await comisionesProfesional(db, ADM, O, { profesionalId: ana, ...periodo });
      assert.equal(c.resumen.realizados, 3);
      assert.deepEqual(c.resumen.aCobrar, { servicios: 1, base: $(13_900), comision: $(4_170) });
      assert.deepEqual(c.resumen.pendientes, { servicios: 2, comision: $(7_370) }, "Kapping: fijo en efectivo 8.000 × 40 %; el bonificado: 13.900 × 30 %");
      assert.equal(c.resumen.bonificados, 1);
      assert.deepEqual(c.servicios.map(s => [s.servicio, s.estado, s.comision]).sort(), [["Kapping", "PENDIENTE", $(3_200)], ["Semi", "A_COBRAR", $(4_170)], ["Semi", "PENDIENTE", $(4_170)]]);
      assert.ok(c.servicios.every(s => s.ventaId), "la administración ve el vínculo a la venta");
      const b = await comisionesProfesional(db, ADM, O, { profesionalId: bea, ...periodo });
      assert.deepEqual([b.resumen.realizados, b.resumen.sinComision, b.resumen.aCobrar.comision], [1, 1, 0n]);
    });

    await t.test("cobrar el saldo pasa lo pendiente a cobrar; anular la saca", async () => {
      await registrarCobro(db, R, O, pendiente, { medio: "TARJETA_CREDITO", monto: "25500", claveIdempotencia: randomUUID() });
      assert.equal((await comisionesProfesional(db, ADM, O, { profesionalId: ana, ...periodo })).resumen.aCobrar.comision, $(11_540));
      // Cambiar la regla no toca lo ya vendido.
      await guardarReglaComision(db, ADM, O, ana, { objetivo: `categoria:${nails}`, porcentaje: "50" });
      assert.equal((await comisionesProfesional(db, ADM, O, { profesionalId: ana, ...periodo })).resumen.aCobrar.comision, $(11_540));
      await anularVenta(db, R, O, cobrada, { motivo: "Cargada por error", reponerStock: false });
      const c = await comisionesProfesional(db, ADM, O, { profesionalId: ana, ...periodo });
      assert.deepEqual([c.resumen.realizados, c.resumen.aCobrar.comision], [2, $(7_370)]);
    });

    await t.test("resumen de la sede", async () => {
      const r = await resumenComisionesSede(db, ADM, O, { sedeId: centro, ...periodo });
      assert.deepEqual(r.profesionales.map(p => [p.nombre, p.resumen.aCobrar.comision, p.resumen.bonificados]), [["Ana Pérez", $(7_370), 1], ["Bea", 0n, 0]]);
      assert.equal(r.total.aCobrar, $(7_370));
      await assert.rejects(resumenComisionesSede(db, R, O, { sedeId: centro, ...periodo }), AccesoDenegado, "recepción no ve comisiones");
      await assert.rejects(resumenComisionesSede(db, ADM, O, { sedeId: a.norte.id, ...periodo }), AccesoDenegado, "admin de Centro en Norte");
      await assert.rejects(resumenComisionesSede(db, ADM, O, { sedeId: centro, desde: hoy, hasta: "2000-01-01" }), DatosInvalidos);
    });

    await t.test("la profesional con usuario ve solo las suyas", async () => {
      const P = a.profesional.id;
      await assert.rejects(comisionesProfesional(db, P, O, periodo), AccesoDenegado, "sin ficha vinculada");
      // El acceso lo da el master o quien administra todas las sedes de la profesional (decisión del 2026-12-05).
      await vincularSede(db, M, O, ana, a.norte.id, true);
      await assert.rejects(vincularUsuarioProfesional(db, ADM, O, ana, a.profesional.email), /todas las sedes/, "Ana también trabaja en Norte");
      assert.equal((await obtenerReglasComision(db, ADM, O, ana)).acceso, false);
      assert.equal((await obtenerReglasComision(db, a.franquiciado.id, O, ana)).acceso, true, "el franquiciado de Centro y Norte");
      await assert.rejects(vincularUsuarioProfesional(db, R, O, ana, a.profesional.email), AccesoDenegado);
      await vincularSede(db, M, O, ana, a.norte.id, false);
      assert.equal((await obtenerReglasComision(db, ADM, O, ana)).acceso, true, "una sede que dejó no cuenta");
      await vincularUsuarioProfesional(db, ADM, O, ana, a.profesional.email);
      // Sin contraseña: la invitación (sin envío de emails vuelve el enlace una sola vez).
      const inv = await invitarProfesional(db, ADM, O, ana);
      assert.equal(inv.email, a.profesional.email);
      assert.ok(inv.token);
      assert.ok(await db.auditLog.findFirst({ where: { organizacionId: O, actorId: ADM, accion: "usuario.invitar", entidadId: P } }));
      const propia = await comisionesProfesional(db, P, O, periodo);
      assert.equal(propia.profesional.nombre, "Ana Pérez");
      assert.equal(propia.propia, true);
      assert.ok(propia.servicios.every(s => s.ventaId === null), "la profesional no abre la venta");
      assert.equal((await comisionesProfesional(db, P, O, { profesionalId: ana, ...periodo })).propia, true);
      await assert.rejects(comisionesProfesional(db, P, O, { profesionalId: bea, ...periodo }), AccesoDenegado, "la de otra");
      // Restablecer la contraseña desde la ficha (2026-12-15): solo con la cuenta ya activada, y lo pide quien da el acceso.
      await assert.rejects(restablecerProfesional(db, ADM, O, ana), /todavía no activó/);
      await db.usuario.update({ where: { id: P }, data: { passwordHash: await hashPassword("una contraseña de prueba larga") } });
      await assert.rejects(restablecerProfesional(db, R, O, ana), AccesoDenegado, "recepción no");
      const res = await restablecerProfesional(db, ADM, O, ana);
      assert.equal(res.email, a.profesional.email);
      assert.ok(res.token, "sin envío de emails vuelve el token (para la consola del servidor)");
      assert.ok(await db.auditLog.findFirst({ where: { organizacionId: O, actorId: ADM, accion: "usuario.restablecer", entidadId: P } }));
      await vincularSede(db, M, O, ana, a.norte.id, true);
      await assert.rejects(restablecerProfesional(db, ADM, O, ana), /todas las sedes/, "si también trabaja en Norte, no la administra Centro");
      await restablecerProfesional(db, a.franquiciado.id, O, ana);
      await vincularSede(db, M, O, ana, a.norte.id, false);
      await assert.rejects(vincularUsuarioProfesional(db, M, O, bea, a.profesional.email), /ya está vinculado a Ana Pérez/);
      // Un email nuevo crea el usuario con el rol Profesional.
      const { usuarioId } = await vincularUsuarioProfesional(db, M, O, bea, `bea-${O}@example.invalid`);
      assert.equal((await db.asignacionRol.findFirst({ where: { organizacionId: O, usuarioId } }))?.rol, "PROFESIONAL");
      assert.equal((await obtenerReglasComision(db, M, O, bea)).usuario?.activado, false);
      await desvincularUsuarioProfesional(db, ADM, O, ana);
      await assert.rejects(comisionesProfesional(db, P, O, periodo), AccesoDenegado);
      assert.equal(await db.asignacionRol.count({ where: { organizacionId: O, usuarioId: P, rol: "PROFESIONAL" } }), 0, "quitar el acceso revoca el rol");
      await assert.rejects(invitarProfesional(db, ADM, O, ana), /Todavía no tiene acceso/);
      // Un usuario con otros roles (recepción) recibe el rol Profesional, pero se invita desde Usuarios y, al
      // quitarle el acceso, conserva sus otros roles.
      await vincularUsuarioProfesional(db, ADM, O, ana, a.recepcion.email);
      await assert.rejects(invitarProfesional(db, ADM, O, ana), /otros roles/);
      await assert.rejects(restablecerProfesional(db, ADM, O, ana), /otros roles/);
      await desvincularUsuarioProfesional(db, ADM, O, ana);
      const rolesRecepcion = await db.asignacionRol.findMany({ where: { organizacionId: O, usuarioId: a.recepcion.id }, select: { rol: true } });
      assert.ok(rolesRecepcion.length > 0 && rolesRecepcion.every(x => x.rol === "RECEPCIONISTA"));
    });

    await t.test("eliminar una regla", async () => {
      const [regla] = (await obtenerReglasComision(db, M, O, ana)).reglas;
      await assert.rejects(eliminarReglaComision(db, R, O, regla!.id), AccesoDenegado);
      await eliminarReglaComision(db, ADM, O, regla!.id);
      assert.equal((await obtenerReglasComision(db, M, O, ana)).reglas.length, 1);
    });

    await t.test("la base rechaza un bonificado con precio o sin motivo", async () => {
      const item = await db.ventaItem.findFirstOrThrow({ where: { ventaId: pendiente, bonificado: false, tipo: "SERVICIO" } });
      const copia = { organizacionId: O, ventaId: pendiente, posicion: 90, tipo: "SERVICIO" as const, servicioId: item.servicioId, profesionalId: item.profesionalId, descripcion: "x", cantidad: "1", precioUnitario: "100", subtotal: "100" };
      await assert.rejects(db.ventaItem.create({ data: { ...copia, bonificado: true, motivoBonificacion: "Mal hecho" } }), /VentaItem_bonificacion/);
      await assert.rejects(db.ventaItem.create({ data: { ...copia, precioUnitario: "0", subtotal: "0", bonificado: true } }), /VentaItem_bonificacion/);
      await assert.rejects(db.ventaItem.create({ data: { ...copia, motivoBonificacion: "sin marcar" } }), /VentaItem_bonificacion/);
    });

    await t.test("cobro con medio (D22): el precio fijo del servicio gana; un bonificado sigue en 0 al cambiar el precio", async () => {
      const r = await turno("15:00", [{ servicioId: kapping, profesionalId: ana }, { servicioId: semi, profesionalId: bea }]);
      const items = await db.reservaItem.findMany({ where: { reservaId: r }, orderBy: { posicion: "asc" } });
      const venta = await registrarVenta(db, R, O, {
        sedeId: centro, reservaId: r, productos: [], medioPrecio: efectivo, cobros: [], claveIdempotencia: randomUUID(),
        servicios: [
          { servicioId: kapping, profesionalId: ana, reservaItemId: items[0]!.id },
          { servicioId: semi, profesionalId: bea, reservaItemId: items[1]!.id },
          { servicioId: semi, profesionalId: ana, bonificado: true, motivoBonificacion: "Retoque en garantía" },
        ],
      });
      const v = await obtenerVenta(db, R, O, venta.id);
      // Kapping: fijo $8.000 en efectivo (no 10.000 −10 % = 9.000). Semi: 15.500 −10 % → 13.900. Bonificado: 0.
      assert.deepEqual(v.items.map(i => [i.precioLista, i.precioMedio, i.precioUnitario]), [["10000.00", "8000.00", "8000.00"], ["15500.00", "13900.00", "13900.00"], ["15500.00", "13900.00", "0.00"]]);
      assert.equal(v.total, "21900.00");
      assert.equal(v.opcionesPrecio.find(o => o.nombre === "Débito")?.total, "25500.00", "con débito: listas, el bonificado sigue en 0");
      const otra = await cambiarPrecioVenta(db, R, O, venta.id, { medioPrecio: null, claveIdempotencia: randomUUID() });
      const l = await obtenerVenta(db, R, O, otra.id);
      assert.deepEqual(l.items.map(i => [i.precioUnitario, !!i.bonificacion]), [["10000.00", false], ["15500.00", false], ["0.00", true]]);
      assert.equal(l.items[2]!.bonificacion!.motivo, "Retoque en garantía");
    });

    await t.test("cobrar a nombre de alguien distinto del turno pide el motivo y queda en la auditoría (doc 57)", async () => {
      const auditoria = async (ventaId: string) => (await db.auditLog.findFirstOrThrow({ where: { organizacionId: O, accion: "venta.registrar", entidadId: ventaId } })).datos as Record<string, unknown>;
      const r = await turno("16:00", [{ servicioId: semi, profesionalId: ana }]);
      const item = (await db.reservaItem.findFirstOrThrow({ where: { reservaId: r } })).id;
      const base = { sedeId: centro, reservaId: r, productos: [], cobros: [], claveIdempotencia: randomUUID() };
      const conBea = { servicioId: semi, profesionalId: bea, reservaItemId: item };
      await assert.rejects(registrarVenta(db, R, O, { ...base, servicios: [conBea] }), /«Semi» estaba a nombre de Ana Pérez\. Indicá por qué cambia/);
      await assert.rejects(registrarVenta(db, R, O, { ...base, servicios: [{ ...conBea, motivoCambioProfesional: "  a " }] }), /Indicá por qué cambia/);
      await assert.rejects(registrarVenta(db, R, O, { ...base, servicios: [{ ...conBea, servicioId: kapping }] }), /estaba a nombre de Ana Pérez/, "cambiar también el servicio no lo evita");
      assert.equal(await db.venta.count({ where: { reservaId: r } }), 0);

      const v = await registrarVenta(db, R, O, { ...base, servicios: [{ ...conBea, motivoCambioProfesional: "La atendió Bea" }] });
      assert.equal((await db.ventaItem.findFirstOrThrow({ where: { ventaId: v.id } })).profesionalId, bea);
      const cambio = { servicio: "Semi", deProfesionalId: ana, de: "Ana Pérez", aProfesionalId: bea, a: "Bea" };
      assert.deepEqual((await auditoria(v.id)).cambiosProfesional, [{ ...cambio, motivo: "La atendió Bea" }]);
      // Rehacer la venta con otro precio conserva a quien lo hizo y apunta a la venta anterior.
      const otra = await cambiarPrecioVenta(db, R, O, v.id, { medioPrecio: efectivo, claveIdempotencia: randomUUID() });
      assert.deepEqual((await auditoria(otra.id)).cambiosProfesional, [{ ...cambio, motivo: `Viene de la venta ${v.id}, rehecha por cambio de precio` }]);

      // Quitar la línea y agregarla a otro nombre no pide motivo, pero también queda registrado.
      const r2 = await turno("17:00", [{ servicioId: semi, profesionalId: ana }]);
      const w = await registrarVenta(db, R, O, { ...base, reservaId: r2, claveIdempotencia: randomUUID(), servicios: [{ servicioId: semi, profesionalId: bea }] });
      const datos = await auditoria(w.id);
      assert.deepEqual(datos.serviciosAgregados, [{ servicioId: semi, profesionalId: bea, descripcion: "Semi · Bea" }]);
      assert.deepEqual(datos.serviciosQuitados, [{ servicioId: semi, profesionalId: ana, descripcion: "Semi · Ana Pérez" }]);
      // Sin diferencias con el turno no se agrega nada.
      const r3 = await turno("14:00", [{ servicioId: semi, profesionalId: ana }]);
      const igual = await auditoria((await registrarVenta(db, R, O, { ...base, reservaId: r3, claveIdempotencia: randomUUID() })).id);
      assert.ok(!("cambiosProfesional" in igual) && !("serviciosAgregados" in igual) && !("serviciosQuitados" in igual));

      const datosCobro = await prepararVenta(db, R, O, centro, await turno("09:00", [{ servicioId: semi, profesionalId: ana }]));
      assert.deepEqual(datosCobro.profesionales.find(p => p.id === bea)!.servicioIds.sort(), [semi, kapping].sort());
    });
  } finally {
    await db.$disconnect();
  }
});

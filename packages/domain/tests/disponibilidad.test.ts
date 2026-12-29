import { test } from "node:test";
import assert from "node:assert/strict";
import { aUtc } from "../src/agenda.ts";
import { MAX_SERVICIOS_COMANDA } from "../src/ventas.ts";
import { aIntervalos, aperturaDelDia, armadosCarrito, asignarEn, buscarTurnos, estadoAhora, MAXIMO_SERVICIOS_RECEPCION, MAXIMO_SERVICIOS_RESERVA, superposicionesCliente, jornadaDelDia, ocupacionDelDia, type Consulta, type DatosProfesional, type ItemPedido } from "../src/disponibilidad.ts";

const TZ = "America/Argentina/Buenos_Aires";
const FECHA = "2099-10-13"; // martes
const h = (hhmm: string) => { const [a, b] = hhmm.split(":").map(Number); return aUtc(FECHA, a! * 60 + b!, TZ).getTime(); };
const iv = (desde: string, hasta: string) => ({ desde: h(desde), hasta: h(hasta) });
const hora = (ms: number) => new Date(ms).toLocaleTimeString("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const item = (extra: Partial<ItemPedido> = {}): ItemPedido => ({ servicioId: "s1", duracionMinutos: 50, bufferAntesMinutos: 0, bufferDespuesMinutos: 0, requisitos: [], candidatos: ["ana"], ...extra });
const pro = (extra: Partial<DatosProfesional> = {}): DatosProfesional => ({ jornada: [iv("09:00", "13:00")], ocupado: [], cargaMinutos: 0, ...extra });
const consulta = (extra: Partial<Consulta> = {}): Consulta => ({
  fecha: FECHA, tz: TZ, pasoMinutos: 60, apertura: [iv("09:00", "20:00")], items: [item()],
  profesionales: new Map([["ana", pro()]]), recursos: [], desdeMs: 0, hastaMs: null, ...extra,
});
const inicios = (c: Consulta) => buscarTurnos(c).map(t => hora(t.inicio));

test("apertura: fecha especial de sede > feriado de organización > semanal", () => {
  const semanal = [{ diaSemana: 2, inicioMinutos: 540, finMinutos: 1200, vigenteDesde: null, vigenteHasta: null }];
  assert.deepEqual(aperturaDelDia(semanal, [], [], FECHA), [{ inicio: 540, fin: 1200 }]);
  assert.deepEqual(aperturaDelDia(semanal, [], [{ cerrado: true, inicioMinutos: null, finMinutos: null }], FECHA), []);
  assert.deepEqual(aperturaDelDia(semanal, [{ cerrado: false, inicioMinutos: 600, finMinutos: 840 }], [{ cerrado: true, inicioMinutos: null, finMinutos: null }], FECHA), [{ inicio: 600, fin: 840 }]);
  assert.deepEqual(jornadaDelDia([{ ...semanal[0]!, vigenteHasta: "2099-01-01" }], FECHA), [], "vigencia vencida");
  assert.deepEqual(aIntervalos([{ inicio: 540, fin: 600 }], FECHA, TZ), [iv("09:00", "10:00")]);
});

test("feriado parcial: tramo cerrado sobre el horario normal (doc 15)", () => {
  const semanal = [{ diaSemana: 2, inicioMinutos: 540, finMinutos: 1200, vigenteDesde: null, vigenteHasta: null }];
  const desde12 = { cerrado: false, inicioMinutos: 720, finMinutos: 1440, cierreParcial: true };
  const hasta12 = { cerrado: false, inicioMinutos: 0, finMinutos: 720, cierreParcial: true };
  assert.deepEqual(aperturaDelDia(semanal, [desde12], [], FECHA), [{ inicio: 540, fin: 720 }], "cerrado desde las 12");
  assert.deepEqual(aperturaDelDia(semanal, [hasta12], [], FECHA), [{ inicio: 720, fin: 1200 }], "cerrado hasta las 12");
  assert.deepEqual(aperturaDelDia(semanal, [{ cerrado: true, inicioMinutos: null, finMinutos: null }], [], FECHA), [], "todo el día");
  // Sigue el horario semanal: si la sede pasa a abrir 10-21, el mismo feriado deja 10-12.
  assert.deepEqual(aperturaDelDia([{ ...semanal[0]!, inicioMinutos: 600, finMinutos: 1260 }], [desde12], [], FECHA), [{ inicio: 600, fin: 720 }]);
  // No reemplaza al feriado de la organización: se suma encima (y no lo «abre»).
  assert.deepEqual(aperturaDelDia(semanal, [desde12], [{ cerrado: true, inicioMinutos: null, finMinutos: null }], FECHA), []);
  // Encima de un horario especial de la sede, también se resta.
  assert.deepEqual(aperturaDelDia(semanal, [{ cerrado: false, inicioMinutos: 600, finMinutos: 900 }, desde12], [], FECHA), [{ inicio: 600, fin: 720 }]);
  // Un tramo en el medio parte el día en dos.
  assert.deepEqual(aperturaDelDia(semanal, [{ cerrado: false, inicioMinutos: 780, finMinutos: 840, cierreParcial: true }], [], FECHA), [{ inicio: 540, fin: 780 }, { inicio: 840, fin: 1200 }]);
});

test("feriado parcial manda sobre la jornada del staff", () => {
  // La profesional trabaja 9-20 pero la sede cierra desde las 12: no hay turnos desde las 12.
  const semanal = [{ diaSemana: 2, inicioMinutos: 540, finMinutos: 1200, vigenteDesde: null, vigenteHasta: null }];
  const cerradoDesde12 = aIntervalos(aperturaDelDia(semanal, [{ cerrado: false, inicioMinutos: 720, finMinutos: 1440, cierreParcial: true }], [], FECHA), FECHA, TZ);
  const hasta20 = new Map([["ana", pro({ jornada: [iv("09:00", "20:00")] })]]);
  assert.deepEqual(inicios(consulta({ apertura: cerradoDesde12, profesionales: hasta20 })), ["09:00", "10:00", "11:00"]);
  const cerradoHasta12 = aIntervalos(aperturaDelDia(semanal, [{ cerrado: false, inicioMinutos: 0, finMinutos: 720, cierreParcial: true }], [], FECHA), FECHA, TZ);
  assert.deepEqual(inicios(consulta({ apertura: cerradoHasta12, profesionales: hasta20 })), ["12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00"]);
  const todoElDia = aIntervalos(aperturaDelDia(semanal, [{ cerrado: true, inicioMinutos: null, finMinutos: null }], [], FECHA), FECHA, TZ);
  assert.deepEqual(inicios(consulta({ apertura: todoElDia, profesionales: hasta20 })), []);
  assert.equal(ocupacionDelDia({ apertura: cerradoDesde12, jornada: [iv("09:00", "20:00")], bloqueos: [], turnos: [] }).disponibleMinutos, 180, "la ocupación cuenta solo hasta las 12");
});

test("grilla configurable y servicio dentro de jornada y apertura", () => {
  assert.deepEqual(inicios(consulta()), ["09:00", "10:00", "11:00", "12:00"]);
  assert.deepEqual(inicios(consulta({ pasoMinutos: 30 })), ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00"]);
  assert.deepEqual(inicios(consulta({ apertura: [iv("10:00", "12:00")] })), ["10:00", "11:00"], "sede abre más tarde");
  assert.deepEqual(buscarTurnos(consulta({ pasoMinutos: 0 })), [], "sin paso definido no hay turnos (D17)");
});

test("pausas, ocupaciones en cualquier sede y bloqueos", () => {
  const conPausa = consulta({ profesionales: new Map([["ana", pro({ jornada: [iv("09:00", "11:00"), iv("12:00", "13:00")] })]]) });
  assert.deepEqual(inicios(conPausa), ["09:00", "10:00", "12:00"]);
  const ocupada = consulta({ profesionales: new Map([["ana", pro({ ocupado: [iv("10:00", "10:50"), iv("11:30", "12:10")] })]]) });
  assert.deepEqual(inicios(ocupada), ["09:00"], "10:50 libre pero la grilla es horaria");
  assert.deepEqual(inicios({ ...ocupada, pasoMinutos: 10 }).slice(0, 3), ["09:00", "09:10", "12:10"], "10:50 terminaría 11:40 y choca con 11:30");
});

test("tiempos de preparación ocupan al profesional y deben caber en su jornada", () => {
  const c = consulta({ items: [item({ bufferAntesMinutos: 10, bufferDespuesMinutos: 10 })] });
  assert.deepEqual(inicios(c), ["10:00", "11:00", "12:00"], "09:00 necesitaría preparar desde 08:50; 12:00 libera justo 13:00");
  assert.deepEqual(inicios({ ...c, items: [item({ bufferAntesMinutos: 10, bufferDespuesMinutos: 15 })] }), ["10:00", "11:00"], "12:00 liberaría 13:05");
  const [t] = buscarTurnos(c);
  assert.deepEqual([hora(t!.items[0]!.ocupaDesde), hora(t!.items[0]!.ocupaHasta)], ["09:50", "11:00"]);
});

test("«cualquiera»: menor carga del día, luego ID; o el profesional elegido", () => {
  const profesionales = new Map([["ana", pro({ cargaMinutos: 120 })], ["bea", pro({ cargaMinutos: 30 })], ["caro", pro({ cargaMinutos: 30 })]]);
  const c = consulta({ items: [item({ candidatos: ["ana", "bea", "caro"] })], profesionales });
  assert.equal(buscarTurnos(c)[0]!.items[0]!.profesionalId, "bea");
  assert.equal(buscarTurnos({ ...c, items: [item({ candidatos: ["ana"] })] })[0]!.items[0]!.profesionalId, "ana");
});

test("recursos: unidades distintas libres todo el intervalo", () => {
  const recursos = [{ id: "cab1", tipoRecursoId: "cabina", ocupado: [iv("09:00", "10:00")] }, { id: "cab2", tipoRecursoId: "cabina", ocupado: [iv("09:30", "11:00")] }];
  const c = consulta({ items: [item({ requisitos: [{ tipoRecursoId: "cabina", cantidad: 1 }] })], recursos });
  assert.deepEqual(inicios(c), ["10:00", "11:00", "12:00"]);
  assert.deepEqual(buscarTurnos(c)[0]!.items[0]!.recursoIds, ["cab1"]);
  assert.deepEqual(inicios({ ...c, items: [item({ requisitos: [{ tipoRecursoId: "cabina", cantidad: 2 }] })] }), ["11:00", "12:00"]);
  assert.deepEqual(inicios({ ...c, items: [item({ requisitos: [{ tipoRecursoId: "laser", cantidad: 1 }] })] }), [], "sin unidades del tipo");
});

test("recursos: unidad pedida por recepción (doc 31, etapa 4)", () => {
  const recursos = [
    { id: "cab1", tipoRecursoId: "cabina", ocupado: [iv("09:00", "10:00")] }, { id: "cab2", tipoRecursoId: "cabina", ocupado: [iv("11:00", "12:00")] },
    { id: "cam1", tipoRecursoId: "camilla", ocupado: [] }, { id: "cam2", tipoRecursoId: "camilla", ocupado: [] },
  ];
  const cabina = { requisitos: [{ tipoRecursoId: "cabina", cantidad: 1 }] };
  const c = consulta({ items: [item(cabina)], recursos });
  // Sin pedir nada, todo sigue como antes: cualquiera libre, en orden de ID.
  assert.deepEqual(buscarTurnos(c).map(t => [hora(t.inicio), t.items[0]!.recursoIds]), [["09:00", ["cab2"]], ["10:00", ["cab1"]], ["11:00", ["cab1"]], ["12:00", ["cab1"]]]);
  assert.deepEqual(buscarTurnos({ ...c, items: [item({ ...cabina, recursoIds: [] })] }), buscarTurnos(c), "una lista vacía es no pedir");
  // Pedida y libre: usa esa aunque haya otra con menor ID.
  assert.deepEqual(asignarEn({ ...c, items: [item({ ...cabina, recursoIds: ["cab2"] })] }, h("10:00"))!.items[0]!.recursoIds, ["cab2"]);
  // Pedida y ocupada: no hay turno, aunque otra unidad del tipo esté libre.
  assert.equal(asignarEn({ ...c, items: [item({ ...cabina, recursoIds: ["cab2"] })] }, h("11:00")), null);
  assert.deepEqual(inicios({ ...c, items: [item({ ...cabina, recursoIds: ["cab1"] })] }), ["10:00", "11:00", "12:00"]);
  // De otro tipo, o que no existe entre los recursos: no hay turno.
  assert.deepEqual(inicios({ ...c, items: [item({ ...cabina, recursoIds: ["cam1"] })] }), []);
  assert.deepEqual(inicios({ ...c, items: [item({ ...cabina, recursoIds: ["otra"] })] }), []);
  // Más unidades del tipo que la cantidad del requisito.
  assert.deepEqual(inicios({ ...c, items: [item({ ...cabina, recursoIds: ["cab1", "cab2"] })] }), []);
  // Lo que el requisito pide de más se completa con cualquiera libre; cada tipo por separado.
  const dos = { requisitos: [{ tipoRecursoId: "camilla", cantidad: 2 }, { tipoRecursoId: "cabina", cantidad: 1 }] };
  assert.deepEqual(asignarEn({ ...c, items: [item({ ...dos, recursoIds: ["cam2", "cab2"] })] }, h("10:00"))!.items[0]!.recursoIds, ["cam2", "cam1", "cab2"]);
  // Dos ítems a la vez no comparten la unidad pedida.
  const profesionales = new Map([["ana", pro()], ["bea", pro()]]);
  const juntos = [item({ ...cabina, recursoIds: ["cab1"] }), item({ ...cabina, candidatos: ["bea"], conAnterior: true, recursoIds: ["cab1"] })];
  assert.equal(asignarEn({ ...c, profesionales, items: juntos }, h("10:00")), null);
});

test("varios servicios encadenados con profesionales distintos (D15) y vuelta atrás", () => {
  const profesionales = new Map([
    ["ana", pro({ cargaMinutos: 0 })],
    ["bea", pro({ cargaMinutos: 60, jornada: [iv("09:00", "13:00")] })],
  ]);
  const manos = item({ servicioId: "manos", candidatos: ["ana", "bea"] });
  const pies = item({ servicioId: "pies", candidatos: ["ana"] });
  const c = consulta({ items: [manos, pies], profesionales });
  const t = asignarEn(c, h("09:00"))!;
  assert.deepEqual(t.items.map(i => [i.servicioId, i.profesionalId, hora(i.inicio)]), [["manos", "ana", "09:00"], ["pies", "ana", "09:50"]]);
  // Si ana está ocupada a las 09:00, la primera parte la hace bea y ana sigue a las 09:50.
  const ocupada = consulta({ items: [manos, pies], profesionales: new Map([["ana", pro({ ocupado: [iv("09:00", "09:50")] })], ["bea", pro()]]) });
  assert.deepEqual(asignarEn(ocupada, h("09:00"))!.items.map(i => i.profesionalId), ["bea", "ana"]);
  // Vuelta atrás: elegir ana primero dejaría pies sin profesional; el motor prueba bea.
  const solo = consulta({ items: [item({ servicioId: "manos", candidatos: ["ana", "bea"] }), item({ servicioId: "pies", candidatos: ["ana"] })],
    profesionales: new Map([["ana", pro({ jornada: [iv("09:00", "13:00")] })], ["bea", pro({ cargaMinutos: 999 })]]) });
  assert.ok(asignarEn(solo, h("09:00")));
  assert.equal(asignarEn(consulta({ items: [manos, pies], apertura: [iv("09:00", "10:30")], profesionales }), h("09:00")), null, "el segundo servicio no entra en la apertura");
});

test("servicios a la vez (doc 29): empiezan juntos con profesionales distintas; lo siguiente espera a que terminen", () => {
  const profesionales = new Map([["ana", pro()], ["bea", pro({ cargaMinutos: 10 })]]);
  const manos = item({ servicioId: "manos", duracionMinutos: 60, candidatos: ["ana", "bea"] });
  const pies = item({ servicioId: "pies", duracionMinutos: 45, candidatos: ["ana", "bea"], conAnterior: true });
  const t = asignarEn(consulta({ items: [manos, pies], profesionales }), h("09:00"))!;
  assert.deepEqual(t.items.map(i => [i.servicioId, i.profesionalId, hora(i.inicio), hora(i.fin)]), [["manos", "ana", "09:00", "10:00"], ["pies", "bea", "09:00", "09:45"]]);
  assert.equal(hora(t.fin), "10:00", "el turno termina con el servicio más largo");
  // Con una sola profesional no se puede a la vez.
  assert.equal(asignarEn(consulta({ items: [manos, { ...pies, candidatos: ["ana"] }], profesionales: new Map([["ana", pro()]]) }), h("09:00")), null);
  // Lo que viene después sin la marca empieza cuando terminó todo lo anterior, aunque lo haga la que terminó antes.
  const retiro = item({ servicioId: "retiro", duracionMinutos: 20, candidatos: ["bea"] });
  assert.deepEqual(asignarEn(consulta({ items: [manos, pies, retiro], profesionales }), h("09:00"))!.items.map(i => hora(i.inicio)), ["09:00", "09:00", "10:00"]);
  // El recurso tampoco se comparte entre simultáneos.
  const sillon = { requisitos: [{ tipoRecursoId: "sillon", cantidad: 1 }] };
  const recursos = [{ id: "s1", tipoRecursoId: "sillon", ocupado: [] }];
  assert.equal(asignarEn(consulta({ items: [item({ ...manos, ...sillon }), item({ ...pies, ...sillon })], profesionales, recursos }), h("09:00")), null);
  assert.ok(asignarEn(consulta({ items: [item({ ...manos, ...sillon }), item({ ...pies, ...sillon })], profesionales, recursos: [...recursos, { id: "s2", tipoRecursoId: "sillon", ocupado: [] }] }), h("09:00")));
});

test("anticipación y horizonte acotan los inicios", () => {
  assert.deepEqual(inicios(consulta({ desdeMs: h("10:30") })), ["11:00", "12:00"]);
  assert.deepEqual(inicios(consulta({ hastaMs: h("10:00") })), ["09:00", "10:00"]);
  assert.equal(asignarEn(consulta({ desdeMs: h("10:30") }), h("10:00")), null);
});

test("ocupación del día: disponible = jornada ∩ apertura − bloqueos; ocupado = turnos dentro de eso", () => {
  const base = { apertura: [iv("09:00", "13:00"), iv("14:00", "20:00")], jornada: [iv("08:00", "18:00")], bloqueos: [], turnos: [] };
  assert.deepEqual(ocupacionDelDia(base), { disponibleMinutos: 480, ocupadoMinutos: 0 }, "jornada recortada a la apertura");
  assert.deepEqual(ocupacionDelDia({ ...base, bloqueos: [iv("10:00", "11:00"), iv("10:30", "12:00")] }), { disponibleMinutos: 360, ocupadoMinutos: 0 }, "bloqueos superpuestos no restan dos veces");
  assert.deepEqual(ocupacionDelDia({ ...base, turnos: [iv("12:00", "15:00")] }), { disponibleMinutos: 480, ocupadoMinutos: 120 }, "turno que cruza la pausa solo cuenta lo disponible");
  assert.deepEqual(ocupacionDelDia({ ...base, turnos: [iv("09:00", "10:00"), iv("09:30", "10:30")] }), { disponibleMinutos: 480, ocupadoMinutos: 90 }, "turnos superpuestos no cuentan dos veces");
  assert.deepEqual(ocupacionDelDia({ ...base, apertura: [] }), { disponibleMinutos: 0, ocupadoMinutos: 0 }, "sede cerrada");
});

test("estado ahora (Atender ahora): libre hasta lo próximo, ocupada hasta que termina el bloque, o fuera", () => {
  const apertura = [iv("09:00", "20:00")];
  const p = pro({ jornada: [iv("09:00", "13:00")], ocupado: [iv("10:00", "11:00"), iv("10:30", "11:30"), iv("12:00", "12:30")] });
  assert.deepEqual(estadoAhora(apertura, p, h("09:15")), { estado: "libre", hasta: h("10:00") });
  assert.deepEqual(estadoAhora(apertura, p, h("10:15")), { estado: "ocupada", hasta: h("11:30") }, "bloques superpuestos se funden");
  assert.deepEqual(estadoAhora(apertura, p, h("12:40")), { estado: "libre", hasta: h("13:00") }, "sin más turnos: hasta el fin de la jornada");
  assert.deepEqual(estadoAhora(apertura, p, h("13:00")), { estado: "fuera" });
  assert.deepEqual(estadoAhora([iv("10:00", "20:00")], p, h("09:15")), { estado: "fuera" }, "sede todavía cerrada");
});

// ─── Carrito (doc 44) ─────────────────────────────────────────────────────────

const PARES = new Set(["manos|pies", "pies|manos", "cejas|pestanas", "pestanas|cejas"]);
const esPar = (a: string, b: string) => PARES.has(`${a}|${b}`);

test("carrito: armados en fila y a la vez donde hay par, del más paralelo al todo en fila", () => {
  assert.equal(MAXIMO_SERVICIOS_RESERVA, 5);
  assert.deepEqual(armadosCarrito(["manos"], esPar), [{ orden: [0], conAnterior: [false] }], "un solo servicio: tal cual");
  assert.deepEqual(armadosCarrito(["manos", "cejas"], esPar), [{ orden: [0, 1], conAnterior: [false, false] }], "sin par: en fila");
  // Manos y pies no son vecinos en el carrito: pies se acerca a manos para ir a la vez; cejas sigue después.
  assert.deepEqual(armadosCarrito(["manos", "cejas", "pies"], esPar), [
    { orden: [0, 2, 1], conAnterior: [false, true, false] },
    { orden: [0, 1, 2], conAnterior: [false, false, false] },
  ]);
  // Dos pares: ambos, solo el primero, solo el segundo, ninguno. Nunca tres a la vez.
  const dos = armadosCarrito(["manos", "pies", "cejas", "pestanas", "manos"], esPar);
  assert.deepEqual(dos.map(a => a.conAnterior), [
    [false, true, false, true, false], [false, true, false, false, false], [false, false, false, true, false], [false, false, false, false, false],
  ]);
  assert.ok(dos.every(a => a.orden.length === 5 && new Set(a.orden).size === 5));
});

test("carrito: secuencial con profesionales distintas y ítems devueltos en el orden pedido", () => {
  const manos = item({ servicioId: "manos", duracionMinutos: 60, candidatos: ["ana"] });
  const cejas = item({ servicioId: "cejas", duracionMinutos: 30, candidatos: ["bea"] });
  const pies = item({ servicioId: "pies", duracionMinutos: 45, candidatos: ["bea"] });
  const profesionales = new Map([["ana", pro()], ["bea", pro()]]);
  const c = consulta({ items: [manos, cejas, pies], profesionales, armados: armadosCarrito(["manos", "cejas", "pies"], esPar) });
  const t = asignarEn(c, h("09:00"))!;
  // Manos y pies a la vez (9-10 y 9-9:45); cejas cuando terminó todo lo anterior (10-10:30). Orden: el pedido.
  assert.deepEqual(t.items.map(i => [i.servicioId, i.profesionalId, hora(i.inicio), hora(i.fin)]), [
    ["manos", "ana", "09:00", "10:00"], ["cejas", "bea", "10:00", "10:30"], ["pies", "bea", "09:00", "09:45"],
  ]);
  assert.equal(hora(t.fin), "10:30");
  // Sin pares, todo en fila: 9-10, 10-10:30, 10:30-11:15.
  const fila = asignarEn(consulta({ items: [manos, cejas, pies], profesionales, armados: armadosCarrito(["manos", "cejas", "pies"], () => false) }), h("09:00"))!;
  assert.deepEqual(fila.items.map(i => hora(i.inicio)), ["09:00", "10:00", "10:30"]);
});

test("carrito: si el par no entra a la vez (una sola profesional), va en fila", () => {
  const manos = item({ servicioId: "manos", duracionMinutos: 60, candidatos: ["ana"] });
  const pies = item({ servicioId: "pies", duracionMinutos: 60, candidatos: ["ana"] });
  const t = asignarEn(consulta({ items: [manos, pies], armados: armadosCarrito(["manos", "pies"], esPar) }), h("09:00"))!;
  assert.deepEqual(t.items.map(i => hora(i.inicio)), ["09:00", "10:00"]);
  // Con dos profesionales, a la vez.
  const ambas = asignarEn(consulta({ items: [manos, { ...pies, candidatos: ["ana", "bea"] }], profesionales: new Map([["ana", pro()], ["bea", pro()]]), armados: armadosCarrito(["manos", "pies"], esPar) }), h("09:00"))!;
  assert.deepEqual(ambas.items.map(i => [i.profesionalId, hora(i.inicio)]), [["ana", "09:00"], ["bea", "09:00"]]);
});

test("carrito: «cualquiera» sigue eligiendo a la de menor carga en cada ítem", () => {
  const profesionales = new Map([["ana", pro({ cargaMinutos: 120 })], ["bea", pro({ cargaMinutos: 0 })], ["caro", pro({ cargaMinutos: 30 })]]);
  const items = ["s1", "s2", "s3"].map(s => item({ servicioId: s, duracionMinutos: 30, candidatos: ["ana", "bea", "caro"] }));
  const t = asignarEn(consulta({ items, profesionales, armados: armadosCarrito(["s1", "s2", "s3"], () => false) }), h("09:00"))!;
  assert.deepEqual(t.items.map(i => i.profesionalId), ["bea", "bea", "bea"]);
});

test("carrito: superposición de la clienta solo con su par simultáneo, y de a dos", () => {
  const s = (servicioId: string, desde: string, hasta: string) => ({ servicioId, inicio: h(desde), fin: h(hasta) });
  // Otra reserva suya de manos 10-11: cejas 10:30 choca; pies 10:30 es par, se permite.
  assert.deepEqual(superposicionesCliente([s("cejas", "10:30", "11:00")], [s("manos", "10:00", "11:00")], esPar).map(c => c.choca.servicioId), ["manos"]);
  assert.deepEqual(superposicionesCliente([s("pies", "10:30", "11:30")], [s("manos", "10:00", "11:00")], esPar), []);
  // Pegados no se superponen.
  assert.deepEqual(superposicionesCliente([s("cejas", "11:00", "11:30")], [s("manos", "10:00", "11:00")], esPar), []);
  // Dentro de la misma reserva: manos y pies a la vez está bien; manos y cejas a la vez, no.
  assert.deepEqual(superposicionesCliente([s("manos", "09:00", "10:00"), s("pies", "09:00", "09:45")], [], esPar), []);
  assert.equal(superposicionesCliente([s("manos", "09:00", "10:00"), s("cejas", "09:30", "10:00")], [], esPar).length, 2);
  // Nunca en tres servicios a la vez, aunque cada uno sea par del nuevo.
  assert.equal(superposicionesCliente([s("pies", "09:00", "10:00")], [s("manos", "09:00", "10:00"), s("manos", "09:30", "10:30")], esPar).length, 1);
});

// ─── Doc 63: turnos pegados, más servicios desde recepción ─────────────────────

const conFines = (ocupado: [string, string][], extra: Partial<DatosProfesional> = {}) => pro({ ocupado: ocupado.map(([a, b]) => iv(a, b)), finesTurno: ocupado.map(([, b]) => h(b)), ...extra });

test("turnos pegados: termina 12:15 y el siguiente puede empezar 12:15, además de la grilla", () => {
  const c = consulta({ pasoMinutos: 30, items: [item({ duracionMinutos: 30 })], profesionales: new Map([["ana", conFines([["09:00", "12:15"]])]]) });
  assert.deepEqual(inicios(c), ["12:15", "12:30"]);
  const t = asignarEn(c, h("12:15"))!;
  assert.deepEqual([hora(t.inicio), hora(t.fin), t.items[0]!.profesionalId], ["12:15", "12:45", "ana"]);
});

test("turnos pegados: una ausencia no abre un inicio nuevo, y con otro turno encima no se ofrece", () => {
  assert.deepEqual(inicios(consulta({ profesionales: new Map([["ana", pro({ ocupado: [iv("09:00", "11:15")] })]]) })), ["12:00"], "ocupado sin fin de turno: solo la grilla");
  assert.deepEqual(inicios(consulta({ profesionales: new Map([["ana", conFines([["09:00", "10:15"], ["10:40", "13:00"]])]]) })), []);
});

test("turnos pegados: suma la preparación previa y redondea a 5 minutos", () => {
  const c = consulta({ items: [item({ duracionMinutos: 30, bufferAntesMinutos: 10 })], profesionales: new Map([["ana", conFines([["09:00", "11:12"]])]]) });
  assert.deepEqual(inicios(c), ["11:25", "12:00"], "11:12 + 10 de preparación = 11:22, que pasa a 11:25");
});

test("turnos pegados: con «cualquiera» lo hace la que termina ahí, aunque otra tenga menos carga", () => {
  const profesionales = new Map([["ana", conFines([["09:00", "11:15"]], { cargaMinutos: 135 })], ["bea", pro()]]);
  const c = consulta({ items: [item({ candidatos: ["ana", "bea"] })], profesionales });
  const pegado = buscarTurnos(c).find(t => hora(t.inicio) === "11:15")!;
  assert.equal(pegado.items[0]!.profesionalId, "ana");
  assert.equal(asignarEn(c, h("11:15"))!.items[0]!.profesionalId, "ana", "al tomarlo se asigna la misma que se ofreció");
  assert.equal(buscarTurnos(c).find(t => hora(t.inicio) === "12:00")!.items[0]!.profesionalId, "bea", "en la grilla sigue la de menor carga");
  assert.equal(asignarEn(c, h("09:07"))!.items[0]!.profesionalId, "bea", "«Atender ahora»: cualquier minuto, con quien esté libre");
});

test("turnos pegados: con varios servicios cuenta quien hace lo que arranca, no lo que sigue", () => {
  const items = [item({ candidatos: ["ana"], duracionMinutos: 30 }), item({ servicioId: "s2", candidatos: ["bea"], duracionMinutos: 30 })];
  const profesionales = new Map([["ana", pro()], ["bea", conFines([["09:00", "10:15"]])]]);
  assert.ok(!inicios(consulta({ items, profesionales })).includes("10:15"), "bea hace el segundo: no hay hueco que evitar");
  const aLaVez = [items[0]!, { ...items[1]!, conAnterior: true }];
  assert.ok(inicios(consulta({ items: aLaVez, profesionales })).includes("10:15"), "a la vez, bea también arranca");
  // Carrito del portal: en fila manda el orden; con el par a la vez, cualquiera de las dos.
  const armados = armadosCarrito(["s1", "s2"], () => true);
  assert.ok(inicios(consulta({ items, profesionales, armados })).includes("10:15"));
});

test("turnos pegados: respetan la anticipación y el horizonte del portal", () => {
  const profesionales = new Map([["ana", conFines([["09:00", "11:15"]])]]);
  assert.deepEqual(inicios(consulta({ profesionales, desdeMs: h("11:16") })), ["12:00"]);
  assert.deepEqual(inicios(consulta({ profesionales, hastaMs: -1 })), []);
});

test("recepción: tope igual al de la comanda; el portal sigue en 5", () => {
  assert.deepEqual([MAXIMO_SERVICIOS_RESERVA, MAXIMO_SERVICIOS_RECEPCION], [5, MAX_SERVICIOS_COMANDA]);
});

test("muchos servicios: misma asignación que probando todo, y rápido aunque no haya lugar", () => {
  // Referencia: la búsqueda sin atajos, para comparar resultados en casos chicos al azar (semilla fija).
  const cruza = (a: { desde: number; hasta: number }, b: { desde: number; hasta: number }) => a.desde < b.hasta && b.desde < a.hasta;
  const referencia = (c: Consulta, inicio: number) => {
    const r: { id: string; desde: number; hasta: number; rec: string[] }[] = [];
    const paso = (i: number, fin: number, previo: number): boolean => {
      if (i === c.items.length) return true;
      const it = c.items[i]!, desde = i > 0 && it.conAnterior ? previo : fin, hasta = desde + it.duracionMinutos * 60_000;
      const x = { desde: desde - it.bufferAntesMinutos * 60_000, hasta: hasta + it.bufferDespuesMinutos * 60_000 };
      const orden = [...it.candidatos].sort((a, b) => c.profesionales.get(a)!.cargaMinutos - c.profesionales.get(b)!.cargaMinutos || (a < b ? -1 : 1));
      for (const id of orden) {
        const p = c.profesionales.get(id)!;
        if (!p.jornada.some(j => j.desde <= x.desde && x.hasta <= j.hasta) || p.ocupado.some(o => cruza(o, x)) || r.some(y => y.id === id && cruza(y, x))) continue;
        const rec = it.requisitos.length ? c.recursos.filter(q => !q.ocupado.some(o => cruza(o, x)) && !r.some(y => y.rec.includes(q.id) && cruza(y, x))).map(q => q.id).sort().slice(0, 1) : [];
        if (rec.length < it.requisitos.length) return false;
        r.push({ id, ...x, rec });
        if (paso(i + 1, Math.max(fin, hasta), desde)) return true;
        r.pop();
      }
      return false;
    };
    return paso(0, inicio, inicio) ? r.map(x => `${x.id}/${x.rec.join()}`) : null;
  };
  let semilla = 7;
  const azar = (n: number) => { semilla = (semilla * 1103515245 + 12345) % 2147483648; return Math.floor((semilla / 2147483648) * n); };
  let conLugar = 0, sinLugar = 0;
  for (let caso = 0; caso < 600; caso++) {
    const ids = ["a", "b", "c", "d"];
    const profesionales = new Map(ids.map(id => [id, pro({ jornada: [iv("09:00", "15:00")], cargaMinutos: azar(3) * 30, ocupado: azar(2) ? [{ desde: h("09:00") + azar(20) * 900_000, hasta: 0 }].map(o => ({ ...o, hasta: o.desde + 1_800_000 })) : [] })]));
    const items = Array.from({ length: 2 + azar(4) }, (_, i) => item({ servicioId: `s${i}`, duracionMinutos: 15 + azar(3) * 15, bufferDespuesMinutos: azar(3) * 5, bufferAntesMinutos: azar(2) * 5,
      candidatos: ids.filter(() => azar(3) > 0), conAnterior: i > 0 && azar(2) === 0, requisitos: azar(3) ? [] : [{ tipoRecursoId: "t", cantidad: 1 }] }));
    const recursos = ["r1", "r2"].map(id => ({ id, tipoRecursoId: "t", ocupado: azar(2) ? [iv("10:00", "10:45")] : [] }));
    const c = consulta({ apertura: [iv("09:00", "15:00")], items, profesionales, recursos });
    const inicio = h("09:15") + azar(8) * 900_000;
    const esperado = referencia(c, inicio), t = asignarEn(c, inicio);
    assert.deepEqual(t?.items.map(i => `${i.profesionalId}/${i.recursoIds.join()}`) ?? null, esperado, `caso ${caso}`);
    if (esperado) conLugar++; else sinLugar++;
  }
  assert.ok(conLugar > 50 && sinLugar > 50, `la muestra cubre los dos casos (${conLugar}/${sinLugar})`);

  // 12 servicios a la vez de a dos, 12 profesionales y el último par con una sola que los puede hacer: sin
  // atajos son miles de millones de combinaciones por horario.
  const muchas = Array.from({ length: 12 }, (_, i) => `p${String(i).padStart(2, "0")}`);
  const items = Array.from({ length: 12 }, (_, i) => item({ servicioId: `s${i}`, duracionMinutos: 30, bufferDespuesMinutos: 5, candidatos: i > 9 ? ["p00"] : muchas, conAnterior: i % 2 === 1 }));
  const c = consulta({ pasoMinutos: 15, apertura: [iv("09:00", "20:00")], items, profesionales: new Map(muchas.map(id => [id, pro({ jornada: [iv("09:00", "20:00")] })])) });
  const t0 = performance.now();
  assert.deepEqual(buscarTurnos(c), []);
  assert.ok(buscarTurnos({ ...c, items: items.map(i => ({ ...i, candidatos: muchas })) }).length > 20);
  assert.ok(performance.now() - t0 < 3_000, `tardó ${Math.round(performance.now() - t0)} ms`);
});

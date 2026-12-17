import { aHora, aUtc, diaSemana, type Rango } from "./agenda.ts";

// Motor puro: sin base de datos ni reloj implícito. Trabaja en milisegundos UTC con intervalos [desde, hasta).
export type Intervalo = { desde: number; hasta: number };
const cruza = (a: Intervalo, b: Intervalo) => a.desde < b.hasta && b.desde < a.hasta;
const contiene = (fuera: Intervalo, dentro: Intervalo) => fuera.desde <= dentro.desde && dentro.hasta <= fuera.hasta;
const MIN = 60_000;

// ─── Calendario del día ───────────────────────────────────────────────────────

export type FilaSemanal = { diaSemana: number; inicioMinutos: number; finMinutos: number; vigenteDesde: string | null; vigenteHasta: string | null };
/** `cierreParcial`: el rango es un tramo cerrado que se resta del horario del día (feriado parcial, doc 15). */
export type FilaExcepcion = { cerrado: boolean; inicioMinutos: number | null; finMinutos: number | null; cierreParcial?: boolean };

const vigente = (f: FilaSemanal, fecha: string) => (f.vigenteDesde === null || f.vigenteDesde <= fecha) && (f.vigenteHasta === null || fecha <= f.vigenteHasta);
function desdeExcepciones(filas: readonly FilaExcepcion[]): Rango[] {
  if (filas.some(f => f.cerrado)) return [];
  return filas.map(f => ({ inicio: f.inicioMinutos!, fin: f.finMinutos! })).sort((a, b) => a.inicio - b.inicio);
}
/** Resta tramos cerrados (en minutos del día) a los rangos de apertura. */
export function restarTramos(base: readonly Rango[], cerrados: readonly Rango[]): Rango[] {
  return cerrados.reduce<Rango[]>((resto, c) => resto.flatMap(r => r.fin <= c.inicio || c.fin <= r.inicio ? [r]
    : [...(r.inicio < c.inicio ? [{ inicio: r.inicio, fin: c.inicio }] : []), ...(c.fin < r.fin ? [{ inicio: c.fin, fin: r.fin }] : [])]), [...base]);
}

/**
 * Apertura de la sede en una fecha local. Prioridad: fechas especiales de la sede, luego de la
 * organización (feriados), luego el horario semanal vigente. Cualquier «cerrado» cierra el día.
 * Los cierres parciales no reemplazan: se restan de lo que resulte, vengan de la sede o de la
 * organización. Es la base de todo lo demás (portal, turno manual, agenda, ocupación): la jornada
 * del staff se intersecta con esto, así que un feriado manda aunque la profesional trabaje.
 */
export function aperturaDelDia(semanal: readonly FilaSemanal[], excepcionesSede: readonly FilaExcepcion[], excepcionesOrganizacion: readonly FilaExcepcion[], fecha: string): Rango[] {
  const reemplazan = (xs: readonly FilaExcepcion[]) => xs.filter(x => !x.cierreParcial);
  const sede = reemplazan(excepcionesSede), organizacion = reemplazan(excepcionesOrganizacion);
  const base = sede.length ? desdeExcepciones(sede) : organizacion.length ? desdeExcepciones(organizacion) : jornadaDelDia(semanal, fecha);
  const cierres = [...excepcionesSede, ...excepcionesOrganizacion].filter(x => x.cierreParcial).map(x => ({ inicio: x.inicioMinutos!, fin: x.finMinutos! }));
  return restarTramos(base, cierres);
}
/** Texto de una fecha especial para listas y para Claude: «Cerrado desde las 12:00», «Abre 10:00-14:00»… */
export function describirExcepcion(e: { cerrado: boolean; inicio: number | null; fin: number | null; cierreParcial?: boolean }): string {
  if (e.cerrado) return "Cerrado todo el día";
  if (!e.cierreParcial) return `Abre ${aHora(e.inicio!)}-${aHora(e.fin!)}`;
  if (e.fin === 1440) return `Cerrado desde las ${aHora(e.inicio!)}`;
  if (e.inicio === 0) return `Cerrado hasta las ${aHora(e.fin!)}`;
  return `Cerrado de ${aHora(e.inicio!)} a ${aHora(e.fin!)}`;
}
export function jornadaDelDia(semanal: readonly FilaSemanal[], fecha: string): Rango[] {
  const dia = diaSemana(fecha);
  return semanal.filter(f => f.diaSemana === dia && vigente(f, fecha)).map(f => ({ inicio: f.inicioMinutos, fin: f.finMinutos })).sort((a, b) => a.inicio - b.inicio);
}
export function aIntervalos(rangos: readonly Rango[], fecha: string, tz: string): Intervalo[] {
  return rangos.map(r => ({ desde: aUtc(fecha, r.inicio, tz).getTime(), hasta: aUtc(fecha, r.fin, tz).getTime() }));
}

// ─── Ocupación ────────────────────────────────────────────────────────────────

function interseccion(a: readonly Intervalo[], b: readonly Intervalo[]): Intervalo[] {
  return a.flatMap(x => b.filter(y => cruza(x, y)).map(y => ({ desde: Math.max(x.desde, y.desde), hasta: Math.min(x.hasta, y.hasta) })));
}
function restar(base: readonly Intervalo[], quitar: readonly Intervalo[]): Intervalo[] {
  return quitar.reduce<Intervalo[]>((resto, q) => resto.flatMap(r => !cruza(r, q) ? [r]
    : [...(r.desde < q.desde ? [{ desde: r.desde, hasta: q.desde }] : []), ...(q.hasta < r.hasta ? [{ desde: q.hasta, hasta: r.hasta }] : [])]), [...base]);
}
/** Funde los intervalos que se pisan, para no contar dos veces el mismo tramo. */
function unir(xs: readonly Intervalo[]): Intervalo[] {
  return [...xs].sort((a, b) => a.desde - b.desde).reduce<Intervalo[]>((acc, x) => {
    const ultimo = acc[acc.length - 1];
    if (ultimo && x.desde <= ultimo.hasta) ultimo.hasta = Math.max(ultimo.hasta, x.hasta);
    else acc.push({ ...x });
    return acc;
  }, []);
}
const minutos = (xs: readonly Intervalo[]) =>xs.reduce((m, x) => m + (x.hasta - x.desde), 0) / MIN;

/**
 * Ocupación de un profesional en un día: tiempo disponible (jornada dentro de la apertura de la sede,
 * menos ausencias) contra el tiempo tomado por turnos dentro de ese disponible.
 */
export function ocupacionDelDia(d: { apertura: readonly Intervalo[]; jornada: readonly Intervalo[]; bloqueos: readonly Intervalo[]; turnos: readonly Intervalo[] }) {
  const disponible = restar(interseccion(d.jornada, d.apertura), d.bloqueos);
  return { disponibleMinutos: minutos(disponible), ocupadoMinutos: minutos(interseccion(disponible, unir(d.turnos))) };
}

// ─── Búsqueda ─────────────────────────────────────────────────────────────────

export type ItemPedido = {
  servicioId: string; duracionMinutos: number; bufferAntesMinutos: number; bufferDespuesMinutos: number;
  requisitos: { tipoRecursoId: string; cantidad: number }[];
  /** Profesionales aptos (sede, skills, habilitación, activos). Si se eligió uno, solo ese. */
  candidatos: string[];
  /**
   * Empieza junto con el ítem anterior en vez de a continuación (doc 29: manos y pies a la vez, con
   * dos profesionales). Lo que sigue sin esta marca empieza cuando terminó todo lo anterior.
   */
  conAnterior?: boolean;
  /**
   * Unidades de recurso pedidas (doc 31, etapa 4: recepción siempre elige la cabina; es el «requisito de
   * unidad específica» que el doc 14 dejó pendiente). Cada una tiene que estar libre todo el intervalo, o
   * no hay turno; lo que el requisito pida de más se completa con cualquiera libre. Una unidad que no es
   * de un tipo requerido, o más unidades de un tipo que la cantidad pedida, dejan el ítem sin turno.
   */
  recursoIds?: string[];
};
/**
 * Carrito (doc 44): una forma de encadenar los servicios pedidos. `orden` son índices de `Consulta.items`;
 * `conAnterior[k]` dice si el k-ésimo del orden empieza junto con el anterior. El turno resultante devuelve
 * los ítems en el orden original de `items`, así las posiciones de la reserva siguen el pedido de la clienta.
 */
export type Armado = { orden: number[]; conAnterior: boolean[] };
export type DatosProfesional = { jornada: Intervalo[]; ocupado: Intervalo[]; cargaMinutos: number };
export type DatosRecurso = { id: string; tipoRecursoId: string; ocupado: Intervalo[] };
export type Consulta = {
  fecha: string; tz: string; pasoMinutos: number;
  apertura: Intervalo[];
  items: ItemPedido[];
  profesionales: ReadonlyMap<string, DatosProfesional>;
  recursos: readonly DatosRecurso[];
  /** Primer instante admitido (ahora + anticipación) y último inicio admitido (horizonte). */
  desdeMs: number; hastaMs: number | null;
  /**
   * Carrito (doc 44): armados a probar en cada inicio, en orden de preferencia (`armadosCarrito`). Se queda
   * con el primero que entra. Sin esto, los ítems van tal cual vienen, con su propio `conAnterior`.
   */
  armados?: readonly Armado[];
};
export type ItemAsignado = { servicioId: string; profesionalId: string; inicio: number; fin: number; ocupaDesde: number; ocupaHasta: number; recursoIds: string[] };
export type Turno = { inicio: number; fin: number; items: ItemAsignado[] };

/** Orden para «cualquiera» (D16): menor carga del día, luego ID. Determinista. */
function ordenar(candidatos: readonly string[], profesionales: Consulta["profesionales"]) {
  return [...candidatos].filter(id => profesionales.has(id))
    .sort((a, b) => profesionales.get(a)!.cargaMinutos - profesionales.get(b)!.cargaMinutos || (a < b ? -1 : a > b ? 1 : 0));
}

function libre(ocupado: readonly Intervalo[], tentativo: readonly Intervalo[], intervalo: Intervalo) {
  return !ocupado.some(o => cruza(o, intervalo)) && !tentativo.some(o => cruza(o, intervalo));
}

/** Unidades distintas por tipo, libres en todo el intervalo: primero las pedidas, el resto en orden estable por ID. */
function asignarRecursos(item: ItemPedido, intervalo: Intervalo, recursos: Consulta["recursos"], tentativos: Map<string, Intervalo[]>): string[] | null {
  const pedidas = new Set(item.recursoIds ?? []);
  const disponible = (r: DatosRecurso) => libre(r.ocupado, tentativos.get(r.id) ?? [], intervalo);
  const elegidos: string[] = [];
  for (const req of item.requisitos) {
    const delTipo = recursos.filter(r => r.tipoRecursoId === req.tipoRecursoId);
    const propias = delTipo.filter(r => pedidas.has(r.id));
    if (propias.length > req.cantidad || !propias.every(disponible)) return null;
    const resto = delTipo.filter(r => !pedidas.has(r.id) && disponible(r)).map(r => r.id).sort();
    if (propias.length + resto.length < req.cantidad) return null;
    elegidos.push(...propias.map(r => r.id).sort(), ...resto.slice(0, req.cantidad - propias.length));
  }
  // Una unidad pedida que no corresponde a ningún requisito (otro tipo, o que no está entre los recursos).
  if ([...pedidas].some(id => !elegidos.includes(id))) return null;
  return elegidos;
}

/**
 * Asigna los ítems encadenados a partir de `inicio`. Cada ítem empieza cuando termina todo lo anterior,
 * salvo el marcado `conAnterior`, que empieza junto con el ítem anterior (los simultáneos nunca comparten
 * profesional: el intervalo tentativo lo impide). El profesional ocupa su intervalo con tiempos de
 * preparación, dentro de su jornada; el servicio en sí debe caer dentro de la apertura de la sede.
 * Búsqueda en profundidad acotada: prueba profesionales en orden de preferencia y vuelve atrás si un
 * ítem posterior no tiene lugar.
 */
function asignar(c: Consulta, inicio: number): ItemAsignado[] | null {
  const tentProf = new Map<string, Intervalo[]>();
  const tentRec = new Map<string, Intervalo[]>();
  const resultado: ItemAsignado[] = [];
  // `finMax`: cuándo terminó todo lo asignado; `previo`: inicio del ítem anterior.
  const paso = (i: number, finMax: number, previo: number): boolean => {
    if (i === c.items.length) return true;
    const item = c.items[i]!;
    const desde = i > 0 && item.conAnterior ? previo : finMax;
    const fin = desde + item.duracionMinutos * MIN;
    const servicio = { desde, hasta: fin };
    if (!c.apertura.some(a => contiene(a, servicio))) return false;
    const ocupa = { desde: desde - item.bufferAntesMinutos * MIN, hasta: fin + item.bufferDespuesMinutos * MIN };
    for (const id of ordenar(item.candidatos, c.profesionales)) {
      const p = c.profesionales.get(id)!;
      if (!p.jornada.some(j => contiene(j, ocupa)) || !libre(p.ocupado, tentProf.get(id) ?? [], ocupa)) continue;
      const recursoIds = asignarRecursos(item, ocupa, c.recursos, tentRec);
      if (!recursoIds) return false; // los recursos no dependen del profesional elegido
      tentProf.set(id, [...(tentProf.get(id) ?? []), ocupa]);
      for (const r of recursoIds) tentRec.set(r, [...(tentRec.get(r) ?? []), ocupa]);
      resultado.push({ servicioId: item.servicioId, profesionalId: id, inicio: desde, fin, ocupaDesde: ocupa.desde, ocupaHasta: ocupa.hasta, recursoIds });
      if (paso(i + 1, Math.max(finMax, fin), desde)) return true;
      resultado.pop();
      tentProf.get(id)!.pop();
      for (const r of recursoIds) tentRec.get(r)!.pop();
    }
    return false;
  };
  return paso(0, inicio, inicio) ? resultado : null;
}
const finDe = (items: ItemAsignado[]) => Math.max(...items.map(i => i.fin));

/**
 * Asigna en `inicio` probando los armados del carrito en orden (doc 44); sin armados, los ítems tal cual.
 * Devuelve los ítems en el orden de `c.items`.
 */
function asignarTurno(c: Consulta, inicio: number): ItemAsignado[] | null {
  if (!c.armados?.length) return asignar(c, inicio);
  for (const a of c.armados) {
    const items = asignar({ ...c, items: a.orden.map((i, k) => ({ ...c.items[i]!, conAnterior: k > 0 && !!a.conAnterior[k] })) }, inicio);
    if (!items) continue;
    const enOrden: ItemAsignado[] = new Array(items.length);
    a.orden.forEach((i, k) => { enOrden[i] = items[k]!; });
    return enOrden;
  }
  return null;
}

/** Tope de servicios por reserva (decisión de Lucas, 2026-12-17: carrito de hasta 5). */
export const MAXIMO_SERVICIOS_RESERVA = 5;

/**
 * Armados del carrito (doc 44), en orden de preferencia. Los servicios van uno detrás del otro en el orden
 * pedido; cada uno se junta, a la vez, con el primer servicio posterior todavía suelto con el que forma par
 * simultáneo (`esPar`), que pasa a ir enseguida de él. Primero el armado con todos los pares a la vez y
 * después los que van soltando pares (primero los últimos), hasta todo en fila: si un par no entra a la vez
 * en ese horario (por ejemplo, hay una sola profesional libre), se prueba en fila. Nunca tres a la vez.
 */
export function armadosCarrito(servicioIds: readonly string[], esPar: (a: string, b: string) => boolean): Armado[] {
  const pareja = new Map<number, number>();
  const usados = new Set<number>();
  servicioIds.forEach((a, i) => {
    if (usados.has(i)) return;
    const j = servicioIds.findIndex((b, k) => k > i && !usados.has(k) && esPar(a, b));
    if (j < 0) return;
    pareja.set(i, j); usados.add(i); usados.add(j);
  });
  const pares = [...pareja.keys()];
  const armados: Armado[] = [];
  // Máscaras de mayor a menor; el bit más alto es el primer par: con 2 pares, ambos, solo el primero, solo el segundo, ninguno.
  for (let mascara = (1 << pares.length) - 1; mascara >= 0; mascara--) {
    const activos = new Set(pares.filter((_, b) => mascara & (1 << (pares.length - 1 - b))));
    const segundos = new Set([...activos].map(i => pareja.get(i)!));
    const orden: number[] = [], conAnterior: boolean[] = [];
    servicioIds.forEach((_, i) => {
      if (segundos.has(i)) return;
      orden.push(i); conAnterior.push(false);
      if (activos.has(i)) { orden.push(pareja.get(i)!); conAnterior.push(true); }
    });
    armados.push({ orden, conAnterior });
  }
  return armados;
}

/** Un servicio de una clienta, en el tiempo del servicio en sí (sin preparación). */
export type ServicioDeClienta = { servicioId: string; inicio: number; fin: number };
/**
 * Doc 44, bloqueo de superposición: una clienta no puede estar en dos servicios a la vez salvo que formen par
 * simultáneo, y nunca en más de dos. Para cada servicio nuevo mira los que se le cruzan (los demás nuevos y
 * los de sus otras reservas vigentes) y devuelve los choques: el nuevo y con cuál choca. Vacío si está bien.
 */
export function superposicionesCliente(nuevos: readonly ServicioDeClienta[], existentes: readonly ServicioDeClienta[], esPar: (a: string, b: string) => boolean): { nuevo: ServicioDeClienta; choca: ServicioDeClienta }[] {
  const cruzan = (a: ServicioDeClienta, b: ServicioDeClienta) => a.inicio < b.fin && b.inicio < a.fin;
  return nuevos.flatMap((n, i) => {
    const otros = [...nuevos.filter((_, k) => k !== i), ...existentes].filter(o => cruzan(n, o));
    const choca = otros.find(o => !esPar(n.servicioId, o.servicioId)) ?? otros[1];
    return choca ? [{ nuevo: n, choca }] : [];
  });
}

/**
 * Turnos disponibles en la fecha. Los inicios caen en múltiplos de `pasoMinutos` desde la medianoche
 * local (D17 sigue pendiente: el paso es configuración de la sede, sin valor por defecto).
 */
export function buscarTurnos(c: Consulta): Turno[] {
  if (!c.items.length || !Number.isInteger(c.pasoMinutos) || c.pasoMinutos < 5) return [];
  const turnos: Turno[] = [];
  for (let minuto = 0; minuto < 1440; minuto += c.pasoMinutos) {
    const inicio = aUtc(c.fecha, minuto, c.tz).getTime();
    if (inicio < c.desdeMs || (c.hastaMs !== null && inicio > c.hastaMs)) continue;
    const items = asignarTurno(c, inicio);
    if (items) turnos.push({ inicio, fin: finDe(items), items });
  }
  return turnos;
}

/**
 * Doc 43, «Cambiar profesional»: ¿puede esta profesional tomar un servicio ya reservado sin moverlo? El
 * tramo que ocupa (con preparación) tiene que caer dentro de su jornada y no cruzarse con nada de lo que ya
 * ocupa (turnos, ausencias). La apertura de la sede no se mira: el horario del servicio no cambia.
 */
export function puedeOcupar(p: DatosProfesional, ocupa: Intervalo): boolean {
  return p.jornada.some(j => contiene(j, ocupa)) && !p.ocupado.some(o => cruza(o, ocupa));
}

/** Útil para validar una solicitud concreta (retención): ¿sigue libre exactamente este inicio? */
export function asignarEn(c: Consulta, inicio: number): Turno | null {
  if (inicio < c.desdeMs || (c.hastaMs !== null && inicio > c.hastaMs)) return null;
  const items = asignarTurno(c, inicio);
  return items ? { inicio, fin: finDe(items), items } : null;
}

export type EstadoAhora = { estado: "libre"; hasta: number } | { estado: "ocupada"; hasta: number } | { estado: "fuera" };
/**
 * Para «Atender ahora» (doc 29): situación del profesional en este instante. Libre hasta su próximo
 * turno o bloqueo, o el fin de su jornada; ocupado hasta que termina el bloque que lo ocupa; o fuera
 * de su horario (o la sede cerrada). Si un servicio entra lo decide `asignarEn`, como al tomar el turno.
 */
export function estadoAhora(apertura: readonly Intervalo[], p: DatosProfesional, ahora: number): EstadoAhora {
  const en = (x: Intervalo) => x.desde <= ahora && ahora < x.hasta;
  const jornada = p.jornada.find(en);
  if (!jornada || !apertura.some(en)) return { estado: "fuera" };
  const bloque = unir(p.ocupado).find(en);
  if (bloque) return { estado: "ocupada", hasta: bloque.hasta };
  return { estado: "libre", hasta: Math.min(jornada.hasta, ...p.ocupado.filter(o => o.desde > ahora).map(o => o.desde)) };
}


// Cajas de la sede (D42, doc 66): Oficina, Aportes y una por posnet o cuenta digital, además de la de recepción, que
// sigue en caja.ts con su apertura, arqueo y cierre. Cada movimiento es de solo inserción y se corrige con un reverso.
// - Saldos, aportes, ajustes, pases y condiciones: solo el dueño (cuenta:leer / cuenta:operar, franquiciado y master).
//   Recepción y administración hacen únicamente el alivio de Recepción a una caja de efectivo (cuenta:alivio).
// - El cobro entra por su importe bruto; la comisión del proveedor y el cashback son movimientos aparte, congelados.
// Orden de locks: venta → stock → caja de recepción → cajas (por id). Una salida bloquea la fila de su caja.
import { AccesoDenegado, cubreSede, tienePermiso, type PermisoCuenta } from "@nailnet/domain";
import { aLocal } from "@nailnet/domain/agenda";
import { importe } from "@nailnet/domain/catalogo";
import { MAX_CUENTAS_SEDE, TIPOS_CUENTA_NUEVA, derivadosDeCobro, derivadosDeSalida, esAlivio, revertibleDesdeCuenta, validarAjusteCuenta, validarAporte, validarCondicionCuenta, validarCondicionMedio, validarMotivoCuenta, validarNombreCuenta, validarPase, vigenteEn, type Derivado, type TipoCuenta, type TipoMovimientoCuenta } from "@nailnet/domain/cuentas";
import { sumarDias } from "@nailnet/domain/gastos";
import { aAjuste, ajusteDecimal } from "@nailnet/domain/medios-pago";
import type { MedioCobro } from "@nailnet/domain/ventas";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, asignacionesActor, auditar, exigirIds, mapaSedes } from "./access.ts";
import { SIN_CAJA, asentarMovimiento, cajaAbiertaBloqueada, centavos } from "./caja.ts";
import { conReintento } from "./reservas.ts";

type Tx = Prisma.TransactionClient;
type Cliente = Database | Tx;
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);
const esUnico = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const pct = (d: Prisma.Decimal) => aAjuste(d.toFixed(2))!;
const pesos = (c: bigint) => `$ ${importe(c).replace(".", ",")}`;
const NOMBRE_REPETIDO = "Ya hay una caja con ese nombre en la sede";

async function exigirCuentas(db: Cliente, actorId: string, organizacionId: string, sedeId: string, permiso: PermisoCuenta) {
  exigirIds(sedeId);
  const actor = await asignacionesActor(db, actorId, organizacionId), franquiciadoDe = await mapaSedes(db, organizacionId);
  const puede = (p: PermisoCuenta) => actor.some(a => tienePermiso(a, p) && cubreSede(a, sedeId, franquiciadoDe));
  if (!puede(permiso)) throw new AccesoDenegado();
  return puede;
}

async function hoyDe(db: Cliente, sedeId: string, ahora = new Date()) {
  const s = await db.sede.findUniqueOrThrow({ where: { id: sedeId }, select: { timezone: true } });
  return aLocal(ahora, s.timezone).fecha;
}

// ─── Núcleo (dentro de la transacción de quien llama) ─────────────────────────

type Contexto = { organizacionId: string; sedeId: string; actorId: string };
type Cuenta = { id: string; nombre: string; tipo: TipoCuenta };

/** Una caja activa de la sede. Una de otra sede equivale a inexistente. */
export async function cuentaDeSede(db: Cliente, organizacionId: string, sedeId: string, cuentaId: string): Promise<Cuenta> {
  exigirIds(cuentaId);
  const c = await db.cuentaSede.findFirst({ where: { id: cuentaId, organizacionId, sedeId }, select: { id: true, nombre: true, tipo: true, activa: true } });
  if (!c) throw new AccesoDenegado();
  if (!c.activa) throw new DatosInvalidos(`La caja «${c.nombre}» está inactiva`);
  return c;
}

async function condicionCuenta(db: Cliente, cuentaId: string, hoy: string) {
  const c = await db.condicionCuenta.findFirst({ where: { cuentaId, desde: { lte: fechaDb(hoy) } }, orderBy: [{ desde: "desc" }, { orden: "desc" }], select: { cashbackPct: true, cashbackSobre: true } });
  return c && { cashbackPct: pct(c.cashbackPct), cashbackSobre: c.cashbackSobre };
}

type Alta = { tipo: TipoMovimientoCuenta; monto: bigint; fecha: string; disponibleDesde?: string; motivo?: string | null; aportante?: string; cobroId?: string; pagoId?: string; gastoId?: string; paseId?: string; revierteId?: string; origenId?: string; porcentaje?: bigint };
async function asentar(tx: Tx, ctx: Contexto, cuentaId: string, a: Alta, derivados: readonly Derivado[] = []) {
  const { fecha, disponibleDesde, monto, porcentaje, ...resto } = a;
  const m = await tx.movimientoCuenta.create({
    data: { organizacionId: ctx.organizacionId, sedeId: ctx.sedeId, cuentaId, registradoPorId: ctx.actorId, ...resto, monto: importe(monto), fecha: fechaDb(fecha), disponibleDesde: fechaDb(disponibleDesde ?? fecha), porcentaje: porcentaje === undefined ? null : ajusteDecimal(porcentaje) },
    select: { id: true },
  });
  for (const d of derivados) await asentar(tx, ctx, cuentaId, { ...d, fecha, origenId: m.id });
  return m;
}

/** Bloquea la caja y exige saldo disponible. A quien no ve saldos no se le dice cuánto hay. */
async function exigirDisponible(tx: Tx, cuenta: Cuenta, monto: bigint, hoy: string, verSaldo: boolean) {
  await tx.$queryRaw`SELECT id FROM "CuentaSede" WHERE id = ${cuenta.id}::uuid FOR UPDATE`;
  const s = await tx.movimientoCuenta.aggregate({ where: { cuentaId: cuenta.id, disponibleDesde: { lte: fechaDb(hoy) } }, _sum: { monto: true } });
  const hay = s._sum.monto ? centavos(s._sum.monto) : 0n;
  if (hay < monto) throw new DatosInvalidos(`La caja «${cuenta.nombre}» no tiene saldo disponible suficiente${verSaldo ? `: hay ${pesos(hay)} y se necesitan ${pesos(monto)}` : ""}`);
}

/**
 * Lo cobrado con un medio entra a la caja que ese medio tiene definida hoy, con su comisión y su plazo. Sin condición
 * cargada, o sin caja, no hace nada: el cobro queda registrado igual, como antes.
 */
export async function ingresarCobro(tx: Tx, ctx: Contexto, c: { medioPagoId: string | null; monto: bigint } & ({ cobroId: string } | { pagoId: string })) {
  if (!c.medioPagoId) return;
  const hoy = await hoyDe(tx, ctx.sedeId);
  const cond = await tx.condicionMedioPago.findFirst({ where: { organizacionId: ctx.organizacionId, medioPagoId: c.medioPagoId, desde: { lte: fechaDb(hoy) } }, orderBy: [{ desde: "desc" }, { orden: "desc" }] });
  if (!cond?.cuentaId) return;
  const origen = "cobroId" in c ? { cobroId: c.cobroId } : { pagoId: c.pagoId };
  await asentar(tx, ctx, cond.cuentaId, { tipo: "COBRO", monto: c.monto, fecha: hoy, disponibleDesde: sumarDias(hoy, cond.acreditacionDias), ...origen },
    derivadosDeCobro(c.monto, hoy, { comisionPct: pct(cond.comisionPct), acreditacionDias: cond.acreditacionDias }, await condicionCuenta(tx, cond.cuentaId, hoy)));
}

/** La seña online entra a la caja del medio Mercado Pago de la sede. */
export async function ingresarSena(tx: Tx, ctx: Contexto, pago: { id: string; monto: Prisma.Decimal }) {
  if (await tx.movimientoCuenta.count({ where: { pagoId: pago.id } })) return;
  const medio = await tx.medioPagoSede.findFirst({ where: { organizacionId: ctx.organizacionId, sedeId: ctx.sedeId, tipo: "MERCADO_PAGO" }, orderBy: [{ habilitado: "desc" }, { orden: "asc" }], select: { id: true } });
  await ingresarCobro(tx, ctx, { medioPagoId: medio?.id ?? null, monto: centavos(pago.monto), pagoId: pago.id });
}

/** El gasto sale de la caja, que tiene que tener saldo disponible. */
export async function egresarGasto(tx: Tx, ctx: Contexto, cuenta: Cuenta, gasto: { id: string; monto: bigint }) {
  const hoy = await hoyDe(tx, ctx.sedeId), puede = await puedeCuentas(tx, ctx);
  await exigirDisponible(tx, cuenta, gasto.monto, hoy, puede("cuenta:leer"));
  await asentar(tx, ctx, cuenta.id, { tipo: "GASTO", monto: -gasto.monto, fecha: hoy, gastoId: gasto.id }, derivadosDeSalida(gasto.monto, hoy, await condicionCuenta(tx, cuenta.id, hoy)));
}
async function puedeCuentas(tx: Tx, ctx: Contexto) {
  const actor = await asignacionesActor(tx, ctx.actorId, ctx.organizacionId), franquiciadoDe = await mapaSedes(tx, ctx.organizacionId);
  return (p: PermisoCuenta) => actor.some(a => tienePermiso(a, p) && cubreSede(a, ctx.sedeId, franquiciadoDe));
}

/**
 * Anula un movimiento y su comisión o cashback con sus reversos. Lo que todavía no se acreditó se anula con la misma
 * fecha de acreditación, para que no quede saldo disponible de menos. [SUPUESTO, doc 66] Al anular un cobro el proveedor
 * devuelve la comisión; si no fuera así, se corrige con un ajuste. Puede dejar el saldo en negativo: la plata ya salió.
 */
export async function revertirMovimientos(tx: Tx, ctx: Contexto, movimientoId: string, motivo: string, refs: { cobroId?: string; gastoId?: string; paseId?: string } = {}) {
  const m = await tx.movimientoCuenta.findUniqueOrThrow({ where: { id: movimientoId }, include: { derivados: { where: { tipo: { not: "REVERSO" } } } } });
  const hoy = await hoyDe(tx, ctx.sedeId);
  const disponible = (d: Date) => { const f = fechaTexto(d); return f > hoy ? f : hoy; };
  const r = await asentar(tx, ctx, m.cuentaId, { tipo: "REVERSO", monto: -centavos(m.monto), fecha: hoy, disponibleDesde: disponible(m.disponibleDesde), motivo, revierteId: m.id, ...refs });
  for (const d of m.derivados) await asentar(tx, ctx, m.cuentaId, { tipo: "REVERSO", monto: -centavos(d.monto), fecha: hoy, disponibleDesde: disponible(d.disponibleDesde), motivo, revierteId: d.id, origenId: r.id });
  return r;
}

// ─── Pases, aportes y ajustes ─────────────────────────────────────────────────

/** Una pata del pase: en la caja de recepción (que tiene que estar abierta) o en otra caja. */
async function pata(tx: Tx, ctx: Contexto, cuenta: Cuenta, paseId: string, monto: bigint, motivo: string, hoy: string, verSaldo: boolean) {
  if (cuenta.tipo === "RECEPCION") {
    const caja = await cajaAbiertaBloqueada(tx, ctx.organizacionId, ctx.sedeId);
    if (!caja) throw new DatosInvalidos(SIN_CAJA);
    await asentarMovimiento(tx, ctx.organizacionId, ctx.sedeId, ctx.actorId, caja, { tipo: monto > 0n ? "ENTRADA" : "SALIDA", monto, motivo, paseId });
    return;
  }
  if (monto < 0n) await exigirDisponible(tx, cuenta, -monto, hoy, verSaldo);
  await asentar(tx, ctx, cuenta.id, { tipo: "PASE", monto, fecha: hoy, motivo, paseId }, monto < 0n ? derivadosDeSalida(-monto, hoy, await condicionCuenta(tx, cuenta.id, hoy)) : []);
}
/** La de recepción primero y las demás por id: dos pases cruzados no se traban. */
const enOrden = <T extends { cuenta: Cuenta }>(patas: T[]) => [...patas].sort((a, b) => a.cuenta.tipo === "RECEPCION" ? -1 : b.cuenta.tipo === "RECEPCION" ? 1 : a.cuenta.id.localeCompare(b.cuenta.id));

/** Pasa saldo de una caja a otra de la misma sede, en una transacción. El total de la sede no cambia. */
export async function registrarPase(db: Database, actorId: string, organizacionId: string, datos: { sedeId: string; origenId: string; destinoId: string; monto: string; motivo: string }) {
  const v = validarPase(datos);
  if ("error" in v) throw new DatosInvalidos(v.error);
  return conReintento(() => db.$transaction(async tx => {
    const puede = await exigirCuentas(tx, actorId, organizacionId, datos.sedeId, "cuenta:alivio");
    const origen = await cuentaDeSede(tx, organizacionId, datos.sedeId, datos.origenId), destino = await cuentaDeSede(tx, organizacionId, datos.sedeId, datos.destinoId);
    if (!puede("cuenta:operar") && !esAlivio(origen.tipo, destino.tipo)) throw new AccesoDenegado();
    const ctx = { organizacionId, sedeId: datos.sedeId, actorId }, hoy = await hoyDe(tx, datos.sedeId);
    const pase = await tx.paseCuenta.create({ data: { organizacionId, sedeId: datos.sedeId, origenId: origen.id, destinoId: destino.id, monto: importe(v.monto), motivo: v.motivo, fecha: fechaDb(hoy), registradoPorId: actorId }, select: { id: true } });
    for (const p of enOrden([{ cuenta: origen, monto: -v.monto }, { cuenta: destino, monto: v.monto }])) await pata(tx, ctx, p.cuenta, pase.id, p.monto, v.motivo, hoy, puede("cuenta:leer"));
    await auditar(tx, organizacionId, actorId, "cuenta.pase", "PaseCuenta", pase.id, { origen: origen.nombre, destino: destino.nombre, monto: importe(v.monto), motivo: v.motivo });
    return pase;
  }));
}

/** Anula un pase entero con otro al revés. La caja que lo recibió tiene que tener todavía ese saldo. */
export async function revertirPase(db: Database, actorId: string, organizacionId: string, paseId: string, motivo: string) {
  exigirIds(paseId);
  const m = validarMotivoCuenta(motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  try {
    return await conReintento(() => db.$transaction(async tx => {
      const p = await tx.paseCuenta.findFirst({ where: { id: paseId, organizacionId }, include: { origen: true, destino: true, reverso: { select: { id: true } }, movimientos: { where: { tipo: "PASE" } }, movimientosCaja: true } });
      if (!p) throw new AccesoDenegado();
      await exigirCuentas(tx, actorId, organizacionId, p.sedeId, "cuenta:operar");
      if (p.revierteId) throw new DatosInvalidos("Una anulación no se anula: hacé el pase de nuevo");
      if (p.reverso) throw new DatosInvalidos("El pase ya fue anulado");
      const ctx = { organizacionId, sedeId: p.sedeId, actorId }, hoy = await hoyDe(tx, p.sedeId);
      const r = await tx.paseCuenta.create({ data: { organizacionId, sedeId: p.sedeId, origenId: p.destinoId, destinoId: p.origenId, monto: p.monto, motivo: m.motivo, fecha: fechaDb(hoy), revierteId: p.id, registradoPorId: actorId }, select: { id: true } });
      for (const { cuenta } of enOrden([{ cuenta: p.origen }, { cuenta: p.destino }])) {
        if (cuenta.tipo === "RECEPCION") {
          const original = p.movimientosCaja[0]!, caja = await cajaAbiertaBloqueada(tx, organizacionId, p.sedeId);
          if (!caja) throw new DatosInvalidos(SIN_CAJA);
          await asentarMovimiento(tx, organizacionId, p.sedeId, actorId, caja, { tipo: "REVERSO", monto: -centavos(original.monto), motivo: m.motivo, revierteId: original.id, paseId: r.id });
          continue;
        }
        if (cuenta.id === p.destinoId) await exigirDisponible(tx, cuenta, centavos(p.monto), hoy, true);
        await revertirMovimientos(tx, ctx, p.movimientos.find(x => x.cuentaId === cuenta.id)!.id, m.motivo, { paseId: r.id });
      }
      await auditar(tx, organizacionId, actorId, "cuenta.pase.anular", "PaseCuenta", p.id, { reversoId: r.id, motivo: m.motivo });
      return r;
    }));
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos("El pase ya fue anulado");
    throw e;
  }
}

/** Dinero que pone un socio en una caja de aportes. No es una venta ni un ingreso del resultado. */
export async function registrarAporte(db: Database, actorId: string, organizacionId: string, datos: { cuentaId: string; monto: string; aportante: string; motivo?: string | null }) {
  const v = validarAporte(datos);
  if ("error" in v) throw new DatosInvalidos(v.error);
  return db.$transaction(async tx => {
    const { cuenta, ctx } = await cuentaPropia(tx, actorId, organizacionId, datos.cuentaId);
    if (cuenta.tipo !== "APORTES") throw new DatosInvalidos("Los aportes entran en una caja de aportes: después hacé un pase");
    const m = await asentar(tx, ctx, cuenta.id, { tipo: "APORTE", monto: v.monto, fecha: await hoyDe(tx, ctx.sedeId), aportante: v.aportante, motivo: v.motivo });
    await auditar(tx, organizacionId, actorId, "cuenta.aporte", "MovimientoCuenta", m.id, { cuenta: cuenta.nombre, monto: importe(v.monto), aportante: v.aportante });
    return m;
  });
}

/** Corrige el saldo contra la cuenta real, o carga el que había al empezar a usarla. Lleva signo y motivo. */
export async function registrarAjuste(db: Database, actorId: string, organizacionId: string, datos: { cuentaId: string; monto: string; motivo: string }) {
  const v = validarAjusteCuenta(datos);
  if ("error" in v) throw new DatosInvalidos(v.error);
  return db.$transaction(async tx => {
    const { cuenta, ctx } = await cuentaPropia(tx, actorId, organizacionId, datos.cuentaId);
    if (cuenta.tipo === "RECEPCION") throw new DatosInvalidos("El efectivo de recepción se corrige en su caja, con una entrada o una salida");
    const m = await asentar(tx, ctx, cuenta.id, { tipo: "AJUSTE", monto: v.monto, fecha: await hoyDe(tx, ctx.sedeId), motivo: v.motivo });
    await auditar(tx, organizacionId, actorId, "cuenta.ajuste", "MovimientoCuenta", m.id, { cuenta: cuenta.nombre, monto: importe(v.monto), motivo: v.motivo });
    return m;
  });
}

async function cuentaPropia(tx: Tx, actorId: string, organizacionId: string, cuentaId: string) {
  exigirIds(cuentaId);
  const c = await tx.cuentaSede.findFirst({ where: { id: cuentaId, organizacionId }, select: { sedeId: true } });
  if (!c) throw new AccesoDenegado();
  await exigirCuentas(tx, actorId, organizacionId, c.sedeId, "cuenta:operar");
  return { cuenta: await cuentaDeSede(tx, organizacionId, c.sedeId, cuentaId), ctx: { organizacionId, sedeId: c.sedeId, actorId } };
}

/** Anula un aporte o un ajuste. Cobros, gastos y pases se anulan desde donde se hicieron. */
export async function revertirMovimientoCuenta(db: Database, actorId: string, organizacionId: string, movimientoId: string, motivo: string) {
  exigirIds(movimientoId);
  const m = validarMotivoCuenta(motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  try {
    return await db.$transaction(async tx => {
      const o = await tx.movimientoCuenta.findFirst({ where: { id: movimientoId, organizacionId }, select: { sedeId: true, tipo: true, reverso: { select: { id: true } } } });
      if (!o) throw new AccesoDenegado();
      await exigirCuentas(tx, actorId, organizacionId, o.sedeId, "cuenta:operar");
      if (!revertibleDesdeCuenta(o.tipo)) throw new DatosInvalidos("Desde la caja solo se anulan aportes y ajustes. Un cobro se anula desde la venta y un gasto desde Gastos");
      if (o.reverso) throw new DatosInvalidos("Ese movimiento ya fue anulado");
      const r = await revertirMovimientos(tx, { organizacionId, sedeId: o.sedeId, actorId }, movimientoId, m.motivo);
      await auditar(tx, organizacionId, actorId, "cuenta.reverso", "MovimientoCuenta", movimientoId, { reversoId: r.id, motivo: m.motivo });
      return r;
    });
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos("Ese movimiento ya fue anulado");
    throw e;
  }
}

// ─── Configuración ────────────────────────────────────────────────────────────

export async function crearCuenta(db: Database, actorId: string, organizacionId: string, datos: { sedeId: string; nombre: string; tipo: string }) {
  const v = validarNombreCuenta(datos.nombre);
  if ("error" in v) throw new DatosInvalidos(v.error);
  if (!(TIPOS_CUENTA_NUEVA as readonly string[]).includes(datos.tipo)) throw new DatosInvalidos("Elegí el tipo de caja");
  try {
    return await db.$transaction(async tx => {
      await exigirCuentas(tx, actorId, organizacionId, datos.sedeId, "cuenta:operar");
      const actuales = await tx.$queryRaw<{ orden: number }[]>`SELECT orden FROM "CuentaSede" WHERE "organizacionId" = ${organizacionId}::uuid AND "sedeId" = ${datos.sedeId}::uuid FOR UPDATE`;
      if (actuales.length >= MAX_CUENTAS_SEDE) throw new DatosInvalidos(`Hasta ${MAX_CUENTAS_SEDE} cajas por sede`);
      const c = await tx.cuentaSede.create({ data: { organizacionId, sedeId: datos.sedeId, nombre: v.nombre, tipo: datos.tipo as TipoCuenta, orden: Math.max(-1, ...actuales.map(a => a.orden)) + 1 }, select: { id: true } });
      await auditar(tx, organizacionId, actorId, "cuenta.crear", "CuentaSede", c.id, { sedeId: datos.sedeId, nombre: v.nombre, tipo: datos.tipo });
      return c;
    });
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos(NOMBRE_REPETIDO);
    throw e;
  }
}

/** Renombra, desactiva o reactiva. Para desactivarla no puede tener saldo ni recibir cobros. */
export async function actualizarCuenta(db: Database, actorId: string, organizacionId: string, cuentaId: string, cambios: { nombre?: string; activa?: boolean }) {
  exigirIds(cuentaId);
  const data: Prisma.CuentaSedeUpdateInput = {};
  if (cambios.nombre !== undefined) {
    const v = validarNombreCuenta(cambios.nombre);
    if ("error" in v) throw new DatosInvalidos(v.error);
    data.nombre = v.nombre;
  }
  if (cambios.activa !== undefined) data.activa = cambios.activa;
  try {
    await db.$transaction(async tx => {
      const c = await tx.cuentaSede.findFirst({ where: { id: cuentaId, organizacionId } });
      if (!c) throw new AccesoDenegado();
      await exigirCuentas(tx, actorId, organizacionId, c.sedeId, "cuenta:operar");
      if (cambios.activa === false) {
        if (c.tipo === "RECEPCION") throw new DatosInvalidos("La caja de recepción no se desactiva");
        // El mismo lock que toma quien define a qué caja entra un medio.
        await tx.$queryRaw`SELECT id FROM "CuentaSede" WHERE id = ${c.id}::uuid FOR UPDATE`;
        const s = await tx.movimientoCuenta.aggregate({ where: { cuentaId: c.id }, _sum: { monto: true } });
        if (s._sum.monto && !s._sum.monto.isZero()) throw new DatosInvalidos("La caja tiene saldo: pasalo a otra antes de desactivarla");
        const hoy = await hoyDe(tx, c.sedeId), medios = await tx.medioPagoSede.findMany({ where: { sedeId: c.sedeId }, select: { nombre: true, condiciones: { orderBy: { orden: "asc" }, select: { desde: true, cuentaId: true } } } });
        const usa = medios.find(m => { const cs = m.condiciones.map(x => ({ desde: fechaTexto(x.desde), cuentaId: x.cuentaId })); return vigenteEn(cs, hoy)?.cuentaId === c.id || cs.some(x => x.desde > hoy && x.cuentaId === c.id); });
        if (usa) throw new DatosInvalidos(`Lo que se cobra con «${usa.nombre}» entra a esta caja: cambialo antes de desactivarla`);
      }
      await tx.cuentaSede.update({ where: { id: c.id }, data });
      await auditar(tx, organizacionId, actorId, "cuenta.actualizar", "CuentaSede", c.id, data as Prisma.InputJsonValue);
    });
  } catch (e) {
    if (esUnico(e)) throw new DatosInvalidos(NOMBRE_REPETIDO);
    throw e;
  }
}

/** Qué cobra el proveedor de un medio, en cuántos días acredita y a qué caja entra, desde una fecha. */
export async function guardarCondicionMedio(db: Database, actorId: string, organizacionId: string, datos: { medioPagoId: string; cuentaId: string | null; comision: string; dias: string; desde: string }) {
  exigirIds(datos.medioPagoId, datos.cuentaId);
  return db.$transaction(async tx => {
    const medio = await tx.medioPagoSede.findFirst({ where: { id: datos.medioPagoId, organizacionId }, select: { id: true, sedeId: true, nombre: true, tipo: true } });
    if (!medio) throw new AccesoDenegado();
    await exigirCuentas(tx, actorId, organizacionId, medio.sedeId, "cuenta:operar");
    if (medio.tipo === "EFECTIVO") throw new DatosInvalidos("El efectivo siempre entra a la caja de recepción");
    const v = validarCondicionMedio(datos, await hoyDe(tx, medio.sedeId));
    if ("error" in v) throw new DatosInvalidos(v.error);
    if (datos.cuentaId) {
      await tx.$queryRaw`SELECT id FROM "CuentaSede" WHERE id = ${datos.cuentaId}::uuid FOR UPDATE`;
      const c = await cuentaDeSede(tx, organizacionId, medio.sedeId, datos.cuentaId);
      if (c.tipo !== "DIGITAL") throw new DatosInvalidos("Lo que no es efectivo entra a un posnet o cuenta digital");
    } else if (v.comisionPct > 0n || v.acreditacionDias > 0) throw new DatosInvalidos("Elegí a qué caja entra: sin caja no se calculan la comisión ni la acreditación");
    const c = await tx.condicionMedioPago.create({ data: { organizacionId, sedeId: medio.sedeId, medioPagoId: medio.id, cuentaId: datos.cuentaId, desde: fechaDb(v.desde), comisionPct: ajusteDecimal(v.comisionPct), acreditacionDias: v.acreditacionDias, creadaPorId: actorId }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, "cuenta.condicion_medio", "MedioPagoSede", medio.id, { medio: medio.nombre, cuentaId: datos.cuentaId, desde: v.desde, comision: ajusteDecimal(v.comisionPct), dias: v.acreditacionDias });
    return c;
  });
}

/** El cashback de una caja digital desde una fecha. */
export async function guardarCondicionCuenta(db: Database, actorId: string, organizacionId: string, datos: { cuentaId: string; cashback: string; sobre: string; desde: string }) {
  return db.$transaction(async tx => {
    const { cuenta, ctx } = await cuentaPropia(tx, actorId, organizacionId, datos.cuentaId);
    if (cuenta.tipo !== "DIGITAL") throw new DatosInvalidos("Solo un posnet o cuenta digital da cashback");
    const v = validarCondicionCuenta(datos, await hoyDe(tx, ctx.sedeId));
    if ("error" in v) throw new DatosInvalidos(v.error);
    const c = await tx.condicionCuenta.create({ data: { organizacionId, cuentaId: cuenta.id, desde: fechaDb(v.desde), cashbackPct: ajusteDecimal(v.cashbackPct), cashbackSobre: v.cashbackSobre, creadaPorId: actorId }, select: { id: true } });
    await auditar(tx, organizacionId, actorId, "cuenta.condicion", "CuentaSede", cuenta.id, { desde: v.desde, cashback: ajusteDecimal(v.cashbackPct), sobre: v.cashbackSobre });
    return c;
  });
}

// ─── Consultas ────────────────────────────────────────────────────────────────

/** El efectivo de recepción: el esperado de la caja abierta o, cerrada, lo contado en el último cierre. */
async function saldoRecepcion(db: Cliente, organizacionId: string, sedeId: string) {
  const c = await db.caja.findFirst({ where: { organizacionId, sedeId }, orderBy: [{ estado: "asc" }, { abiertaEn: "desc" }], select: { id: true, estado: true, montoInicial: true, contado: true } });
  if (!c) return { abierta: false, disponible: 0n };
  if (c.estado === "CERRADA") return { abierta: false, disponible: centavos(c.contado!) };
  const s = await db.movimientoCaja.aggregate({ where: { cajaId: c.id }, _sum: { monto: true } });
  return { abierta: true, disponible: centavos(c.montoInicial) + (s._sum.monto ? centavos(s._sum.monto) : 0n) };
}

/** Las cajas de la sede con su saldo disponible y a acreditar, y el total. Solo el dueño. */
export async function resumenCuentas(db: Database, actorId: string, organizacionId: string, sedeId: string, ahora = new Date()) {
  const puede = await exigirCuentas(db, actorId, organizacionId, sedeId, "cuenta:leer");
  const hoy = await hoyDe(db, sedeId, ahora);
  const suma = (disponibleDesde: Prisma.DateTimeFilter) => db.movimientoCuenta.groupBy({ by: ["cuentaId"], where: { organizacionId, sedeId, disponibleDesde }, _sum: { monto: true }, _min: { disponibleDesde: true } });
  const [cuentas, listas, futuras, recepcion] = await Promise.all([
    db.cuentaSede.findMany({ where: { organizacionId, sedeId }, orderBy: [{ orden: "asc" }, { createdAt: "asc" }] }),
    suma({ lte: fechaDb(hoy) }), suma({ gt: fechaDb(hoy) }), saldoRecepcion(db, organizacionId, sedeId),
  ]);
  const de = (l: typeof listas, id: string) => { const m = l.find(x => x.cuentaId === id)?._sum.monto; return m ? centavos(m) : 0n; };
  const lista = cuentas.map(c => ({
    id: c.id, nombre: c.nombre, tipo: c.tipo, activa: c.activa,
    disponible: c.tipo === "RECEPCION" ? recepcion.disponible : de(listas, c.id), aAcreditar: de(futuras, c.id),
    proxima: (d => d ? fechaTexto(d) : null)(futuras.find(x => x.cuentaId === c.id)?._min.disponibleDesde),
  }));
  return {
    hoy, puedeOperar: puede("cuenta:operar"), recepcionAbierta: recepcion.abierta, cuentas: lista,
    disponible: lista.reduce((s, c) => s + c.disponible, 0n), aAcreditar: lista.reduce((s, c) => s + c.aAcreditar, 0n),
  };
}

const MAX_MOVIMIENTOS = 200;
/** Una caja (que no es la de recepción) con sus últimos movimientos y su configuración. Solo el dueño. */
export async function obtenerCuenta(db: Database, actorId: string, organizacionId: string, cuentaId: string, ahora = new Date()) {
  exigirIds(cuentaId);
  const c = await db.cuentaSede.findFirst({ where: { id: cuentaId, organizacionId }, include: { condiciones: { orderBy: [{ desde: "desc" }, { orden: "desc" }] } } });
  if (!c || c.tipo === "RECEPCION") throw new AccesoDenegado();
  const resumen = await resumenCuentas(db, actorId, organizacionId, c.sedeId, ahora);
  const movimientos = await db.movimientoCuenta.findMany({
    where: { organizacionId, cuentaId }, orderBy: { orden: "desc" }, take: MAX_MOVIMIENTOS,
    include: { reverso: { select: { id: true } }, cobro: { select: { ventaId: true, medioNombre: true } }, pago: { select: { externoId: true } }, gasto: { select: { descripcion: true } }, pase: { select: { origenId: true, revierteId: true, reverso: { select: { id: true } }, origen: { select: { nombre: true } }, destino: { select: { nombre: true } } } } },
  });
  const nombre = new Map((await db.usuario.findMany({ where: { id: { in: [...new Set(movimientos.map(m => m.registradoPorId))] } }, select: { id: true, nombre: true } })).map(u => [u.id, u.nombre]));
  const condiciones = c.condiciones.map(x => ({ id: x.id, desde: fechaTexto(x.desde), cashbackPct: pct(x.cashbackPct), cashbackSobre: x.cashbackSobre }));
  return {
    ...resumen.cuentas.find(x => x.id === c.id)!, sedeId: c.sedeId, hoy: resumen.hoy, puedeOperar: resumen.puedeOperar,
    condicion: vigenteEn([...condiciones].reverse(), resumen.hoy), condiciones, recortado: movimientos.length === MAX_MOVIMIENTOS,
    movimientos: movimientos.map(m => ({
      id: m.id, tipo: m.tipo, monto: centavos(m.monto), fecha: fechaTexto(m.fecha), disponibleDesde: fechaTexto(m.disponibleDesde), porcentaje: m.porcentaje && pct(m.porcentaje),
      motivo: m.motivo, aportante: m.aportante, registradoEn: m.createdAt, por: nombre.get(m.registradoPorId) ?? "el sistema", ventaId: m.cobro?.ventaId ?? null,
      detalle: m.cobro ? m.cobro.medioNombre : m.pago ? "Seña online" : m.gasto ? m.gasto.descripcion : m.pase ? `${m.pase.origen.nombre} → ${m.pase.destino.nombre}` : null,
      paseId: m.tipo === "PASE" && !m.pase!.reverso ? m.paseId : null, revertido: !!m.reverso, revertible: revertibleDesdeCuenta(m.tipo) && !m.reverso,
    })),
  };
}

/** Los medios de la sede que no son efectivo, con lo que rige hoy y lo que empieza más adelante. Solo el dueño. */
export async function condicionesMedios(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  const puede = await exigirCuentas(db, actorId, organizacionId, sedeId, "cuenta:leer");
  const hoy = await hoyDe(db, sedeId);
  const medios = await db.medioPagoSede.findMany({ where: { organizacionId, sedeId, tipo: { not: "EFECTIVO" } }, orderBy: [{ orden: "asc" }, { createdAt: "asc" }], include: { condiciones: { orderBy: { orden: "asc" }, include: { cuenta: { select: { nombre: true } } } } } });
  return {
    hoy, puedeOperar: puede("cuenta:operar"),
    medios: medios.map(m => {
      const cs = m.condiciones.map(x => ({ desde: fechaTexto(x.desde), cuentaId: x.cuentaId, cuenta: x.cuenta?.nombre ?? null, comisionPct: pct(x.comisionPct), acreditacionDias: x.acreditacionDias }));
      return { id: m.id, nombre: m.nombre, tipo: m.tipo as MedioCobro, habilitado: m.habilitado, ajuste: pct(m.ajustePct), vigente: vigenteEn(cs, hoy), proximas: cs.filter(x => x.desde > hoy) };
    }),
  };
}

/**
 * Las cajas activas para elegir de dónde sale un gasto, un sueldo o un adelanto, o a dónde va un alivio. Solo nombre y
 * tipo: los saldos los ve el dueño. Quien llama muestra la pantalla que corresponde; pagar vuelve a autorizar.
 */
export async function cajasParaElegir(db: Database, actorId: string, organizacionId: string, sedeId: string) {
  const puede = await exigirCuentas(db, actorId, organizacionId, sedeId, "cuenta:alivio");
  const cuentas = await db.cuentaSede.findMany({ where: { organizacionId, sedeId, activa: true }, orderBy: [{ orden: "asc" }, { createdAt: "asc" }], select: { id: true, nombre: true, tipo: true } });
  return { verSaldos: puede("cuenta:leer"), cuentas };
}

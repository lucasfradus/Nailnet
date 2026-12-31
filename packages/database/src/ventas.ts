// O01 · Cobros manuales y ventas mixtas (y M03, aplicación de la seña). Ver docs/27-ventas-caja.md.
// Cada operación autoriza en el repositorio con el alcance del actor (cubreSede): un ID de sede, venta
// o reserva fuera del alcance equivale a un recurso inexistente (AccesoDenegado).
//
// Facturación (D9, doc 36): cada cobro por Mercado Pago encola su factura en `asentarCobros` (si la sede no
// lo apagó) y la anulación encola las notas de crédito. La factura manual vive en facturacion.ts.
import { AccesoDenegado } from "@nailnet/domain";
import { aLocal, validarFecha } from "@nailnet/domain/agenda";
import { aCentavos, importe } from "@nailnet/domain/catalogo";
import { aMilesimas, cantidadTexto, decimal, desdeDecimal, subtotalCentavos, validarCantidad } from "@nailnet/domain/stock";
import { MAX_SERVICIOS_COMANDA, calcularVenta, claveValida, descuentoDe, esEfectivo, estadoSegunCobros, precioCobrado, resumirCobros, saldoVenta, validarCobros, validarMotivo, type CobroEntrada, type CobroValidado, type LineaVenta, type MedioCobro } from "@nailnet/domain/ventas";
import type { Database } from "./client.ts";
import { Prisma } from "../generated/client/client.ts";
import { DatosInvalidos, auditar, exigirIds } from "./access.ts";
import { asignacion, conCorrecciones, nombrePersona } from "./asignacion-venta.ts";
import { ingresarCobro, revertirMovimientos } from "./cuentas.ts";
import { SIN_CAJA, asentarMovimiento, cajaAbiertaBloqueada, centavos, exigirSedeVenta, hayCajaAbierta } from "./caja.ts";
import { conReintento } from "./reservas.ts";
import { egresarPorVenta, reponerPorAnulacionVenta, type ItemCantidad } from "./stock.ts";
import { mediosHabilitados, redondeoSede } from "./medios-pago.ts";
import { congelarComisiones } from "./comisiones.ts";
import { emitirGiftCard } from "./gift-cards.ts";
import { anularPackDeVenta, asignarSesion, crearPackCliente, efectivoDelPack, liberarSinUsar, packsParaCobrar, sesionesPorCobrar, ultimaQueAtendio } from "./packs.ts";
import { cadenaReserva, devolverUsos, saldoDisponible, usarSaldo } from "./saldo-favor.ts";
import { facturarCobroMercadoPago, revertirFacturasDeVenta } from "./facturacion.ts";
import { validarGiftCard, type DatosGiftCard, type GiftCardValida } from "@nailnet/domain/gift-cards";
import { textoSesiones } from "@nailnet/domain/packs";
import { desdePorcentajeDecimal, porcentajeDecimal, validarMotivoBonificacion, validarMotivoCambioProfesional } from "@nailnet/domain/comisiones";
import { ajusteDecimal, precioDelMedio, totalesConMedio, type LineaPrecio, type Redondeo } from "@nailnet/domain/medios-pago";

type Tx = Prisma.TransactionClient;
/** Así empieza el motivo del cambio de profesional en una venta rehecha por cambio de precio (doc 57). */
export const MOTIVO_VENTA_REHECHA = "Viene de la venta ";
const esUnico = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const fechaDb = (f: string) => new Date(`${f}T00:00:00Z`);
const fechaTexto = (d: Date) => d.toISOString().slice(0, 10);
const nombreCompleto = (p: { nombre: string; apellido: string | null } | null | undefined) => p ? [p.nombre, p.apellido].filter(Boolean).join(" ") : "";

export const SIN_CAJA_EFECTIVO = "Para cobrar en efectivo abrí la caja de la sede (menú Caja). Con tarjeta, transferencia o Mercado Pago se puede cobrar con la caja cerrada.";

// ─── Anticipo (seña de Mercado Pago) ──────────────────────────────────────────

/**
 * Seña aprobada que respalda el turno: la de la reserva o la de las que reemplazó al reprogramarse (el
 * pago queda contra la reserva original, doc 23). Solo cuenta APROBADO: A_DEVOLVER y REEMBOLSADO no
 * son anticipo. Si hubiera más de una, no se adivina: se pide revisarlo.
 */
async function anticipoDe(tx: Tx, organizacionId: string, sedeId: string, reservaId: string) {
  const cadena = await cadenaReserva(tx, organizacionId, reservaId);
  const pagos = await tx.pago.findMany({ where: { organizacionId, reservaId: { in: cadena }, estado: "APROBADO", saldoAFavor: { is: null } }, select: { id: true, monto: true, sedeId: true } });
  if (pagos.length > 1) throw new DatosInvalidos("El turno tiene más de una seña aprobada: revisalo antes de cobrar");
  const pago = pagos[0];
  if (!pago) return null;
  if (pago.sedeId !== sedeId) throw new DatosInvalidos("La seña del turno se cobró en otra sede: revisalo antes de cobrar");
  return { pagoId: pago.id, monto: centavos(pago.monto) };
}

// ─── Núcleo: cobros bajo lock ─────────────────────────────────────────────────

/** `cubierto`: lo que ya estaba pagado antes de cobrar, la seña del turno y el saldo a favor usado (doc 68). */
type VentaBloqueada = { id: string; sedeId: string; estado: string; total: bigint; cubierto: bigint; cobrado: bigint };

const cubiertoDe = (v: { anticipo: Prisma.Decimal; saldoAFavor: Prisma.Decimal }) => centavos(v.anticipo) + centavos(v.saldoAFavor);

/** Bloquea la venta (FOR UPDATE) y suma sus cobros netos. Dos cobros simultáneos se serializan aquí. */
async function bloquearVenta(tx: Tx, organizacionId: string, ventaId: string): Promise<VentaBloqueada | null> {
  const [v] = await tx.$queryRaw<{ id: string; sedeId: string; estado: string; total: string; cubierto: string }[]>`
    SELECT id::text AS id, "sedeId"::text AS "sedeId", estado::text AS estado, total::text AS total, (anticipo + "saldoAFavor")::text AS cubierto
    FROM "Venta" WHERE id = ${ventaId}::uuid AND "organizacionId" = ${organizacionId}::uuid FOR UPDATE`;
  if (!v) return null;
  const [s] = await tx.$queryRaw<{ total: string }[]>`SELECT COALESCE(sum(monto), 0)::text AS total FROM "CobroVenta" WHERE "ventaId" = ${ventaId}::uuid`;
  return { id: v.id, sedeId: v.sedeId, estado: v.estado, total: centavos(v.total), cubierto: centavos(v.cubierto), cobrado: centavos(s!.total) };
}

/**
 * Inserta cobros de una venta ya bloqueada. El efectivo exige caja abierta y genera su ingreso de caja;
 * los demás medios quedan asociados a la caja si hay una abierta (para el resumen por medio del cierre)
 * y nunca suman al efectivo esperado.
 */
async function asentarCobros(tx: Tx, organizacionId: string, actorId: string, venta: VentaBloqueada, cobros: CobroValidado[], clave?: string) {
  if (!cobros.length) return;
  const caja = await cajaAbiertaBloqueada(tx, organizacionId, venta.sedeId);
  if (!caja && cobros.some(c => esEfectivo(c.medio))) throw new DatosInvalidos(SIN_CAJA_EFECTIVO);
  for (const [i, c] of cobros.entries()) {
    const cobro = await tx.cobroVenta.create({
      data: { organizacionId, sedeId: venta.sedeId, ventaId: venta.id, tipo: "COBRO", medio: c.medio, medioPagoId: c.medioPagoId, medioNombre: c.medioNombre, monto: importe(c.monto), referencia: c.referencia, cajaId: caja?.id ?? null, claveIdempotencia: i === 0 ? clave : undefined, registradoPorId: actorId },
      select: { id: true },
    });
    if (esEfectivo(c.medio)) await asentarMovimiento(tx, organizacionId, venta.sedeId, actorId, caja!, { tipo: "INGRESO_COBRO", monto: c.monto, cobroId: cobro.id });
    // Doc 66: lo demás entra a la caja de su medio, con la comisión y el plazo del proveedor.
    else await ingresarCobro(tx, { organizacionId, sedeId: venta.sedeId, actorId }, { medioPagoId: c.medioPagoId, cobroId: cobro.id, monto: c.monto });
    // Doc 36: lo que entra por Mercado Pago se factura solo (si la sede no lo apagó y tiene la facturación configurada).
    if (c.medio === "MERCADO_PAGO") await facturarCobroMercadoPago(tx, organizacionId, actorId, { id: cobro.id, ventaId: venta.id, sedeId: venta.sedeId, monto: c.monto });
    venta.cobrado += c.monto;
  }
}

/** Si la seña, el saldo a favor y los cobros cubren el total, la venta pasa a COMPLETADA (desde ahí se puede facturar a mano, doc 36). */
async function completarSiCorresponde(tx: Tx, venta: VentaBloqueada) {
  if (venta.estado !== "PENDIENTE" || estadoSegunCobros(venta.total, venta.cubierto, venta.cobrado) !== "COMPLETADA") return venta.estado;
  await tx.venta.update({ where: { id: venta.id }, data: { estado: "COMPLETADA", completadaEn: new Date() } });
  venta.estado = "COMPLETADA";
  return venta.estado;
}

// ─── Alta de venta ────────────────────────────────────────────────────────────

/**
 * Una línea de la comanda: el servicio realmente hecho, quién lo hizo y lo que se cobró. `reservaItemId`
 * la vincula con el ítem del turno (si el servicio coincide); una línea sin él es un servicio agregado al
 * cobrar, que no vuelve a reservar agenda (ya terminó). `precio` vacío = el propuesto.
 */
export type ServicioComanda = {
  servicioId: string; profesionalId: string; precio?: string | null; reservaItemId?: string | null;
  /** Doc 57: obligatorio si `profesionalId` no es quien figura en el ítem del turno. Queda en la auditoría de la venta. */
  motivoCambioProfesional?: string | null;
  /**
   * Bonificado (doc 33): no se le cobra a la clienta (precio 0, lo escrito en precio se ignora); quien lo
   * hizo cobra su comisión igual. Motivo obligatorio; opcional, la profesional que hizo el trabajo que se rehízo.
   */
  bonificado?: boolean; motivoBonificacion?: string | null; bonificaProfesionalId?: string | null;
  /**
   * Canje con gift card (doc 35): el servicio de la tarjeta que se usa. Se cobra 0, pero la profesional cobra
   * su comisión (el local ya cobró al venderla). No se combina con bonificado.
   */
  giftCardItemId?: string | null;
  /**
   * Se paga con una sesión de un pack (doc 69): el pack de la clienta, o «NUEVO» si es el que se vende en este mismo
   * cobro (`pack`). Se cobra 0 y quien la hizo cobra la comisión por sesión del pack, no la de sus reglas.
   */
  sesionPack?: string | null;
};
/** Cómo se indica que la línea usa el pack que se vende en el mismo cobro. */
export const PACK_NUEVO = "NUEVO";

export type DatosVenta = {
  sedeId: string;
  /** Turno ATENDIDO que se cobra (con o sin reserva previa). Sin turno: venta de productos sueltos. */
  reservaId?: string | null;
  /**
   * Comanda: los servicios realmente hechos. Sin indicar, se cobran los del turno al precio pactado.
   * Solo con turno: los servicios se cobran contra un turno.
   */
  servicios?: ServicioComanda[];
  productos: ItemCantidad[];
  descuento?: string | null;
  /**
   * Cuánto usar del saldo a favor de la clienta del turno en la sede (doc 68). Si supera lo que falta pagar después
   * de la seña, se usa solo eso y el resto le queda.
   */
  saldoAFavor?: string | null;
  /** Cobros a registrar junto con la venta (pueden ser varios medios). Lo que falte se cobra después. */
  cobros: CobroEntrada[];
  /** D22: medio de pago de la sede cuyo precio se aplica (null = lista). Puede no ser el de los cobros. */
  medioPrecio?: string | null;
  /**
   * Venta de una gift card (doc 35): sin turno ni productos. Cuesta lo que sus servicios en la sede, con el
   * precio del medio, y se emite con un código al portador al registrarse la venta.
   */
  giftCard?: DatosGiftCard | null;
  /**
   * Venta de un pack (doc 69): uno del catálogo (`packId`) o el que la clienta reservó en el portal (`packClienteId`),
   * que se paga al cobrar su primer turno. Sin turno va solo y hay que decir de quién es (`clienteId`).
   */
  pack?: { packId?: string | null; packClienteId?: string | null; clienteId?: string | null } | null;
  /**
   * Cobra todo el saldo con este medio, sin que la pantalla calcule el monto (lo calcula el repositorio con el
   * precio del medio). Reemplaza a `cobros`. Lo usa la venta de gift cards, que se cobra siempre en el acto.
   */
  cobroTotal?: { medio: string; referencia?: string | null } | null;
  /** Clave del formulario: un doble envío devuelve la misma venta. */
  claveIdempotencia: string;
};
export type VentaRegistrada = { id: string; estado: string; saldo: string; repetida: boolean };

type Linea = LineaVenta & {
  tipo: "SERVICIO" | "PRODUCTO" | "GIFT_CARD" | "PACK"; descripcion: string; precioLista: bigint | null; precioMedio: bigint | null;
  reservaItemId?: string | null; servicioId?: string; profesionalId?: string; productoId?: string;
  bonificacion?: { motivo: string; profesionalId: string | null } | null;
  giftCardItemId?: string | null;
  sesionPack?: string | null;
  cambioProfesional?: { servicio: string; deProfesionalId: string; de: string; aProfesionalId: string; a: string; motivo: string } | null;
};
/** La gift card que se vende: datos validados y el precio de cada servicio (con el medio) al venderla. */
type GiftCardAEmitir = GiftCardValida & { items: { servicioId: string; nombre: string; precio: bigint }[] };

type ItemTurno = { id: string; servicioId: string; profesionalId: string; precio: Prisma.Decimal; servicio: { nombre: string }; profesional: { nombre: string; apellido: string | null } };

/**
 * Arma las líneas de servicio de la comanda. Cada servicio tiene que estar habilitado en la sede y la
 * profesional tiene que trabajar en ella. Precio propuesto: el pactado en el turno si la línea es un ítem
 * del turno con el mismo servicio; si no, el de lista de la sede. El cobrado es editable. Agregar un
 * servicio no reserva agenda: ya se hizo.
 */
async function lineasDeComanda(tx: Tx, organizacionId: string, sedeId: string, itemsTurno: ItemTurno[], comanda: ServicioComanda[], conMedio: (lista: bigint | null, servicioId: string) => bigint | null): Promise<Linea[]> {
  if (comanda.length > MAX_SERVICIOS_COMANDA) throw new DatosInvalidos(`Hasta ${MAX_SERVICIOS_COMANDA} servicios por comanda`);
  if (!comanda.length) return [];
  const servicios = await tx.servicio.findMany({
    where: { organizacionId, id: { in: [...new Set(comanda.map(c => c.servicioId))] } },
    select: { id: true, nombre: true, activo: true, sedes: { where: { sedeId }, select: { habilitado: true, precio: true } } },
  });
  const profesionales = await tx.profesional.findMany({
    where: { organizacionId, id: { in: [...new Set(comanda.map(c => c.profesionalId))] } },
    select: { id: true, nombre: true, apellido: true, sedes: { where: { sedeId, activo: true }, select: { sedeId: true } } },
  });
  const servicio = new Map(servicios.map(s => [s.id, s]));
  const profesional = new Map(profesionales.map(p => [p.id, p]));
  // La profesional del trabajo original de un bonificado puede ser de cualquier sede (o ya no estar).
  const originales = new Set((await tx.profesional.findMany({
    where: { organizacionId, id: { in: [...new Set(comanda.flatMap(c => c.bonificado && c.bonificaProfesionalId ? [c.bonificaProfesionalId] : []))] } }, select: { id: true },
  })).map(p => p.id));
  const delTurno = new Map(itemsTurno.map(i => [i.id, i]));
  const usados = new Set<string>();
  // Canjes con gift card (doc 35): vigente, de esta sede, sin canjear y del mismo servicio. El canje se
  // confirma después con una escritura condicional: dos cobros simultáneos no usan el mismo servicio.
  const idsCanje = comanda.flatMap(c => (c.giftCardItemId ? [c.giftCardItemId] : []));
  if (new Set(idsCanje).size !== idsCanje.length) throw new DatosInvalidos("Un servicio de la gift card aparece dos veces en la comanda");
  const canjes = new Map((await tx.giftCardItem.findMany({
    where: { organizacionId, id: { in: idsCanje } },
    select: { id: true, servicioId: true, servicioNombre: true, canjeadoEn: true, giftCard: { select: { sedeId: true, codigo: true, anuladaEn: true, venceEn: true, venta: { select: { estado: true } } } } },
  })).map(i => [i.id, i]));
  const ahora = new Date();
  return comanda.map(c => {
    const s = servicio.get(c.servicioId), p = profesional.get(c.profesionalId);
    // Un ID de otra organización es, para esta venta, inexistente.
    if (!s || !p) throw new AccesoDenegado();
    const enSede = s.sedes[0];
    if (!p.sedes.length) throw new DatosInvalidos(`${nombreCompleto(p)} no trabaja en esta sede`);
    // El ítem del turno se usa una vez y solo si el servicio coincide; si se cambió el servicio, es uno agregado.
    let item = c.reservaItemId ? delTurno.get(c.reservaItemId) : undefined;
    if (c.reservaItemId && !item) throw new AccesoDenegado();
    // Doc 57: la comisión va a quien figura acá. Si no es quien dice el turno, se pide el motivo (también si
    // además se cambió el servicio) y queda en la auditoría.
    let cambioProfesional: Linea["cambioProfesional"] = null;
    if (item && item.profesionalId !== p.id) {
      const motivo = validarMotivoCambioProfesional(c.motivoCambioProfesional);
      if ("error" in motivo) throw new DatosInvalidos(`«${s.nombre}» estaba a nombre de ${nombreCompleto(item.profesional)}. ${motivo.error}`);
      cambioProfesional = { servicio: s.nombre, deProfesionalId: item.profesionalId, de: nombreCompleto(item.profesional), aProfesionalId: p.id, a: nombreCompleto(p), motivo: motivo.motivo };
    }
    if (item && (item.servicioId !== c.servicioId || usados.has(item.id))) item = undefined;
    if (item) usados.add(item.id);
    else if (!s.activo || !enSede?.habilitado) throw new DatosInvalidos(`«${s.nombre}» no está habilitado en la sede`);
    const lista = item ? centavos(item.precio) : enSede?.precio ? centavos(enSede.precio) : null;
    let bonificacion: Linea["bonificacion"] = null;
    if (c.bonificado) {
      const motivo = validarMotivoBonificacion(c.motivoBonificacion);
      if ("error" in motivo) throw new DatosInvalidos(`«${s.nombre}»: ${motivo.error}`);
      if (c.bonificaProfesionalId && !originales.has(c.bonificaProfesionalId)) throw new AccesoDenegado();
      bonificacion = { motivo: motivo.motivo, profesionalId: c.bonificaProfesionalId || null };
    }
    let canje: string | null = null;
    if (c.giftCardItemId) {
      const g = canjes.get(c.giftCardItemId);
      // Un servicio de una tarjeta de otra organización es, para esta venta, inexistente.
      if (!g) throw new AccesoDenegado();
      if (bonificacion) throw new DatosInvalidos(`«${s.nombre}»: un servicio bonificado no se canjea con gift card`);
      if (g.giftCard.sedeId !== sedeId) throw new DatosInvalidos(`La gift card ${g.giftCard.codigo} es de otra sede: solo se canjea donde se compró`);
      if (g.giftCard.anuladaEn) throw new DatosInvalidos(`La gift card ${g.giftCard.codigo} está anulada`);
      if (g.giftCard.venceEn <= ahora) throw new DatosInvalidos(`La gift card ${g.giftCard.codigo} está vencida`);
      if (g.giftCard.venta.estado !== "COMPLETADA") throw new DatosInvalidos(`La gift card ${g.giftCard.codigo} todavía no está cobrada por completo`);
      if (g.canjeadoEn) throw new DatosInvalidos(`«${g.servicioNombre}» de la gift card ${g.giftCard.codigo} ya se canjeó`);
      if (g.servicioId !== s.id) throw new DatosInvalidos(`La gift card ${g.giftCard.codigo} no incluye «${s.nombre}»`);
      canje = g.id;
    }
    const sesionPack = c.sesionPack || null;
    if (sesionPack && (bonificacion || canje)) throw new DatosInvalidos(`«${s.nombre}»: una sesión de pack no se bonifica ni se canjea con gift card`);
    // D22: el precio del medio (fijo del servicio o lista con ajuste); un precio editado es la excepción y
    // no se ajusta. Un bonificado, un canje con gift card o una sesión de pack se cobran 0 pero guardan igual el precio del medio.
    const medio = conMedio(lista, s.id);
    const precio = bonificacion || canje || sesionPack ? { precio: 0n } : precioCobrado(c.precio, medio);
    if ("error" in precio) throw new DatosInvalidos(`«${s.nombre}»: ${precio.error}`);
    // Doc 49: un servicio con precio que se cobra $0 a mano no deja rastro de por qué. Si no se le cobra,
    // es una bonificación (doc 33), con su motivo. Un servicio sin precio (lista 0) sigue pudiendo ir en 0.
    if (precio.precio === 0n && !bonificacion && !canje && !sesionPack && (medio ?? 0n) > 0n) throw new DatosInvalidos(`«${s.nombre}» quedó en $0: si no se le cobra, usá «Bonificar» y poné el motivo`);
    return { tipo: "SERVICIO" as const, reservaItemId: item?.id ?? null, servicioId: s.id, profesionalId: p.id, cantidad: 1000n, precioLista: lista, precioMedio: medio, precioUnitario: precio.precio, descripcion: `${s.nombre} · ${nombreCompleto(p)}${canje ? " · gift card" : sesionPack ? " · pack" : ""}`, bonificacion, giftCardItemId: canje, sesionPack, cambioProfesional };
  });
}

function comisionCongelada(c: { precioEfectivo: bigint | null; comisionPct: bigint | null } | undefined) {
  return { precioEfectivo: c?.precioEfectivo == null ? null : importe(c.precioEfectivo), comisionPct: c?.comisionPct == null ? null : porcentajeDecimal(c.comisionPct) };
}

async function ventaPorClave(db: Database | Tx, actorId: string, organizacionId: string, clave: string): Promise<VentaRegistrada | null> {
  const v = await db.venta.findFirst({ where: { organizacionId, claveIdempotencia: clave }, select: { id: true, sedeId: true, estado: true, total: true, anticipo: true, saldoAFavor: true, cobros: { select: { monto: true } } } });
  if (!v) return null;
  await exigirSedeVenta(db, actorId, organizacionId, v.sedeId, "venta:leer");
  const cobrado = v.cobros.reduce((s, c) => s + centavos(c.monto), 0n);
  return { id: v.id, estado: v.estado, saldo: importe(v.estado === "ANULADA" ? 0n : saldoVenta(centavos(v.total), cubiertoDe(v), cobrado)), repetida: true };
}

/**
 * Registra una venta de la sede con sus ítems y, opcionalmente, sus primeros cobros, todo en una
 * transacción: ítems inmutables, egreso de stock de los productos (egresarPorVenta, todo o nada),
 * cobros con su ingreso de caja si son en efectivo, y la seña de la reserva aplicada como anticipo
 * (nunca como un cobro ni como ingreso de caja). Ejemplo M03: servicio de $30.000 con seña de $9.000
 * → venta de $30.000, anticipo $9.000, se cobran $21.000.
 */
export async function registrarVenta(db: Database, actorId: string, organizacionId: string, datos: DatosVenta): Promise<VentaRegistrada> {
  validarDatosVenta(datos);
  const repetida = await ventaPorClave(db, actorId, organizacionId, datos.claveIdempotencia);
  if (repetida) return repetida;
  try {
    return await conReintento(() => db.$transaction(tx => registrarVentaEn(tx, actorId, organizacionId, datos), { maxWait: 10_000, timeout: 20_000 }));
  } catch (e) {
    if (!esUnico(e)) throw e;
    // Doble envío simultáneo: la otra transacción ya creó la venta con esta clave.
    const ganadora = await ventaPorClave(db, actorId, organizacionId, datos.claveIdempotencia);
    if (ganadora) return ganadora;
    throw new DatosInvalidos("El turno ya tiene una venta registrada");
  }
}

/** Validaciones que no necesitan la base: IDs, clave, descuento y cantidades. */
function validarDatosVenta(datos: DatosVenta) {
  exigirIds(datos.sedeId, datos.reservaId, datos.medioPrecio, ...datos.productos.map(p => p.productoId), ...(datos.servicios ?? []).flatMap(s => [s.servicioId, s.profesionalId, s.reservaItemId, s.bonificado ? s.bonificaProfesionalId : null, s.giftCardItemId, s.sesionPack === PACK_NUEVO ? null : s.sesionPack]), ...(datos.giftCard?.servicioIds ?? []), datos.pack?.packId, datos.pack?.packClienteId, datos.pack?.clienteId);
  if (!claveValida(datos.claveIdempotencia)) throw new DatosInvalidos("El formulario venció: recargá la página e intentá de nuevo");
  const descuento = descuentoDe(datos.descuento);
  if (descuento === null) throw new DatosInvalidos("Descuento inválido: pesos con hasta 2 decimales");
  const productos = datos.productos.map(p => {
    const cantidad = aMilesimas(p.cantidad);
    const error = validarCantidad(cantidad);
    if (error) throw new DatosInvalidos(error);
    return { productoId: p.productoId, cantidad: cantidad! };
  });
  if (new Set(productos.map(p => p.productoId)).size !== productos.length) throw new DatosInvalidos("Un producto aparece dos veces: sumá las cantidades en una sola fila");
  return { descuento, productos };
}

/** Alta de la venta dentro de una transacción de quien llama (la usan registrarVenta y cambiarPrecioVenta). */
async function registrarVentaEn(tx: Tx, actorId: string, organizacionId: string, datos: DatosVenta): Promise<VentaRegistrada> {
  const { descuento, productos } = validarDatosVenta(datos);
  await exigirSedeVenta(tx, actorId, organizacionId, datos.sedeId, "venta:registrar");
  // D22: el precio del medio elegido (o la lista). Primero el ajuste por ítem, después el descuento y la seña.
  const medios = await mediosHabilitados(tx, organizacionId, datos.sedeId);
  let precioMedio: { medio: (typeof medios)[number]; redondeo: Redondeo } | null = null;
  if (datos.medioPrecio) {
    const medio = medios.find(m => m.id === datos.medioPrecio);
    if (!medio) throw new DatosInvalidos("El medio de pago elegido no está habilitado en la sede: recargá la página");
    precioMedio = { medio, redondeo: await redondeoSede(tx, organizacionId, datos.sedeId) };
  }
  // Precios fijos de los servicios para ese medio en la sede (doc 32, «Precio fijo por servicio»).
  const fijos = new Map(precioMedio && (datos.reservaId || datos.giftCard) ? (await tx.servicioSedePrecioMedio.findMany({
    where: { organizacionId, sedeId: datos.sedeId, medioPagoId: precioMedio.medio.id }, select: { servicioId: true, precio: true },
  })).map(f => [f.servicioId, centavos(f.precio)]) : []);
  const conMedio = (lista: bigint | null, servicioId?: string): bigint | null => {
    if (!precioMedio) return lista;
    const fijo = servicioId ? fijos.get(servicioId) ?? null : null;
    return lista === null && fijo === null ? null : precioDelMedio(lista ?? 0n, precioMedio.medio.ajuste, precioMedio.redondeo, fijo);
  };
  const sede = await tx.sede.findFirst({ where: { id: datos.sedeId, organizacionId, activo: true }, select: { timezone: true } });
  if (!sede) throw new AccesoDenegado();

  const lineas: Linea[] = [];
  let anticipo: Awaited<ReturnType<typeof anticipoDe>> = null;
  let clienteId: string | null = null;
  let inicioTurno: Date | null = null;
  const inicioDe = new Map<string, Date>();
  // Doc 57: en qué difiere la comanda del turno. Sin esto, quitar una línea y agregarla a otro nombre no dejaría rastro.
  let diferencias: Prisma.InputJsonObject = {};
  if (datos.reservaId) {
    const reserva = await tx.reserva.findFirst({
      where: { id: datos.reservaId, organizacionId },
      select: { sedeId: true, estado: true, clienteId: true, items: { orderBy: { posicion: "asc" }, select: { id: true, inicio: true, servicioId: true, profesionalId: true, precio: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } } } } },
    });
    // Una reserva de otra sede es, para esta venta, inexistente.
    if (!reserva || reserva.sedeId !== datos.sedeId) throw new AccesoDenegado();
    if (reserva.estado !== "ATENDIDA") throw new DatosInvalidos("Solo se cobra un turno atendido: marcalo como atendido en la agenda");
    if (await tx.venta.count({ where: { organizacionId, reservaId: datos.reservaId, estado: { not: "ANULADA" } } })) throw new DatosInvalidos("El turno ya tiene una venta registrada");
    // Doc 69: sin comanda, lo que ya tenía una sesión de un pack pago se cobra con ella.
    const conSesion = datos.servicios ? new Map<string, string>() : new Map((await tx.sesionPack.findMany({ where: { organizacionId, reservaId: datos.reservaId, estado: "USADA", ventaItemId: null, packCliente: { ventaId: { not: null } } }, select: { reservaItemId: true, packClienteId: true } })).flatMap(s => s.reservaItemId ? [[s.reservaItemId, s.packClienteId] as const] : []));
    const comanda: ServicioComanda[] = datos.servicios ?? reserva.items.map(i => ({ servicioId: i.servicioId, profesionalId: i.profesionalId, reservaItemId: i.id, precio: null, sesionPack: conSesion.get(i.id) ?? null }));
    const hechos = await lineasDeComanda(tx, organizacionId, datos.sedeId, reserva.items, comanda, conMedio);
    lineas.push(...hechos);
    const cambios = hechos.flatMap(l => l.cambioProfesional ? [l.cambioProfesional] : []);
    const agregados = hechos.filter(l => !l.reservaItemId).map(l => ({ servicioId: l.servicioId!, profesionalId: l.profesionalId!, descripcion: l.descripcion }));
    const cobrados = new Set(hechos.map(l => l.reservaItemId));
    const quitados = reserva.items.filter(i => !cobrados.has(i.id)).map(i => ({ servicioId: i.servicioId, profesionalId: i.profesionalId, descripcion: `${i.servicio.nombre} · ${nombreCompleto(i.profesional)}` }));
    diferencias = { ...cambios.length ? { cambiosProfesional: cambios } : {}, ...agregados.length ? { serviciosAgregados: agregados } : {}, ...quitados.length ? { serviciosQuitados: quitados } : {} };
    anticipo = await anticipoDe(tx, organizacionId, datos.sedeId, datos.reservaId);
    clienteId = reserva.clienteId;
    inicioTurno = reserva.items[0]?.inicio ?? new Date();
    for (const i of reserva.items) inicioDe.set(i.id, i.inicio);
  } else if (datos.servicios?.length) throw new DatosInvalidos("Los servicios se cobran desde un turno: usá «Atender ahora» para un cliente sin turno");
  // Gift card (doc 35): una venta propia, sin turno ni productos, que cuesta lo que sus servicios en la sede.
  let giftCard: GiftCardAEmitir | null = null;
  if (datos.giftCard) {
    if (datos.reservaId || productos.length) throw new DatosInvalidos("La gift card se vende sola, sin turno ni productos");
    const g = validarGiftCard(datos.giftCard);
    if ("error" in g) throw new DatosInvalidos(g.error);
    const encontrados = await tx.servicio.findMany({
      where: { organizacionId, id: { in: [...new Set(g.datos.servicioIds)] } },
      select: { id: true, nombre: true, activo: true, sedes: { where: { sedeId: datos.sedeId }, select: { habilitado: true, precio: true } } },
    });
    const porId = new Map(encontrados.map(s => [s.id, s]));
    const items = g.datos.servicioIds.map(id => {
      const s = porId.get(id);
      if (!s) throw new AccesoDenegado();
      const enSede = s.sedes[0];
      if (!s.activo || !enSede?.habilitado) throw new DatosInvalidos(`«${s.nombre}» no está habilitado en la sede`);
      if (!enSede.precio) throw new DatosInvalidos(`«${s.nombre}» no tiene precio en la sede: no se puede regalar`);
      return { servicioId: s.id, nombre: s.nombre, lista: centavos(enSede.precio), precio: conMedio(centavos(enSede.precio), s.id)! };
    });
    giftCard = { ...g.datos, items: items.map(i => ({ servicioId: i.servicioId, nombre: i.nombre, precio: i.precio })) };
    const lista = items.reduce((t, i) => t + i.lista, 0n), conAjuste = items.reduce((t, i) => t + i.precio, 0n);
    lineas.push({ tipo: "GIFT_CARD", cantidad: 1000n, precioLista: lista, precioMedio: conAjuste, precioUnitario: conAjuste, descripcion: `Gift card · ${items.map(i => i.nombre).join(" + ")}` });
  }
  // Pack (doc 69): un ítem de la venta. Con turno, una línea puede ser su primera sesión; sin turno, se vende solo.
  const packVendido = datos.pack ? await packAVender(tx, organizacionId, datos, clienteId, lineas, !!giftCard || productos.length > 0) : null;
  if (lineas.some(l => l.sesionPack === PACK_NUEVO) && !packVendido) throw new DatosInvalidos("Elegí qué pack compra");
  if (packVendido) {
    const conAjuste = conMedio(packVendido.lista)!;
    lineas.push({ tipo: "PACK", profesionalId: packVendido.profesionalId ?? undefined, cantidad: 1000n, precioLista: packVendido.lista, precioMedio: conAjuste, precioUnitario: conAjuste, descripcion: `Pack · ${packVendido.nombre} (${packVendido.sesiones})` });
  }
  if (productos.length) {
    const encontrados = await tx.producto.findMany({
      // Globales y propios de esta sede (doc 39): uno propio de otra sede es acceso denegado.
      where: { organizacionId, id: { in: productos.map(p => p.productoId) }, OR: [{ sedeId: null }, { sedeId: datos.sedeId }] },
      select: { id: true, nombre: true, activo: true, vendible: true, sedes: { where: { sedeId: datos.sedeId }, select: { precio: true } } },
    });
    if (encontrados.length !== productos.length) throw new AccesoDenegado();
    const porId = new Map(encontrados.map(p => [p.id, p]));
    for (const p of productos) {
      const prod = porId.get(p.productoId)!;
      if (!prod.vendible) throw new DatosInvalidos(`«${prod.nombre}» es de consumo interno: no se vende`);
      if (!prod.activo) throw new DatosInvalidos(`«${prod.nombre}» está inactivo`);
      const precio = prod.sedes[0]?.precio;
      if (!precio) throw new DatosInvalidos(`«${prod.nombre}» no tiene precio de venta en la sede`);
      const conAjuste = conMedio(centavos(precio))!;
      lineas.push({ tipo: "PRODUCTO", productoId: prod.id, cantidad: p.cantidad, precioLista: centavos(precio), precioMedio: conAjuste, precioUnitario: conAjuste, descripcion: prod.nombre });
    }
  }
  if (!lineas.length) throw new DatosInvalidos("Agregá al menos un producto o cobrá un turno atendido");
  const aFavor = datos.saldoAFavor ? aCentavos(datos.saldoAFavor) : 0n;
  if (aFavor === null) throw new DatosInvalidos("Saldo a favor inválido");
  if (aFavor > 0n && !clienteId) throw new DatosInvalidos("El saldo a favor se usa al cobrar un turno de la clienta");
  const totales = calcularVenta(lineas, descuento, anticipo?.monto ?? 0n, aFavor);
  if ("error" in totales) throw new DatosInvalidos(totales.error);
  const entrada = datos.cobroTotal ? (totales.aCobrar > 0n ? [{ medio: datos.cobroTotal.medio, monto: importe(totales.aCobrar), referencia: datos.cobroTotal.referencia ?? null }] : []) : datos.cobros;
  const cobros = validarCobros(entrada, totales.aCobrar, await mediosHabilitados(tx, organizacionId, datos.sedeId));
  if ("error" in cobros) throw new DatosInvalidos(cobros.error);

  const creada = await tx.venta.create({
    data: {
      organizacionId, sedeId: datos.sedeId, reservaId: datos.reservaId ?? null, fecha: fechaDb(aLocal(new Date(), sede.timezone).fecha),
      subtotal: importe(totales.subtotal), descuento: importe(totales.descuento), total: importe(totales.total),
      anticipo: importe(totales.anticipo), pagoAnticipoId: anticipo?.pagoId ?? null, saldoAFavor: importe(totales.saldoAFavor), estado: "PENDIENTE",
      claveIdempotencia: datos.claveIdempotencia, registradoPorId: actorId,
      ...(precioMedio ? { medioPrecioId: precioMedio.medio.id, ajustePct: ajusteDecimal(precioMedio.medio.ajuste), redondeoPaso: precioMedio.redondeo.paso, redondeoSentido: precioMedio.redondeo.sentido } : {}),
    },
    select: { id: true },
  });
  // L01 (doc 33): base (precio en efectivo) y porcentaje de comisión, congelados en cada servicio.
  const deServicio = lineas.flatMap((l, i) => l.tipo === "SERVICIO" ? [i] : []);
  const congelados = new Map((await congelarComisiones(tx, organizacionId, datos.sedeId, deServicio.map(i => ({ servicioId: lineas[i]!.servicioId!, profesionalId: lineas[i]!.profesionalId!, precioLista: lineas[i]!.precioLista })))).map((c, n) => [deServicio[n]!, c]));
  // Doc 69: la sesión paga lo que dice su pack, y la venta del pack, su porcentaje sobre el precio en efectivo del pack.
  const packsDeLineas = new Map((await tx.packCliente.findMany({ where: { organizacionId, id: { in: lineas.flatMap(l => l.sesionPack && l.sesionPack !== PACK_NUEVO ? [l.sesionPack] : []) } }, select: { id: true, comisionSesionPct: true } })).map(p => [p.id, p.comisionSesionPct ? desdePorcentajeDecimal(p.comisionSesionPct.toFixed(2)) : null]));
  for (const [i, l] of lineas.entries()) {
    if (l.sesionPack) congelados.set(i, { ...congelados.get(i)!, comisionPct: l.sesionPack === PACK_NUEVO ? packVendido!.comisionSesion : packsDeLineas.get(l.sesionPack) ?? null });
    else if (l.tipo === "PACK") congelados.set(i, { precioEfectivo: await efectivoDelPack(tx, organizacionId, datos.sedeId, l.precioLista!), comisionPct: packVendido!.comisionVenta });
  }
  await tx.ventaItem.createMany({ data: lineas.map((l, posicion) => ({
    organizacionId, ventaId: creada.id, posicion, tipo: l.tipo, reservaItemId: l.reservaItemId ?? null, servicioId: l.servicioId ?? null, profesionalId: l.profesionalId ?? null,
    productoId: l.productoId ?? null, descripcion: l.descripcion.slice(0, 300), cantidad: decimal(l.cantidad),
    precioLista: l.precioLista === null ? null : importe(l.precioLista), precioMedio: l.precioMedio === null ? null : importe(l.precioMedio), precioUnitario: importe(l.precioUnitario), subtotal: importe(subtotalCentavos(l.cantidad, l.precioUnitario)),
    ...comisionCongelada(congelados.get(posicion)),
    bonificado: !!l.bonificacion, motivoBonificacion: l.bonificacion?.motivo ?? null, bonificaProfesionalId: l.bonificacion?.profesionalId ?? null,
  })) });
  // Gift cards (doc 35): canjes confirmados con escritura condicional y emisión de la tarjeta vendida.
  if (lineas.some(l => l.giftCardItemId) || giftCard) {
    const items = new Map((await tx.ventaItem.findMany({ where: { ventaId: creada.id }, select: { id: true, posicion: true } })).map(i => [i.posicion, i.id]));
    for (const [posicion, l] of lineas.entries()) {
      if (!l.giftCardItemId) continue;
      const usado = await tx.giftCardItem.updateMany({ where: { id: l.giftCardItemId, organizacionId, canjeadoEn: null }, data: { canjeadoEn: new Date(), ventaItemId: items.get(posicion)! } });
      if (usado.count !== 1) throw new DatosInvalidos("Ese servicio de la gift card se acaba de canjear en otro cobro");
    }
    if (giftCard) await emitirGiftCard(tx, organizacionId, datos.sedeId, creada.id, giftCard);
  }
  const packClienteId = await aplicarPacks(tx, organizacionId, actorId, datos, { ventaId: creada.id, clienteId, inicioTurno, inicioDe, lineas, packVendido });
  if (clienteId) await usarSaldo(tx, actorId, organizacionId, { id: creada.id, sedeId: datos.sedeId, clienteId }, totales.saldoAFavor);
  // Orden de locks: venta → saldo a favor → saldos de stock → caja.
  if (productos.length) await egresarPorVenta(tx, actorId, organizacionId, { sedeId: datos.sedeId, ventaId: creada.id, items: productos.map(p => ({ productoId: p.productoId, cantidad: cantidadTexto(p.cantidad) })) });
  const venta: VentaBloqueada = { id: creada.id, sedeId: datos.sedeId, estado: "PENDIENTE", total: totales.total, cubierto: totales.anticipo + totales.saldoAFavor, cobrado: 0n };
  await asentarCobros(tx, organizacionId, actorId, venta, cobros.cobros);
  const estado = await completarSiCorresponde(tx, venta);
  await auditar(tx, organizacionId, actorId, "venta.registrar", "Venta", creada.id, {
    sedeId: datos.sedeId, reservaId: datos.reservaId ?? null, total: importe(totales.total), anticipo: importe(totales.anticipo), ...(totales.saldoAFavor ? { saldoAFavor: importe(totales.saldoAFavor) } : {}),
    cobros: cobros.cobros.map(c => ({ medio: c.medio, medioPagoId: c.medioPagoId, monto: importe(c.monto) })), estado, ...diferencias,
    ...(packVendido ? { pack: { packClienteId, nombre: packVendido.nombre, comisionVentaProfesionalId: packVendido.profesionalId } } : {}),
  });
  return { id: creada.id, estado, saldo: importe(saldoVenta(venta.total, venta.cubierto, venta.cobrado)), repetida: false };
}

/** El pack que se vende: sus condiciones y a quién le corresponde la comisión de la venta. */
async function packAVender(tx: Tx, organizacionId: string, datos: DatosVenta, clienteTurno: string | null, lineas: Linea[], conOtraCosa: boolean) {
  const { packId, packClienteId } = datos.pack!;
  if (!packId === !packClienteId) throw new DatosInvalidos("Elegí qué pack compra");
  if (!datos.reservaId && conOtraCosa) throw new DatosInvalidos("El pack se vende solo o al cobrar un turno");
  const clienteId = datos.reservaId ? clienteTurno : datos.pack!.clienteId ?? null;
  if (!clienteId) throw new DatosInvalidos("El pack es personal: elegí o creá la ficha de la clienta");
  if (!await tx.cliente.count({ where: { id: clienteId, organizacionId } })) throw new AccesoDenegado();
  let p: { nombre: string; servicioId: string; sesionesPagas: number; sesionesBonificadas: number; precio: Prisma.Decimal; comisionSesionPct: Prisma.Decimal | null; comisionVentaPct: Prisma.Decimal | null; createdAt: Date };
  if (packClienteId) {
    const propio = await tx.packCliente.findFirst({ where: { id: packClienteId, organizacionId, sedeId: datos.sedeId, clienteId, anuladoEn: null } });
    if (!propio) throw new AccesoDenegado();
    if (propio.ventaId) throw new DatosInvalidos("Ese pack ya está cobrado");
    if (!lineas.some(l => l.sesionPack === PACK_NUEVO)) throw new DatosInvalidos("El pack reservado en el portal se paga al cobrar su primer turno");
    p = propio;
  } else {
    const delCatalogo = await tx.pack.findFirst({ where: { id: packId!, organizacionId, sedeId: datos.sedeId } });
    if (!delCatalogo) throw new AccesoDenegado();
    if (!delCatalogo.activo) throw new DatosInvalidos(`El pack «${delCatalogo.nombre}» ya no está a la venta`);
    p = delCatalogo;
  }
  // Comisión de la venta: la última que la atendió antes de comprar. Si lo reservó en el portal, la compra fue ese día;
  // si lo compra en el local, cuenta también la visita que se está cobrando.
  const { categoriaId } = await tx.servicio.findUniqueOrThrow({ where: { id: p.servicioId }, select: { categoriaId: true } });
  const deHoy = packClienteId ? [] : lineas.filter(l => l.tipo === "SERVICIO");
  const deCategoria = new Set((await tx.servicio.findMany({ where: { id: { in: deHoy.map(l => l.servicioId!) }, categoriaId }, select: { id: true } })).map(s => s.id));
  const profesionalId = deHoy.filter(l => deCategoria.has(l.servicioId!)).at(-1)?.profesionalId
    ?? await ultimaQueAtendio(tx, organizacionId, { clienteId, sedeId: datos.sedeId, servicioId: p.servicioId, antes: packClienteId ? p.createdAt : null, exceptoReservaId: datos.reservaId });
  const pct = (d: Prisma.Decimal | null) => d === null ? null : desdePorcentajeDecimal(d.toFixed(2));
  return { nombre: p.nombre, sesiones: textoSesiones(p), lista: centavos(p.precio), clienteId, profesionalId, comisionSesion: pct(p.comisionSesionPct), comisionVenta: pct(p.comisionVentaPct) };
}

/** Deja el pack vendido a nombre de la clienta y usa las sesiones de la comanda; las que el turno tenía y no se usaron, vuelven. */
async function aplicarPacks(tx: Tx, organizacionId: string, actorId: string, datos: DatosVenta, d: { ventaId: string; clienteId: string | null; inicioTurno: Date | null; inicioDe: Map<string, Date>; lineas: Linea[]; packVendido: Awaited<ReturnType<typeof packAVender>> | null }) {
  const pendientes = datos.reservaId ? await sesionesPorCobrar(tx, organizacionId, datos.reservaId) : [];
  let vendidoId: string | null = null;
  if (d.packVendido) {
    if (datos.pack!.packClienteId) {
      vendidoId = datos.pack!.packClienteId;
      const { count } = await tx.packCliente.updateMany({ where: { id: vendidoId, ventaId: null, anuladoEn: null }, data: { ventaId: d.ventaId } });
      if (count !== 1) throw new DatosInvalidos("Ese pack se acaba de cobrar en otra venta");
    } else vendidoId = (await crearPackCliente(tx, organizacionId, { packId: datos.pack!.packId!, sedeId: datos.sedeId, clienteId: d.packVendido.clienteId, ventaId: d.ventaId, actorId })).id;
  }
  if (d.lineas.some(l => l.sesionPack)) {
    const items = new Map((await tx.ventaItem.findMany({ where: { ventaId: d.ventaId }, select: { id: true, posicion: true } })).map(i => [i.posicion, i.id]));
    for (const [posicion, l] of d.lineas.entries()) {
      if (!l.sesionPack) continue;
      const packClienteId = l.sesionPack === PACK_NUEVO ? vendidoId! : l.sesionPack;
      const reservaItemId = l.reservaItemId ?? null;
      // La que ya tenía puesta ese servicio, o una suelta del mismo pack en el turno (de un cobro que se anuló).
      const n = pendientes.findIndex(s => s.packClienteId === packClienteId && s.reservaItemId === reservaItemId);
      const puesta = n >= 0 ? pendientes.splice(n, 1)[0]! : null;
      const { id } = puesta ?? await asignarSesion(tx, organizacionId, { packClienteId, clienteId: d.clienteId, sedeId: datos.sedeId, servicioId: l.servicioId!, reservaId: datos.reservaId!, reservaItemId, inicio: (reservaItemId ? d.inicioDe.get(reservaItemId) : null) ?? d.inicioTurno!, estado: "USADA", porCobrar: packClienteId === vendidoId });
      if (puesta && packClienteId !== vendidoId && !await tx.packCliente.count({ where: { id: packClienteId, venta: { estado: "COMPLETADA" } } })) throw new DatosInvalidos("El pack todavía no está pagado por completo");
      await tx.sesionPack.update({ where: { id }, data: { estado: "USADA", ventaItemId: items.get(posicion)! } });
    }
  }
  for (const s of pendientes) await liberarSinUsar(tx, s);
  return vendidoId;
}

// ─── Venta de sistema: gift card comprada online (doc 35, etapa 2) ─────────────

/** Quien «registra» lo que entra solo por el portal (sin usuario). No es un usuario: no hay FK. */
export const ACTOR_SISTEMA = "00000000-0000-4000-8000-000000000000";

/**
 * Registra la venta de una gift card comprada online, en la transacción que aplica el pago aprobado de Mercado
 * Pago (no hay usuario: la autoriza el pago). Venta sin turno con el ítem GIFT_CARD al precio que se cobró, un
 * cobro por Mercado Pago (sin caja) y la tarjeta emitida. Nace pendiente y se completa con el cobro, como toda
 * venta. Idempotente por compra: la clave de la venta es la de la compra.
 */
export async function registrarVentaGiftCardSistema(tx: Tx, organizacionId: string, sedeId: string, compra: {
  id: string; items: { servicioId: string; nombre: string; precio: bigint }[]; comprador: string; destinatario: string | null; email: string | null; mensaje: string | null; pagoExternoId: string;
}) {
  const sede = await tx.sede.findFirstOrThrow({ where: { id: sedeId, organizacionId }, select: { timezone: true } });
  const total = compra.items.reduce((t, i) => t + i.precio, 0n);
  const medio = await tx.medioPagoSede.findFirst({ where: { organizacionId, sedeId, tipo: "MERCADO_PAGO" }, orderBy: [{ habilitado: "desc" }, { orden: "asc" }], select: { id: true, nombre: true } });
  const creada = await tx.venta.create({
    data: {
      organizacionId, sedeId, reservaId: null, fecha: fechaDb(aLocal(new Date(), sede.timezone).fecha),
      subtotal: importe(total), descuento: importe(0n), total: importe(total), estado: "PENDIENTE",
      claveIdempotencia: `gift-online-${compra.id}`, registradoPorId: ACTOR_SISTEMA,
    },
    select: { id: true },
  });
  await tx.ventaItem.create({ data: {
    organizacionId, ventaId: creada.id, posicion: 0, tipo: "GIFT_CARD", descripcion: `Gift card online · ${compra.items.map(i => i.nombre).join(" + ")}`.slice(0, 300),
    cantidad: decimal(1000n), precioLista: importe(total), precioMedio: importe(total), precioUnitario: importe(total), subtotal: importe(total),
  } });
  const tarjeta = await emitirGiftCard(tx, organizacionId, sedeId, creada.id, {
    servicioIds: compra.items.map(i => i.servicioId), comprador: compra.comprador, destinatario: compra.destinatario, email: compra.email, mensaje: compra.mensaje, items: compra.items,
  });
  const venta: VentaBloqueada = { id: creada.id, sedeId, estado: "PENDIENTE", total, cubierto: 0n, cobrado: 0n };
  await asentarCobros(tx, organizacionId, ACTOR_SISTEMA, venta, [{ medio: "MERCADO_PAGO", medioPagoId: medio?.id ?? null, medioNombre: medio?.nombre ?? null, monto: total, referencia: `Mercado Pago ${compra.pagoExternoId}`.slice(0, 120) }]);
  await completarSiCorresponde(tx, venta);
  return { ventaId: creada.id, giftCard: tarjeta };
}

// ─── Cobros posteriores ───────────────────────────────────────────────────────

/**
 * Registra un cobro sobre una venta pendiente, dentro de una transacción de quien llama. Bloquea la
 * venta: dos cobros simultáneos se serializan y el segundo ve el saldo que dejó el primero, así que
 * nunca se cobra de más.
 */
export async function registrarCobroEn(tx: Tx, actorId: string, organizacionId: string, ventaId: string, cobro: CobroEntrada, clave?: string) {
  exigirIds(ventaId);
  const venta = await bloquearVenta(tx, organizacionId, ventaId);
  if (!venta) throw new AccesoDenegado();
  await exigirSedeVenta(tx, actorId, organizacionId, venta.sedeId, "venta:registrar");
  if (venta.estado === "ANULADA") throw new DatosInvalidos("La venta está anulada");
  if (venta.estado === "COMPLETADA") throw new DatosInvalidos("La venta ya está cobrada por completo");
  const v = validarCobros([cobro], saldoVenta(venta.total, venta.cubierto, venta.cobrado), await mediosHabilitados(tx, organizacionId, venta.sedeId));
  if ("error" in v) throw new DatosInvalidos(v.error);
  await asentarCobros(tx, organizacionId, actorId, venta, v.cobros, clave);
  const estado = await completarSiCorresponde(tx, venta);
  await auditar(tx, organizacionId, actorId, "venta.cobrar", "Venta", ventaId, { medio: v.cobros[0]!.medio, monto: importe(v.cobros[0]!.monto), estado });
  return { estado, saldo: importe(saldoVenta(venta.total, venta.cubierto, venta.cobrado)) };
}

export async function registrarCobro(db: Database, actorId: string, organizacionId: string, ventaId: string, cobro: CobroEntrada & { claveIdempotencia: string }) {
  exigirIds(ventaId);
  if (!claveValida(cobro.claveIdempotencia)) throw new DatosInvalidos("El formulario venció: recargá la página e intentá de nuevo");
  const repetido = async () => {
    const c = await db.cobroVenta.findFirst({ where: { organizacionId, claveIdempotencia: cobro.claveIdempotencia }, select: { ventaId: true, sedeId: true } });
    if (!c) return null;
    await exigirSedeVenta(db, actorId, organizacionId, c.sedeId, "venta:leer");
    const v = await db.venta.findUniqueOrThrow({ where: { id: c.ventaId }, select: { estado: true, total: true, anticipo: true, saldoAFavor: true, cobros: { select: { monto: true } } } });
    const cobrado = v.cobros.reduce((s, x) => s + centavos(x.monto), 0n);
    return { repetido: true, ventaId: c.ventaId, estado: v.estado as string, saldo: importe(v.estado === "ANULADA" ? 0n : saldoVenta(centavos(v.total), cubiertoDe(v), cobrado)) };
  };
  const previo = await repetido();
  if (previo) return previo;
  try {
    const r = await conReintento(() => db.$transaction(tx => registrarCobroEn(tx, actorId, organizacionId, ventaId, cobro, cobro.claveIdempotencia)));
    return { ...r, repetido: false, ventaId };
  } catch (e) {
    if (!esUnico(e)) throw e;
    const ganador = await repetido();
    if (ganador) return ganador;
    throw e;
  }
}

// ─── Anulación ────────────────────────────────────────────────────────────────

/**
 * Anula una venta por reverso, sin editar ni borrar nada: cada cobro recibe su REVERSO (el efectivo
 * sale de la caja abierta al momento de anular, nunca de una caja cerrada), el anticipo queda libre
 * para otra venta del mismo turno (la seña sigue cobrada en Mercado Pago; devolverla es M01/D7), el saldo a
 * favor usado vuelve a la clienta (doc 68) y, si
 * se indica, los productos vuelven al stock. Si se necesita devolver efectivo, la caja tiene que estar
 * abierta y con efectivo suficiente.
 */
export async function anularVenta(db: Database, actorId: string, organizacionId: string, ventaId: string, datos: { motivo: string; reponerStock: boolean }) {
  exigirIds(ventaId);
  const m = validarMotivo(datos.motivo);
  if ("error" in m) throw new DatosInvalidos(m.error);
  return conReintento(() => db.$transaction(tx => anularVentaEn(tx, actorId, organizacionId, ventaId, m.motivo, datos.reponerStock), { maxWait: 10_000, timeout: 20_000 }));
}

/** Anulación dentro de una transacción de quien llama (la usan anularVenta y cambiarPrecioVenta). */
async function anularVentaEn(tx: Tx, actorId: string, organizacionId: string, ventaId: string, motivo: string, reponerStock: boolean) {
  const m = { motivo };
  const datos = { reponerStock };
  const venta = await bloquearVenta(tx, organizacionId, ventaId);
  if (!venta) throw new AccesoDenegado();
  await exigirSedeVenta(tx, actorId, organizacionId, venta.sedeId, "venta:anular");
  if (venta.estado === "ANULADA") throw new DatosInvalidos("La venta ya fue anulada");
  // Gift cards (doc 35): la tarjeta vendida se anula con su venta, salvo que ya tenga servicios canjeados;
  // los servicios canjeados en esta venta vuelven a estar disponibles en su tarjeta.
  const vendida = await tx.giftCard.findFirst({ where: { organizacionId, ventaId }, select: { id: true, codigo: true, items: { where: { canjeadoEn: { not: null } }, select: { id: true } } } });
  if (vendida?.items.length) throw new DatosInvalidos(`La gift card ${vendida.codigo} ya tiene servicios canjeados: no se puede anular su venta`);
  if (vendida) await tx.giftCard.update({ where: { id: vendida.id }, data: { anuladaEn: new Date() } });
  await tx.giftCardItem.updateMany({ where: { organizacionId, ventaItem: { ventaId } }, data: { canjeadoEn: null, ventaItemId: null } });
  // Doc 69: el pack vendido se anula (o vuelve a quedar sin pagar) y las sesiones cobradas se pueden volver a cobrar.
  const pack = await anularPackDeVenta(tx, organizacionId, ventaId, m.motivo);
  const devuelto = await devolverUsos(tx, actorId, organizacionId, ventaId);
  // Orden de locks: venta → saldo a favor → saldos de stock → caja.
  const repuestos = datos.reponerStock ? await reponerPorAnulacionVenta(tx, actorId, organizacionId, { sedeId: venta.sedeId, ventaId, motivo: `Anulación de venta: ${m.motivo}`.slice(0, 300) }) : 0;
  const cobros = await tx.cobroVenta.findMany({ where: { organizacionId, ventaId, tipo: "COBRO", reverso: null }, orderBy: { createdAt: "asc" }, select: { id: true, medio: true, medioPagoId: true, medioNombre: true, monto: true, movimientoCaja: { select: { id: true } }, movimientoCuenta: { select: { id: true } } } });
  const caja = cobros.length ? await cajaAbiertaBloqueada(tx, organizacionId, venta.sedeId) : null;
  if (!caja && cobros.some(c => c.medio === "EFECTIVO")) throw new DatosInvalidos(`${SIN_CAJA}: la anulación devuelve el efectivo cobrado`);
  for (const c of cobros) {
    const reverso = await tx.cobroVenta.create({
      data: { organizacionId, sedeId: venta.sedeId, ventaId, tipo: "REVERSO", medio: c.medio, medioPagoId: c.medioPagoId, medioNombre: c.medioNombre, monto: c.monto.neg(), cajaId: caja?.id ?? null, revierteId: c.id, motivo: m.motivo, registradoPorId: actorId },
      select: { id: true },
    });
    if (c.medio === "EFECTIVO") await asentarMovimiento(tx, organizacionId, venta.sedeId, actorId, caja!, { tipo: "REVERSO", monto: -centavos(c.monto), motivo: m.motivo, cobroId: reverso.id, revierteId: c.movimientoCaja!.id });
    else if (c.movimientoCuenta) await revertirMovimientos(tx, { organizacionId, sedeId: venta.sedeId, actorId }, c.movimientoCuenta.id, m.motivo, { cobroId: reverso.id });
  }
  // Doc 36: cada factura emitida recibe su nota de crédito; las que no llegaron a emitirse se descartan.
  const facturas = await revertirFacturasDeVenta(tx, organizacionId, actorId, ventaId);
  await tx.venta.update({ where: { id: ventaId }, data: { estado: "ANULADA", anuladaEn: new Date(), anuladaPorId: actorId, motivoAnulacion: m.motivo } });
  await auditar(tx, organizacionId, actorId, "venta.anular", "Venta", ventaId, { motivo: m.motivo, cobrosRevertidos: cobros.length, productosRepuestos: repuestos, notasCredito: facturas.notas, ...(devuelto ? { saldoAFavorDevuelto: importe(devuelto) } : {}), ...(pack ? { pack } : {}) });
  return { cobrosRevertidos: cobros.length, productosRepuestos: repuestos, notasCredito: facturas.notas };
}

// ─── Cambio del precio aplicado (D22, doc 32) ─────────────────────────────────

/**
 * Cambia el precio aplicado de una venta pendiente sin cobros (confirmado por el usuario el
 * 2026-11-16 y 17: «anular y rehacer»). Como ventas e ítems son de solo inserción, en una sola
 * transacción se anula la venta (los productos vuelven al stock) y se registra otra igual con el precio
 * del medio nuevo: mismos servicios, profesionales, productos y descuento manual, y la seña del turno
 * se vuelve a aplicar. Un precio que se había editado a mano se conserva (es la excepción); el resto se
 * recalcula. Con algún cobro ya no se cambia: se ajusta con un cobro o anulando.
 */
export async function cambiarPrecioVenta(db: Database, actorId: string, organizacionId: string, ventaId: string, datos: { medioPrecio: string | null; claveIdempotencia: string }) {
  exigirIds(ventaId, datos.medioPrecio);
  if (!claveValida(datos.claveIdempotencia)) throw new DatosInvalidos("El formulario venció: recargá la página e intentá de nuevo");
  const repetida = await ventaPorClave(db, actorId, organizacionId, datos.claveIdempotencia);
  if (repetida) return repetida;
  return conReintento(() => db.$transaction(async tx => {
    const venta = await bloquearVenta(tx, organizacionId, ventaId);
    if (!venta) throw new AccesoDenegado();
    await exigirSedeVenta(tx, actorId, organizacionId, venta.sedeId, "venta:registrar");
    await exigirSedeVenta(tx, actorId, organizacionId, venta.sedeId, "venta:anular");
    if (venta.estado !== "PENDIENTE") throw new DatosInvalidos("Solo se cambia el precio de una venta pendiente");
    if (await tx.cobroVenta.count({ where: { organizacionId, ventaId } })) throw new DatosInvalidos("La venta ya tiene cobros: el precio ya no se cambia. Ajustá con el descuento al cobrar o anulala");
    const original = await tx.venta.findUniqueOrThrow({
      where: { id: ventaId },
      select: { reservaId: true, descuento: true, saldoAFavor: true, medioPrecioId: true, items: { orderBy: { posicion: "asc" }, select: { tipo: true, servicioId: true, profesionalId: true, comisionPct: true, correcciones: conCorrecciones, reservaItemId: true, productoId: true, cantidad: true, precioLista: true, precioMedio: true, precioUnitario: true, bonificado: true, motivoBonificacion: true, bonificaProfesionalId: true } } },
    });
    if ((original.medioPrecioId ?? null) === (datos.medioPrecio ?? null)) throw new DatosInvalidos("La venta ya tiene ese precio");
    // Gift cards (doc 35): volver a registrar emitiría otra tarjeta o perdería el canje.
    if (original.items.some(i => i.tipo === "GIFT_CARD") || await tx.giftCardItem.count({ where: { organizacionId, ventaItem: { ventaId } } })) throw new DatosInvalidos("Una venta con gift card no cambia de precio: anulala y registrala de nuevo");
    // Doc 69: lo mismo con un pack o una sesión: anularla cambiaría el pack.
    if (original.items.some(i => i.tipo === "PACK") || await tx.sesionPack.count({ where: { organizacionId, ventaItem: { ventaId } } })) throw new DatosInvalidos("Una venta con un pack no cambia de precio: anulala y registrala de nuevo");
    const editado = (i: (typeof original.items)[number]) => {
      const propuesto = i.precioMedio ?? i.precioLista;
      return propuesto === null || !i.precioUnitario.equals(propuesto);
    };
    const motivo = "Cambio del precio aplicado (se registró una venta nueva con el otro precio)";
    await anularVentaEn(tx, actorId, organizacionId, ventaId, motivo, true);
    const nueva = await registrarVentaEn(tx, actorId, organizacionId, {
      sedeId: venta.sedeId, reservaId: original.reservaId, medioPrecio: datos.medioPrecio, descuento: original.descuento.toFixed(2),
      // Anular lo devolvió al saldo; se vuelve a usar. Si la venta nueva vale menos, lo que sobra le queda.
      saldoAFavor: original.saldoAFavor.toFixed(2),
      servicios: original.reservaId ? original.items.filter(i => i.tipo === "SERVICIO").map(i => ({
        // Quien lo hizo: si la administración lo corrigió (doc 57), la venta nueva sale con esa persona.
        servicioId: i.servicioId!, profesionalId: asignacion(i).profesionalId!, reservaItemId: i.reservaItemId, precio: !i.bonificado && editado(i) ? i.precioUnitario.toFixed(2) : null,
        bonificado: i.bonificado, motivoBonificacion: i.motivoBonificacion, bonificaProfesionalId: i.bonificaProfesionalId,
        // Si ya se había cobrado a otro nombre, el motivo está en la auditoría de la venta que se reemplaza.
        motivoCambioProfesional: `${MOTIVO_VENTA_REHECHA}${ventaId}, rehecha por cambio de precio`,
      })) : undefined,
      productos: original.items.filter(i => i.tipo === "PRODUCTO").map(i => ({ productoId: i.productoId!, cantidad: i.cantidad.toFixed(3) })),
      cobros: [], claveIdempotencia: datos.claveIdempotencia,
    });
    await auditar(tx, organizacionId, actorId, "venta.cambiarPrecio", "Venta", nueva.id, { reemplaza: ventaId, medioAnterior: original.medioPrecioId, medioNuevo: datos.medioPrecio });
    return nueva;
  }, { maxWait: 10_000, timeout: 20_000 }));
}

// ─── Consultas ────────────────────────────────────────────────────────────────

const MEDIO = (m: string) => m as MedioCobro;

/**
 * Datos para el formulario de cobro: el turno (si se cobra uno) con sus servicios y la seña aplicable,
 * los productos vendibles con precio en la sede y si hay caja abierta.
 */
export async function prepararVenta(db: Database, actorId: string, organizacionId: string, sedeId: string, reservaId?: string | null) {
  exigirIds(reservaId);
  const { puede } = await exigirSedeVenta(db, actorId, organizacionId, sedeId, "venta:registrar");
  let turno = null;
  if (reservaId) {
    const r = await db.reserva.findFirst({
      where: { id: reservaId, organizacionId },
      select: { id: true, sedeId: true, estado: true, esperaId: true, clienteProvisional: true, cliente: { select: { id: true, nombre: true, apellido: true } },
        items: { orderBy: { posicion: "asc" }, select: { id: true, servicioId: true, profesionalId: true, inicio: true, precio: true, servicio: { select: { nombre: true } }, profesional: { select: { nombre: true, apellido: true } } } } },
    });
    if (!r || r.sedeId !== sedeId) throw new AccesoDenegado();
    const vigente = await db.venta.findFirst({ where: { organizacionId, reservaId, estado: { not: "ANULADA" } }, select: { id: true } });
    const anticipo = await db.$transaction(tx => anticipoDe(tx, organizacionId, sedeId, reservaId)).catch(e => { if (e instanceof DatosInvalidos) return { error: e.message }; throw e; });
    const subtotal = r.items.reduce((s, i) => s + centavos(i.precio), 0n);
    // Doc 31: la espera de la que salió el turno, para precargar el alta de la ficha al cobrar. Desde la
    // etapa 3b el turno la apunta (`esperaId`, rellenado en la migración para los turnos anteriores).
    const espera = r.esperaId ? await db.esperaRecepcion.findFirst({ where: { id: r.esperaId, organizacionId, sedeId }, select: { nombre: true, telefono: true } }) : null;
    turno = {
      id: r.id, estado: r.estado, cliente: r.cliente, clienteProvisional: r.clienteProvisional, espera, ventaId: vigente?.id ?? null,
      items: r.items.map(i => ({ reservaItemId: i.id, servicioId: i.servicioId, profesionalId: i.profesionalId, servicio: i.servicio.nombre, profesional: nombreCompleto(i.profesional), inicio: i.inicio, precio: i.precio.toFixed(2) })),
      subtotal: importe(subtotal),
      anticipo: anticipo && "monto" in anticipo ? importe(anticipo.monto) : "0.00",
      // Lo que resta de los servicios después de la seña (sin productos ni descuento).
      aCobrar: importe(subtotal - (anticipo && "monto" in anticipo ? anticipo.monto : 0n)),
      // Doc 68: lo que la clienta tiene a favor en la sede, para usarlo en este cobro.
      saldoAFavor: importe(r.cliente ? await saldoDisponible(db, organizacionId, r.cliente.id, sedeId) : 0n),
      errorAnticipo: anticipo && "error" in anticipo ? anticipo.error : null,
    };
  }
  const productos = await db.producto.findMany({
    where: { organizacionId, vendible: true, activo: true, OR: [{ sedeId: null }, { sedeId }], sedes: { some: { sedeId, precio: { not: null } } } },
    select: { id: true, nombre: true, unidad: true, sedes: { where: { sedeId }, select: { precio: true } }, saldos: { where: { sedeId }, select: { cantidad: true } } },
    orderBy: { nombre: "asc" },
  });
  // Comanda: servicios habilitados en la sede (con su precio de lista) y profesionales de la sede.
  const servicios = turno ? await db.servicio.findMany({
    where: { organizacionId, activo: true, sedes: { some: { sedeId, habilitado: true } } },
    // Categoría y duración: el buscador del cobro agrupa y muestra como el de recepción.
    select: { id: true, nombre: true, duracionMinutos: true, categoria: { select: { nombre: true } }, sedes: { where: { sedeId }, select: { precio: true, preciosMedio: { select: { medioPagoId: true, precio: true } } } } },
    orderBy: [{ categoria: { orden: "asc" } }, { categoria: { nombre: "asc" } }, { nombre: "asc" }],
  }) : [];
  // Sin el staff que no atiende turnos (doc 42), salvo que ya figure en el turno.
  const profesionales = turno ? await db.profesional.findMany({
    where: { organizacionId, activo: true, sedes: { some: { sedeId, activo: true } }, OR: [{ atiendeTurnos: true }, { id: { in: turno.items.map(i => i.profesionalId) } }] },
    select: { id: true, nombre: true, apellido: true, servicios: { select: { servicioId: true } } }, orderBy: [{ nombre: "asc" }, { apellido: "asc" }],
  }) : [];
  return {
    puedeAnular: puede("venta:anular"),
    // Medios de pago habilitados de la sede, en orden (D22).
    medios: await mediosHabilitados(db, organizacionId, sedeId),
    redondeo: await redondeoSede(db, organizacionId, sedeId),
    cajaAbierta: await hayCajaAbierta(db, actorId, organizacionId, sedeId).catch(e => { if (e instanceof AccesoDenegado) return false; throw e; }),
    turno,
    // Doc 69: los packs que se pueden vender en este cobro y los de la clienta que se pueden usar.
    packs: await packsParaCobrar(db, organizacionId, sedeId, turno?.cliente?.id ?? null, turno?.id ?? sedeId),
    // Precios fijos por medio (id del medio → importe), para que la pantalla calcule como el repositorio.
    servicios: servicios.map(s => ({ id: s.id, nombre: s.nombre, categoria: s.categoria.nombre, duracionMinutos: s.duracionMinutos, precioLista: s.sedes[0]?.precio?.toFixed(2) ?? null, fijos: Object.fromEntries((s.sedes[0]?.preciosMedio ?? []).map(f => [f.medioPagoId, f.precio.toFixed(2)])) })),
    // `servicioIds`: los que tiene habilitados; la pantalla los ofrece primero y avisa si se elige a otra persona (doc 57).
    profesionales: profesionales.map(p => ({ id: p.id, nombre: nombreCompleto(p), servicioIds: p.servicios.map(s => s.servicioId) })),
    productos: productos.map(p => ({ id: p.id, nombre: p.nombre, unidad: p.unidad, precio: p.sedes[0]!.precio!.toFixed(2), stock: cantidadTexto(desdeDecimal(p.saldos[0]?.cantidad.toFixed(3) ?? "0")) })),
  };
}

const incluirVenta = {
  medioPrecio: { select: { nombre: true } },
  items: { orderBy: { posicion: "asc" as const }, select: { tipo: true, servicioId: true, descripcion: true, cantidad: true, precioLista: true, precioMedio: true, precioUnitario: true, profesionalId: true, comisionPct: true, subtotal: true, productoId: true, producto: { select: { unidad: true } }, bonificado: true, motivoBonificacion: true, bonificaA: { select: { nombre: true, apellido: true } }, correcciones: conCorrecciones, canjeGiftCard: { select: { giftCard: { select: { id: true, codigo: true } } } }, profesional: { select: { nombre: true, apellido: true } }, sesionPack: { select: { numero: true, packCliente: { select: { nombre: true, sesionesPagas: true, sesionesBonificadas: true } } } } } },
  pack: { select: { cliente: { select: { id: true, nombre: true, apellido: true } } } },
  cobros: { orderBy: { createdAt: "asc" as const }, select: { id: true, tipo: true, medio: true, medioNombre: true, monto: true, referencia: true, motivo: true, revierteId: true, registradoPorId: true, createdAt: true } },
  reserva: { select: { id: true, clienteProvisional: true, cliente: { select: { id: true, nombre: true, apellido: true } } } },
} satisfies Prisma.VentaInclude;
type VentaConDetalle = Prisma.VentaGetPayload<{ include: typeof incluirVenta }>;

function presentar(v: VentaConDetalle, nombre: Map<string, string>) {
  const cobrado = v.cobros.reduce((s, c) => s + centavos(c.monto), 0n);
  const revertidos = new Set(v.cobros.filter(c => c.revierteId).map(c => c.revierteId!));
  return {
    id: v.id, sedeId: v.sedeId, fecha: fechaTexto(v.fecha), estado: v.estado, creadaEn: v.createdAt, registradoPor: nombre.get(v.registradoPorId) ?? (v.registradoPorId === ACTOR_SISTEMA ? "compra online" : "—"),
    reservaId: v.reservaId, cliente: v.reserva?.cliente ?? v.pack?.cliente ?? null, clienteProvisional: v.reserva?.clienteProvisional ?? null,
    // D22: precio aplicado (null = lista o venta anterior a D22).
    precioAplicado: v.medioPrecio ? { nombre: v.medioPrecio.nombre, ajuste: v.ajustePct.toFixed(2) } : null,
    subtotal: v.subtotal.toFixed(2), descuento: v.descuento.toFixed(2), total: v.total.toFixed(2), anticipo: v.anticipo.toFixed(2), saldoAFavor: v.saldoAFavor.toFixed(2),
    cobrado: importe(cobrado), saldo: importe(v.estado === "ANULADA" ? 0n : saldoVenta(centavos(v.total), cubiertoDe(v), cobrado)),
    items: v.items.map(i => ({ tipo: i.tipo, descripcion: i.descripcion, cantidad: cantidadTexto(desdeDecimal(i.cantidad.toFixed(3))), unidad: i.producto?.unidad ?? null, precioLista: i.precioLista?.toFixed(2) ?? null, precioMedio: i.precioMedio?.toFixed(2) ?? null, precioUnitario: i.precioUnitario.toFixed(2), profesionalId: i.profesionalId, subtotal: i.subtotal.toFixed(2),
      bonificacion: i.bonificado ? { motivo: i.motivoBonificacion ?? "", trabajoDe: i.bonificaA ? nombreCompleto(i.bonificaA) : null } : null,
      // Doc 57: la descripción es la de la venta; si se corrigió quién lo hizo, esta persona.
      loHizo: asignacion(i).profesionalId === i.profesionalId ? null : nombrePersona(i.correcciones.at(-1)!.aProfesional),
      // Doc 35: servicio canjeado con gift card (se cobró 0) y la tarjeta.
      giftCard: i.canjeGiftCard?.giftCard ?? null,
      // Doc 69: sesión de un pack (se cobró 0) y, en la venta del pack, a quién le corresponde su comisión.
      sesionPack: i.sesionPack ? { pack: i.sesionPack.packCliente.nombre, numero: i.sesionPack.numero, total: i.sesionPack.packCliente.sesionesPagas + i.sesionPack.packCliente.sesionesBonificadas } : null })),
    cobros: v.cobros.map(c => ({ id: c.id, tipo: c.tipo, medio: MEDIO(c.medio), medioNombre: c.medioNombre, monto: c.monto.toFixed(2), referencia: c.referencia, motivo: c.motivo, por: nombre.get(c.registradoPorId) ?? (c.registradoPorId === ACTOR_SISTEMA ? "compra online" : "—"), en: c.createdAt, revertido: revertidos.has(c.id) })),
    anulacion: v.estado === "ANULADA" ? { motivo: v.motivoAnulacion!, por: nombre.get(v.anuladaPorId!) ?? "—", en: v.anuladaEn! } : null,
  };
}

/** Precios a los que se puede pasar una venta pendiente sin cobros: la lista y cada medio activo. */
async function opcionesPrecio(db: Database, organizacionId: string, v: VentaConDetalle, permitido: boolean) {
  if (!permitido || v.estado !== "PENDIENTE" || v.cobros.length || v.items.some(i => i.tipo === "PACK" || i.sesionPack)) return [];
  const servicioIds = [...new Set(v.items.flatMap(i => i.servicioId ? [i.servicioId] : []))];
  const [medios, redondeo, filasFijas] = await Promise.all([
    mediosHabilitados(db, organizacionId, v.sedeId), redondeoSede(db, organizacionId, v.sedeId),
    db.servicioSedePrecioMedio.findMany({ where: { organizacionId, sedeId: v.sedeId, servicioId: { in: servicioIds } }, select: { servicioId: true, medioPagoId: true, precio: true } }),
  ]);
  const fijos = (servicioId: string | null) => Object.fromEntries(filasFijas.filter(f => f.servicioId === servicioId).map(f => [f.medioPagoId, centavos(f.precio)]));
  const lineas: LineaPrecio[] = v.items.map(i => {
    const propuesto = i.precioMedio ?? i.precioLista;
    const editado = i.bonificado || propuesto === null || !i.precioUnitario.equals(propuesto);
    return { cantidad: aMilesimas(i.cantidad.toFixed(3))!, lista: i.precioLista === null ? null : centavos(i.precioLista), editado: editado ? centavos(i.precioUnitario) : null, fijos: fijos(i.servicioId) };
  });
  const opcion = (id: string | null, nombre: string, ajuste: bigint) => {
    const t = totalesConMedio(lineas, { id: id ?? "", ajuste }, redondeo, centavos(v.descuento), centavos(v.anticipo));
    return { medioId: id, nombre, ajuste: ajusteDecimal(ajuste), actual: (v.medioPrecioId ?? null) === id, total: "error" in t ? null : importe(t.total), error: "error" in t ? t.error : null };
  };
  // Solo los que cambian el total: pasar de Débito (0 %) a la lista no cambia nada.
  return [opcion(null, "Lista", 0n), ...medios.map(m => opcion(m.id, m.nombre, m.ajuste))].filter(o => !o.actual && o.total !== v.total.toFixed(2));
}

async function nombres(db: Database, ids: (string | null | undefined)[]) {
  const usuarios = await db.usuario.findMany({ where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, nombre: true } });
  return new Map(usuarios.map(u => [u.id, u.nombre]));
}

/**
 * Ventas de la sede en un día (fecha local; por defecto, hoy) con los totales del día:
 * - vendido: total de las ventas no anuladas (M03: $30.000, no $39.000);
 * - señas aplicadas: anticipos ya cobrados por Mercado Pago (no entran en la caja);
 * - saldo a favor aplicado: señas de turnos cancelados que se usaron hoy (doc 68). Tampoco es un ingreso nuevo;
 * - cobrado en recepción por medio (neto de reversos): efectivo aparte de los digitales;
 * - pendiente de cobro.
 */
export async function listarVentas(db: Database, actorId: string, organizacionId: string, filtro: { sedeId: string; fecha?: string }) {
  const { puede } = await exigirSedeVenta(db, actorId, organizacionId, filtro.sedeId, "venta:leer");
  const sede = await db.sede.findFirst({ where: { id: filtro.sedeId, organizacionId }, select: { timezone: true } });
  if (!sede) throw new AccesoDenegado();
  const fecha = filtro.fecha || aLocal(new Date(), sede.timezone).fecha;
  if (!validarFecha(fecha)) throw new DatosInvalidos("Fecha inválida");
  const ventas = await db.venta.findMany({ where: { organizacionId, sedeId: filtro.sedeId, fecha: fechaDb(fecha) }, include: incluirVenta, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 500 });
  const nombre = await nombres(db, ventas.flatMap(v => [v.registradoPorId, v.anuladaPorId, ...v.cobros.map(c => c.registradoPorId)]));
  const vigentes = ventas.filter(v => v.estado !== "ANULADA");
  const cobros = resumirCobros(ventas.flatMap(v => v.cobros.map(c => ({ medio: MEDIO(c.medio), monto: centavos(c.monto) }))));
  const lista = ventas.map(v => presentar(v, nombre));
  return {
    fecha,
    puede: { registrar: puede("venta:registrar"), anular: puede("venta:anular") },
    ventas: lista,
    totales: {
      cantidad: vigentes.length,
      vendido: importe(vigentes.reduce((s, v) => s + centavos(v.total), 0n)),
      senasAplicadas: importe(vigentes.reduce((s, v) => s + centavos(v.anticipo), 0n)),
      saldoAFavorAplicado: importe(vigentes.reduce((s, v) => s + centavos(v.saldoAFavor), 0n)),
      cobrado: importe(cobros.total),
      efectivo: importe(cobros.efectivo),
      noEfectivo: importe(cobros.otros),
      porMedio: [...cobros.porMedio].map(([medio, total]) => ({ medio, total: importe(total) })),
      pendiente: importe(lista.filter(v => v.estado === "PENDIENTE").reduce((s, v) => s + centavos(v.saldo), 0n)),
    },
  };
}

/** Una venta con ítems, cobros y anulación, si está en el alcance de lectura del actor. */
export async function obtenerVenta(db: Database, actorId: string, organizacionId: string, ventaId: string) {
  exigirIds(ventaId);
  const v = await db.venta.findFirst({ where: { id: ventaId, organizacionId }, include: incluirVenta });
  if (!v) throw new AccesoDenegado();
  const { puede } = await exigirSedeVenta(db, actorId, organizacionId, v.sedeId, "venta:leer");
  const nombre = await nombres(db, [v.registradoPorId, v.anuladaPorId, ...v.cobros.map(c => c.registradoPorId)]);
  return {
    ...presentar(v, nombre),
    tieneProductos: v.items.some(i => i.tipo === "PRODUCTO"),
    medios: v.estado === "PENDIENTE" ? await mediosHabilitados(db, organizacionId, v.sedeId) : [],
    puede: { cobrar: puede("venta:registrar") && v.estado === "PENDIENTE", anular: puede("venta:anular") && v.estado !== "ANULADA" },
    // D22: con la venta pendiente y sin cobros, el precio se puede cambiar (anular y rehacer). Cada opción
    // trae el total que quedaría, calculado con las mismas funciones que usa el alta.
    opcionesPrecio: await opcionesPrecio(db, organizacionId, v, puede("venta:registrar") && puede("venta:anular")),
    cajaAbierta: await hayCajaAbierta(db, actorId, organizacionId, v.sedeId).catch(e => { if (e instanceof AccesoDenegado) return false; throw e; }),
  };
}

/** Venta vigente (no anulada) de cada reserva indicada, para la agenda. Sin permiso de lectura, vacío. */
export async function ventasDeReservas(db: Database, actorId: string, organizacionId: string, sedeId: string, reservaIds: string[]) {
  exigirIds(...reservaIds);
  if (!reservaIds.length) return new Map<string, { ventaId: string; estado: string }>();
  try { await exigirSedeVenta(db, actorId, organizacionId, sedeId, "venta:leer"); }
  catch (e) { if (e instanceof AccesoDenegado) return new Map<string, { ventaId: string; estado: string }>(); throw e; }
  const ventas = await db.venta.findMany({ where: { organizacionId, sedeId, reservaId: { in: reservaIds }, estado: { not: "ANULADA" } }, select: { id: true, reservaId: true, estado: true } });
  return new Map(ventas.map(v => [v.reservaId!, { ventaId: v.id, estado: v.estado as string }]));
}

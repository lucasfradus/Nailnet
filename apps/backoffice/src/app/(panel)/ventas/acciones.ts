"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { AccesoDenegado } from "@nailnet/domain";
import { DatosInvalidos } from "@nailnet/database/access";
import { crearCliente } from "@nailnet/database/clientes";
import { asignarClienteReserva } from "@nailnet/database/reservas";
import { anularVenta, cambiarPrecioVenta, registrarCobro, registrarVenta, type ServicioComanda } from "@nailnet/database/ventas";
import { corregirProfesionalVenta } from "@nailnet/database/correcciones-profesional";
import { buscarGiftCard, giftCardDeVenta } from "@nailnet/database/gift-cards";
import { devolverSesion, guardarPack } from "@nailnet/database/packs";
import { MAX_SERVICIOS_GIFT_CARD } from "@nailnet/domain/gift-cards";
import { emitirRecibo, enviarComprobantePorEmail, enviarReciboPorEmail, facturarVenta, reintentarComprobante } from "@nailnet/database/facturacion";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import type { Estado } from "@/components/formulario";
import { FILAS_COBRO, FILAS_PRODUCTO, FILAS_SERVICIO } from "./comun";

// O01. Acciones delgadas: actor y organización salen de la sesión validada; los IDs del formulario
// solo indican el objetivo y el repositorio vuelve a autorizarlos contra el alcance.
const texto = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };

async function ejecutar<T>(fn: (actorId: string, organizacionId: string) => Promise<T>): Promise<{ ok: T } | { error: string }> {
  try {
    const { sesion, organizacion } = await requerirOrganizacion();
    const r = await fn(sesion.usuario.id, organizacion.id);
    revalidatePath("/ventas", "layout");
    revalidatePath("/caja", "layout");
    revalidatePath("/agenda");
    return { ok: r };
  } catch (e) {
    if (e instanceof AccesoDenegado) return { error: "No tenés permiso para esa operación" };
    if (e instanceof DatosInvalidos) return { error: e.message };
    throw e;
  }
}

/** Filas de productos (producto_N, cantidad_N) y de cobros (medio_N, monto_N, referencia_N). Las vacías se ignoran. */
function productos(form: FormData) {
  const lista: { productoId: string; cantidad: string }[] = [];
  for (let i = 0; i < FILAS_PRODUCTO; i++) {
    const productoId = texto(form, `producto_${i}`);
    if (productoId) lista.push({ productoId, cantidad: texto(form, `cantidad_${i}`) || "1" });
  }
  return lista;
}
function cobros(form: FormData) {
  const lista: { medio: string; monto: string; referencia: string }[] = [];
  for (let i = 0; i < FILAS_COBRO; i++) {
    const monto = texto(form, `monto_${i}`).trim();
    if (monto) lista.push({ medio: texto(form, `medio_${i}`), monto, referencia: texto(form, `referencia_${i}`) });
  }
  return lista;
}

/**
 * Comanda (filas servicio_N, profesional_N, precio_N, reservaItem_N). Una fila sin servicio es un servicio
 * que no se hizo (se quita); las filas con reservaItem vienen del turno.
 */
function servicios(form: FormData) {
  const lista: ServicioComanda[] = [];
  for (let i = 0; i < FILAS_SERVICIO; i++) {
    const servicioId = texto(form, `servicio_${i}`);
    if (!servicioId) continue;
    // Doc 33: un bonificado no se le cobra a la clienta; lleva motivo y, opcional, quién hizo el trabajo original.
    const bonificado = form.get(`bonificado_${i}`) === "on";
    lista.push({
      servicioId, profesionalId: texto(form, `profesional_${i}`), precio: texto(form, `precio_${i}`), reservaItemId: texto(form, `reservaItem_${i}`) || null,
      ...bonificado ? { bonificado, motivoBonificacion: texto(form, `motivoBonif_${i}`), bonificaProfesionalId: texto(form, `trabajoDe_${i}`) || null } : {},
      // Doc 57: por qué lo hizo alguien distinto del turno (el repositorio lo exige solo si cambió).
      motivoCambioProfesional: texto(form, `motivoCambio_${i}`) || null,
      // Doc 35: el servicio de la gift card que se canjea en esta línea.
      giftCardItemId: texto(form, `giftCard_${i}`) || null,
      // Doc 69: la sesión de un pack con la que se paga esta línea.
      sesionPack: texto(form, `pack_${i}`) || null,
    });
  }
  return lista;
}

/** «packId:<id>» (uno del catálogo) o «packClienteId:<id>» (el que reservó en el portal). */
function packVendido(form: FormData) {
  const [tipo, id] = texto(form, "packVenta").split(":");
  return id ? tipo === "packClienteId" ? { packClienteId: id } : { packId: id } : null;
}

export async function accionRegistrarVenta(_: Estado, form: FormData): Promise<Estado> {
  const reservaId = texto(form, "reservaId") || null;
  if (reservaId && servicios(form).some(s => !s.profesionalId)) return { error: "Elegí quién hizo cada servicio" };
  const r = await ejecutar((actor, org) => registrarVenta(db(), actor, org, {
    sedeId: texto(form, "sedeId"), reservaId, servicios: reservaId ? servicios(form) : undefined, productos: productos(form), pack: reservaId ? packVendido(form) : null,
    descuento: texto(form, "descuento"), saldoAFavor: texto(form, "saldoAFavor") || null, claveIdempotencia: texto(form, "clave"),
    // D22: precio del medio elegido (vacío = lista). «Registrar sin cobrar» guarda el precio y no cobra.
    medioPrecio: texto(form, "medioPrecio") || null,
    cobros: texto(form, "enviar") === "pendiente" ? [] : cobros(form),
  }));
  if ("error" in r) return r;
  redirect(`/ventas/${r.ok.id}`);
}

/**
 * Venta de una gift card (doc 35): se cobra todo en el acto con el medio elegido (el monto lo calcula el
 * repositorio con el precio de ese medio) y se va a la tarjeta emitida, con su código.
 */
export async function accionVenderGiftCard(_: Estado, form: FormData): Promise<Estado> {
  const medio = texto(form, "medio");
  if (!medio) return { error: "Elegí cómo paga" };
  const servicioIds = Array.from({ length: MAX_SERVICIOS_GIFT_CARD }, (_, i) => texto(form, `gc_servicio_${i}`)).filter(Boolean);
  const r = await ejecutar(async (actor, org) => {
    const venta = await registrarVenta(db(), actor, org, {
      sedeId: texto(form, "sedeId"), productos: [], cobros: [], claveIdempotencia: texto(form, "clave"),
      medioPrecio: medio, cobroTotal: { medio, referencia: texto(form, "referencia") || null },
      giftCard: { servicioIds, comprador: texto(form, "comprador"), destinatario: texto(form, "destinatario"), email: texto(form, "email"), mensaje: texto(form, "mensaje") },
    });
    return giftCardDeVenta(db(), actor, org, venta.id);
  });
  if ("error" in r) return r;
  redirect(r.ok ? `/ventas/gift-cards/${r.ok.id}?emitida=1` : "/ventas/gift-cards");
}

/** Venta de un pack sin turno (doc 69): se cobra completo en el acto, con el precio del medio elegido. */
export async function accionVenderPack(_: Estado, form: FormData): Promise<Estado> {
  const medio = texto(form, "medio"), clienteId = texto(form, "clienteId"), packId = texto(form, "packId");
  if (!clienteId) return { error: "Elegí la clienta" };
  if (!packId) return { error: "Elegí el pack" };
  if (!medio) return { error: "Elegí cómo paga" };
  const r = await ejecutar((actor, org) => registrarVenta(db(), actor, org, {
    sedeId: texto(form, "sedeId"), productos: [], cobros: [], claveIdempotencia: texto(form, "clave"),
    medioPrecio: medio, cobroTotal: { medio, referencia: texto(form, "referencia") || null }, pack: { packId, clienteId },
  }));
  if ("error" in r) return r;
  redirect(`/clientes/${clienteId}?pack=1#packs`);
}

/** Doc 69: le devuelve al pack una sesión perdida. */
export async function accionDevolverSesion(_: Estado, form: FormData): Promise<Estado> {
  const r = await ejecutar((actor, org) => devolverSesion(db(), actor, org, texto(form, "sesionId"), texto(form, "motivo")));
  if ("error" in r) return r;
  revalidatePath("/clientes", "layout");
  return { ok: "Sesión devuelta al pack" };
}

/** Alta o edición de un pack de la sede (doc 69). */
export async function accionGuardarPack(_: Estado, form: FormData): Promise<Estado> {
  const packId = texto(form, "packId") || null;
  const r = await ejecutar((actor, org) => guardarPack(db(), actor, org, texto(form, "sedeId"), {
    nombre: texto(form, "nombre"), servicioId: texto(form, "servicioId"), sesionesPagas: texto(form, "sesionesPagas"), sesionesBonificadas: texto(form, "sesionesBonificadas"),
    precio: texto(form, "precio"), vigenciaDias: texto(form, "vigenciaDias"), comisionSesion: texto(form, "comisionSesion"), comisionVenta: texto(form, "comisionVenta"),
    reservableOnline: form.get("reservableOnline") === "on", activo: packId ? form.get("activo") === "on" : true,
  }, packId));
  if ("error" in r) return r;
  revalidatePath("/catalogo", "layout");
  return { ok: packId ? "Pack guardado. Los ya vendidos conservan sus condiciones." : "Pack creado" };
}

/** Busca una gift card por código para canjearla en el cobro (doc 35). Devuelve datos planos para la pantalla. */
export async function accionBuscarGiftCard(sedeId: string, codigo: string) {
  const r = await ejecutar((actor, org) => buscarGiftCard(db(), actor, org, sedeId, codigo));
  if ("error" in r) return { error: r.error };
  const g = r.ok;
  return { ok: { codigo: g.codigo, estado: g.estado, problema: g.problema, para: g.destinatario, vence: g.venceEn.toISOString(), items: g.items.map(i => ({ id: i.id, servicioId: i.servicioId, servicio: i.servicio, canjeado: !!i.canjeadoEn })) } };
}

export async function accionRegistrarCobro(_: Estado, form: FormData): Promise<Estado> {
  const r = await ejecutar((actor, org) => registrarCobro(db(), actor, org, texto(form, "ventaId"), {
    medio: texto(form, "medio"), monto: texto(form, "monto"), referencia: texto(form, "referencia"), claveIdempotencia: texto(form, "clave"),
  }));
  if ("error" in r) return r;
  return { ok: r.ok.estado === "COMPLETADA" ? "Cobro registrado: la venta quedó cobrada por completo" : "Cobro registrado" };
}

export async function accionAnularVenta(_: Estado, form: FormData): Promise<Estado> {
  const r = await ejecutar((actor, org) => anularVenta(db(), actor, org, texto(form, "ventaId"), { motivo: texto(form, "motivo"), reponerStock: form.get("reponerStock") === "on" }));
  if ("error" in r) return r;
  return { ok: `Venta anulada${r.ok.cobrosRevertidos ? ` (${r.ok.cobrosRevertidos} cobro${r.ok.cobrosRevertidos === 1 ? "" : "s"} revertido${r.ok.cobrosRevertidos === 1 ? "" : "s"})` : ""}` };
}

// Doc 31, etapa 2: el turno de una clienta sentada con solo el nombre se cobra pidiendo primero su ficha.
// Se elige una existente o se crea con los datos mínimos; en los dos casos, el turno queda a su nombre.
async function ficha(fn: (actorId: string, organizacionId: string) => Promise<void>, exito: string): Promise<Estado> {
  const r = await ejecutar(fn);
  if ("error" in r) return { error: r.error };
  revalidatePath("/recepcion");
  return { ok: exito };
}
export async function accionAsignarFicha(_: Estado, form: FormData): Promise<Estado> {
  return ficha((actor, org) => asignarClienteReserva(db(), actor, org, texto(form, "reservaId"), texto(form, "clienteId")), "Ficha asignada al turno");
}
export async function accionCrearFichaTurno(_: Estado, form: FormData): Promise<Estado> {
  return ficha(async (actor, org) => {
    const { id } = await crearCliente(db(), actor, org, texto(form, "sedeId"), { nombre: texto(form, "nombre"), apellido: texto(form, "apellido"), telefono: texto(form, "telefono"), email: texto(form, "email") });
    // Si la asignación falla (por ejemplo, otra recepcionista ya le puso una ficha), la ficha nueva queda creada igual.
    await asignarClienteReserva(db(), actor, org, texto(form, "reservaId"), id);
  }, "Ficha creada y asignada al turno");
}

/** D22: cambia el precio aplicado de una venta pendiente sin cobros (se anula y se registra otra igual). */
export async function accionCambiarPrecio(_: Estado, form: FormData): Promise<Estado> {
  const r = await ejecutar((actor, org) => cambiarPrecioVenta(db(), actor, org, texto(form, "ventaId"), { medioPrecio: texto(form, "medioPrecio") || null, claveIdempotencia: texto(form, "clave") }));
  if ("error" in r) return r;
  redirect(`/ventas/${r.ok.id}?precio=1`);
}

/** Doc 57: la administración corrige quién hizo un servicio ya cobrado. */
export async function accionCorregirProfesional(_: Estado, form: FormData): Promise<Estado> {
  const profesionalId = texto(form, "profesionalId");
  if (!profesionalId) return { error: "Elegí quién lo hizo" };
  const r = await ejecutar((actor, org) => corregirProfesionalVenta(db(), actor, org, { ventaItemId: texto(form, "ventaItemId"), profesionalId, figuraId: texto(form, "figura") || null, motivo: texto(form, "motivo") }));
  if ("error" in r) return r;
  revalidatePath("/comisiones", "layout");
  const { de, a, conComision, liquidacion } = r.ok;
  return { ok: [
    `Corregido: pasó de ${de} a ${a}.`,
    conComision ? "" : `${a} no va a comisión por este servicio.`,
    liquidacion === "PAGADA" ? `Ya se le había pagado a ${de}: se le descuenta en su próxima liquidación.` : "",
    liquidacion === "PENDIENTE" || liquidacion === "APROBADA" ? `Está en una liquidación de ${de} sin pagar: el dueño puede rechazarla para cargarla de nuevo o, si la paga, se descuenta en la próxima.` : "",
  ].filter(Boolean).join(" ") };
}

// ─── Facturación y recibos (doc 36) ───────────────────────────────────────────

/** Factura la venta por lo que falte. Receptor opcional: sin documento, el de la ficha o consumidor final. */
export async function accionFacturarVenta(_: Estado, form: FormData): Promise<Estado> {
  const documento = texto(form, "documento").trim();
  const receptor = documento || texto(form, "nombre").trim() ? { tipoDocumento: texto(form, "tipoDocumento"), documento, nombre: texto(form, "nombre") } : null;
  const r = await ejecutar((actor, org) => facturarVenta(db(), actor, org, texto(form, "ventaId"), receptor));
  if ("error" in r) return r;
  return { ok: `Factura por $ ${r.ok.monto.replace(".", ",")} en camino: en unos segundos aparece con su número y CAE` };
}

export async function accionReintentarComprobante(_: Estado, form: FormData): Promise<Estado> {
  const r = await ejecutar((actor, org) => reintentarComprobante(db(), actor, org, texto(form, "comprobanteId")));
  if ("error" in r) return r;
  return { ok: "Comprobante enviado de nuevo" };
}

export async function accionEnviarComprobante(_: Estado, form: FormData): Promise<Estado> {
  const r = await ejecutar((actor, org) => enviarComprobantePorEmail(db(), actor, org, texto(form, "comprobanteId"), texto(form, "email")));
  if ("error" in r) return r;
  return { ok: `Enviando a ${r.ok.para}` };
}

export async function accionEnviarRecibo(_: Estado, form: FormData): Promise<Estado> {
  const r = await ejecutar((actor, org) => enviarReciboPorEmail(db(), actor, org, texto(form, "ventaId"), texto(form, "email")));
  if ("error" in r) return r;
  return { ok: `Enviando a ${r.ok.para}` };
}

/** Emite el recibo (o reutiliza el que ya tiene) y lleva a la hoja para imprimirlo. */
export async function accionEmitirRecibo(_: Estado, form: FormData): Promise<Estado> {
  const ventaId = texto(form, "ventaId");
  const r = await ejecutar((actor, org) => emitirRecibo(db(), actor, org, ventaId));
  if ("error" in r) return r;
  redirect(`/ventas/${ventaId}/recibo`);
}

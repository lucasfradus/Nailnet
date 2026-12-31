import type { EstadoIncidencia, FuenteIncidencia, TipoAccion, TipoIncidencia } from "@nailnet/domain/incidencias";
import { etiquetaEmail, type Explicacion } from "@nailnet/domain/incidencias-textos";

export const FUENTES_ETIQUETA: Record<FuenteIncidencia, string> = { TRABAJO: "Tareas automáticas", PAGO: "Pagos", EMAIL: "Emails", COMPROBANTE: "Facturas", NOTA: "Notas del staff" };
// Ruta de la ficha: /incidencias/{fuente en minúsculas}/{id}.
export const RUTA_FUENTE: Record<FuenteIncidencia, string> = { TRABAJO: "trabajo", PAGO: "pago", EMAIL: "email", COMPROBANTE: "comprobante", NOTA: "nota" };
export const FUENTE_DE_RUTA: Record<string, FuenteIncidencia> = { trabajo: "TRABAJO", pago: "PAGO", email: "EMAIL", comprobante: "COMPROBANTE", nota: "NOTA" };

/** Título corto de cada tipo: «qué pasó» en pocas palabras. La explicación larga está en incidencias-textos. */
export const TIPOS: Record<TipoIncidencia, { titulo: string }> = {
  TRABAJO_FALLIDO: { titulo: "Tarea automática fallida" },
  TRABAJO_ATRASADO: { titulo: "Tarea automática demorada" },
  TRABAJO_TRABADO: { titulo: "Tarea automática trabada" },
  PAGO_A_DEVOLVER: { titulo: "Pago a devolver" },
  PAGO_SIN_IMPUTAR: { titulo: "Seña sin turno" },
  PAGO_AMBIGUO: { titulo: "Pago sin confirmar" },
  PAGO_REEMBOLSADO_CON_TURNO: { titulo: "Seña devuelta con el turno en pie" },
  PAGO_DEVUELTO_SALDO_USADO: { titulo: "Seña devuelta y ya usada como saldo" },
  PAGO_GIFT_CARD_DEVUELTA: { titulo: "Gift card devuelta y todavía vigente" },
  EMAIL_FALLIDO: { titulo: "Email no enviado" },
  EMAIL_REBOTADO: { titulo: "Email rebotado" },
  EMAIL_QUEJA: { titulo: "Email marcado como spam" },
  COMPROBANTE_ERROR: { titulo: "Factura no emitida" },
  COMPROBANTE_RECHAZADO: { titulo: "Factura rechazada por ARCA" },
  COMPROBANTE_INCIERTO: { titulo: "Factura a revisar" },
  COMPROBANTE_DEMORADO: { titulo: "Factura demorada en ARCA" },
  NOTA_STAFF: { titulo: "Nota del staff" },
};

/** Título de una incidencia: un trabajo de email que falló se presenta como el email que no salió; una nota, con quién la dejó. */
export function titulo(i: { tipo: TipoIncidencia | null; trabajo?: { tipo: string }; nota?: { profesional: { nombre: string } } }) {
  if (!i.tipo) return "Sin incidencia vigente";
  if (i.tipo === "TRABAJO_FALLIDO" && i.trabajo?.tipo.startsWith("email.")) return "Email no enviado";
  if (i.nota) return `Nota de ${i.nota.profesional.nombre}`;
  return TIPOS[i.tipo].titulo;
}
/** El aviso al que se refiere (para emails): «Confirmación de turno». */
export const avisoDe = (i: { email?: { tipo: string }; trabajo?: { tipo: string } }) =>
  i.email ? etiquetaEmail(i.email.tipo) : i.trabajo?.tipo.startsWith("email.") ? etiquetaEmail(i.trabajo.tipo) : null;

export const ESTADOS: Record<EstadoIncidencia, { etiqueta: string; clase: string }> = {
  ABIERTA: { etiqueta: "Sin revisar", clase: "tag estado-cancelada" },
  EN_SEGUIMIENTO: { etiqueta: "En seguimiento", clase: "tag estado-pendiente_pago" },
  RESUELTA: { etiqueta: "Resuelta", clase: "tag estado-confirmada" },
};

export const ACCIONES: Record<TipoAccion, { etiqueta: string; boton: string; ayuda: string }> = {
  REVISADA: { etiqueta: "Revisada", boton: "Marcar revisada", ayuda: "Queda en seguimiento: alguien ya la vio." },
  RESUELTA: { etiqueta: "Resuelta", boton: "Marcar resuelta", ayuda: "Cierra la incidencia. Si vuelve a pasar, reaparece." },
  REABIERTA: { etiqueta: "Reabierta", boton: "Reabrir", ayuda: "Vuelve a «sin revisar»." },
  REINTENTADA: { etiqueta: "Reintentada", boton: "Reintentar", ayuda: "La tarea se vuelve a hacer desde cero, sin duplicar nada." },
  DEVOLUCION_GESTIONADA: { etiqueta: "Devolución gestionada", boton: "Registrar devolución gestionada", ayuda: "Deja constancia de que la devolución se pidió o se hizo fuera del sistema (con qué operación). No la da por completa: se cierra cuando Mercado Pago la informa o al marcarla resuelta." },
};
export const EXITO: Record<TipoAccion, string> = {
  REVISADA: "Incidencia marcada como revisada", RESUELTA: "Incidencia resuelta", REABIERTA: "Incidencia reabierta",
  REINTENTADA: "Listo: se va a volver a intentar en unos segundos", DEVOLUCION_GESTIONADA: "Devolución registrada como gestionada",
};

/**
 * Botón principal de la ficha, según el tipo: lo que más probablemente resuelve la incidencia. Las demás
 * acciones quedan como secundarias. «Corregir email» lleva a la ficha de la clienta con el campo abierto;
 * si el email de la ficha ya no es el que rebotó, lo que queda es marcarla resuelta.
 */
export type Principal = { enlace: string; etiqueta: string } | { accion: TipoAccion };
export function accionPrincipal(i: {
  tipo: TipoIncidencia | null; acciones: TipoAccion[]; cliente: { id: string; email: string | null } | null;
  email?: { destinatario: string | null }; pago?: { giftCard: { ventaId: string } | null };
}, explicacion: Explicacion | null): Principal | null {
  if (!i.tipo) return null;
  if (explicacion?.corregirEmail && i.cliente && !emailYaCorregido(i)) return { enlace: `/clientes/${i.cliente.id}?editar=email`, etiqueta: "Corregir email" };
  if (i.tipo === "PAGO_GIFT_CARD_DEVUELTA" && i.pago?.giftCard) return { enlace: `/ventas/${i.pago.giftCard.ventaId}`, etiqueta: "Ver la venta de la gift card" };
  for (const a of ["REINTENTADA", "DEVOLUCION_GESTIONADA", "RESUELTA", "REABIERTA"] as const) if (i.acciones.includes(a)) return { accion: a };
  return null;
}
/** El email de la ficha de la clienta ya no es el que falló (alguien lo corrigió). */
export const emailYaCorregido = (i: { cliente: { email: string | null } | null; email?: { destinatario: string | null } }) =>
  !!i.cliente?.email && !!i.email?.destinatario && i.cliente.email.trim().toLowerCase() !== i.email.destinatario.trim().toLowerCase();

export const fechaHora = (d: Date) => new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(d);
const ZONA = "America/Argentina/Buenos_Aires";
const dia = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA }).format(d);
const hora = (d: Date) => new Intl.DateTimeFormat("es-AR", { timeZone: ZONA, timeStyle: "short", hourCycle: "h23" }).format(d);
/** «hoy 14:32», «ayer 09:10» o «12/12 14:32», en la hora del local. */
export function cuando(d: Date, ahora = new Date()) {
  if (dia(d) === dia(ahora)) return `hoy ${hora(d)}`;
  if (dia(d) === dia(new Date(ahora.getTime() - 86_400_000))) return `ayer ${hora(d)}`;
  return `${new Intl.DateTimeFormat("es-AR", { timeZone: ZONA, day: "2-digit", month: "2-digit" }).format(d)} ${hora(d)}`;
}
export const pesos = (v: string) => `$ ${Number(v).toLocaleString("es-AR", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

// Ficha del personal (doc 56, pedido del usuario el 2026-12-22): puesto y legajo de cada persona del staff, tenga o no
// usuario. Reglas puras; se guarda en packages/database/src/legajo-staff.ts.
import { normalizarEmail } from "./credenciales.ts";
import { normalizarTelefono } from "./clientes.ts";
import { validarFecha } from "./agenda.ts";
import { cuitValido, dniDentroDelCuit, formatoCuit, formatoDni, normalizarCuenta, soloDigitos } from "./consentimiento-staff.ts";

export const PUESTOS = ["MANICURA", "MASAJISTA", "COSMETOLOGA", "RECEPCION", "ADMINISTRACION", "LIMPIEZA", "OTRO"] as const;
export type Puesto = (typeof PUESTOS)[number];
export const NOMBRE_PUESTO: Record<Puesto, string> = {
  MANICURA: "Manicura", MASAJISTA: "Masajista", COSMETOLOGA: "Cosmetología", RECEPCION: "Recepción", ADMINISTRACION: "Administración", LIMPIEZA: "Limpieza", OTRO: "Otro",
};
/** Los que normalmente atienden clientas: al elegir el puesto se marca o desmarca «Atiende turnos» (se puede cambiar). */
export const puestoAtiende = (p: Puesto) => p === "MANICURA" || p === "MASAJISTA" || p === "COSMETOLOGA";
export const esPuesto = (v: unknown): v is Puesto => (PUESTOS as readonly unknown[]).includes(v);

export const VINCULOS = ["DEPENDENCIA", "MONOTRIBUTO", "OTRO"] as const;
export type Vinculo = (typeof VINCULOS)[number];
export const NOMBRE_VINCULO: Record<Vinculo, string> = { DEPENDENCIA: "En relación de dependencia", MONOTRIBUTO: "Monotributista", OTRO: "Otro" };

export const CAMPOS_LEGAJO = ["dni", "cuil", "fechaNacimiento", "telefono", "email", "domicilio", "emergenciaNombre", "emergenciaTelefono", "vinculo", "ingreso", "egreso", "banco", "cuenta", "notas"] as const;
export type CampoLegajo = (typeof CAMPOS_LEGAJO)[number];
export type Legajo = Record<Exclude<CampoLegajo, "vinculo">, string | null> & { vinculo: Vinculo | null };

/** Todo es opcional (se completa de a poco); lo que se carga tiene que ser válido. Fechas aaaa-mm-dd. */
export function validarLegajo(d: Partial<Record<CampoLegajo, unknown>>, hoy: string): { legajo: Legajo } | { error: string } {
  const v = (c: CampoLegajo) => (typeof d[c] === "string" ? d[c] : "").normalize("NFC").trim().replace(/\s+/g, " ") || null;
  const largo = (c: CampoLegajo, max: number) => (v(c)?.length ?? 0) > max;
  const dni = v("dni"), cuil = v("cuil"), email = v("email") && normalizarEmail(v("email")!), cuenta = v("cuenta"), vinculo = v("vinculo");
  if (dni && !/^\d{7,8}$/.test(soloDigitos(dni))) return { error: "El DNI tiene que tener 7 u 8 números" };
  if (cuil && !cuitValido(cuil)) return { error: "El CUIL no es válido: revisá los 11 números" };
  if (dni && cuil && !dniDentroDelCuit(dni, cuil)) return { error: "El CUIL no corresponde a ese DNI" };
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return { error: "Email inválido" };
  for (const [c, nombre] of [["telefono", "Teléfono"], ["emergenciaTelefono", "Teléfono de emergencia"]] as const) {
    if (v(c) && !normalizarTelefono(v(c)!)) return { error: `${nombre} inválido: entre 8 y 15 dígitos` };
  }
  for (const [c, nombre] of [["fechaNacimiento", "nacimiento"], ["ingreso", "ingreso"], ["egreso", "egreso"]] as const) {
    if (v(c) && (!validarFecha(v(c)!) || v(c)! < "1920-01-01" || v(c)! > "2100-01-01")) return { error: `Fecha de ${nombre} inválida` };
  }
  if (v("fechaNacimiento") && v("fechaNacimiento")! >= hoy) return { error: "Fecha de nacimiento inválida" };
  if (v("egreso") && v("ingreso") && v("egreso")! < v("ingreso")!) return { error: "El egreso no puede ser anterior al ingreso" };
  if (largo("domicilio", 200)) return { error: "El domicilio es demasiado largo" };
  if (largo("emergenciaNombre", 120)) return { error: "El contacto de emergencia es demasiado largo" };
  if (largo("banco", 60)) return { error: "El banco puede tener hasta 60 caracteres" };
  if (largo("notas", 1000)) return { error: "Las notas pueden tener hasta 1.000 caracteres" };
  if (vinculo && !(VINCULOS as readonly string[]).includes(vinculo)) return { error: "Elegí el vínculo laboral" };
  const c = cuenta ? normalizarCuenta(cuenta) : null;
  if (c && "error" in c) return c;
  return { legajo: {
    dni: dni && formatoDni(dni), cuil: cuil && formatoCuit(cuil), fechaNacimiento: v("fechaNacimiento"), telefono: v("telefono") && normalizarTelefono(v("telefono")!),
    email, domicilio: v("domicilio"), emergenciaNombre: v("emergenciaNombre"), emergenciaTelefono: v("emergenciaTelefono") && normalizarTelefono(v("emergenciaTelefono")!),
    vinculo: vinculo as Vinculo | null, ingreso: v("ingreso"), egreso: v("egreso"), banco: v("banco"), cuenta: c && c.cuenta, notas: v("notas"),
  } };
}

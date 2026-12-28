"use client";
import { useState } from "react";
import { MAX_TOLERANCIA_MINUTOS, NOMBRE_MODALIDAD, TIPOS_MODALIDAD, type TipoModalidad } from "@nailnet/domain/sueldos";

const AYUDA: Record<TipoModalidad, string> = {
  COMISION: "Cobra el porcentaje de cada servicio cobrado, según las reglas de su ficha.",
  MINIMO_SEMANAL: "Cada semana (lunes a domingo) cobra lo mayor entre sus comisiones y el mínimo: el mínimo las reemplaza, no se suma. Si no cumplió su jornada, el mínimo baja en proporción a las horas que faltaron. Con fecha de fin, después sigue a comisión.",
  HORA_COMISION: "Cobra las horas en el local, según la entrada y la salida que marca recepción, más la comisión de cada servicio.",
  HORA: "Cobra las horas en el local, según la entrada y la salida que marca recepción. Sus servicios no suman comisión.",
  SUELDO_SEMANAL: "Un importe fijo por semana. Si la liquidación toma parte de una semana, paga los días que correspondan sobre siete. Sus servicios no suman comisión.",
  SUELDO: "Cada liquidación paga la parte de los días del período (un mes completo, el sueldo entero). Sus servicios no suman comisión.",
  SUELDO_COMISION: "El sueldo del mes, por los días del período, más la comisión de cada servicio.",
};

/** Los campos de una modalidad de pago (doc 62): solo se piden los que usa el tipo elegido. */
export function CamposModalidad({ tipo: inicial, desde, desdeMinimo }: { tipo: TipoModalidad; desde: string; desdeMinimo?: string }) {
  const [tipo, setTipo] = useState<TipoModalidad>(inicial);
  const porHora = tipo === "HORA" || tipo === "HORA_COMISION", minimo = tipo === "MINIMO_SEMANAL";
  return <>
    <label>Modalidad<select name="tipo" value={tipo} onChange={e => setTipo(e.target.value as TipoModalidad)}>{TIPOS_MODALIDAD.map(t => <option key={t} value={t}>{NOMBRE_MODALIDAD[t]}</option>)}</select></label>
    {(tipo === "SUELDO" || tipo === "SUELDO_COMISION") && <label>Sueldo mensual<input name="sueldoMensual" inputMode="decimal" required placeholder="Ej.: 900000" /></label>}
    {tipo === "SUELDO_SEMANAL" && <label>Sueldo por semana<input name="importeSemanal" inputMode="decimal" required placeholder="Ej.: 350000" /></label>}
    {minimo && <label>Mínimo por semana<input name="importeSemanal" inputMode="decimal" required placeholder="Ej.: 400000" /></label>}
    {porHora && <label>Valor de la hora<input name="tarifaHora" inputMode="decimal" required placeholder="Ej.: 8000" /></label>}
    {(porHora || minimo) && <label>Tolerancia por llegada tarde, en minutos (opcional)<input type="number" name="toleranciaMinutos" min={0} max={MAX_TOLERANCIA_MINUTOS} step={1} placeholder="Ej.: 60" /></label>}
    <label>Desde<input type="date" name="desde" required defaultValue={desde} min={desdeMinimo} /></label>
    {minimo && <label>Hasta (opcional)<input type="date" name="hasta" min={desdeMinimo} /></label>}
    <p className="ayuda">{AYUDA[tipo]}</p>
    {(porHora || minimo) && <p className="ayuda">La tolerancia es por día: si llega tarde hasta esos minutos, cuenta desde el inicio de su jornada; si se pasa, se descuenta toda la demora. Necesita la jornada cargada en su ficha.</p>}
    <p className="ayuda">Rige desde esa fecha hasta que cargues otra. No puede empezar en un período ya liquidado.</p>
  </>;
}

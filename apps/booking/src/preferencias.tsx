import { ALERGIAS, LARGO_MAXIMO_ALERGIAS_DETALLE, type Alergia, type Conversacion } from "@nailnet/contracts/publico";

/**
 * Preferencias al reservar (reunión con Sicurella, 2026-12-02). Las alergias quedan en la ficha y se
 * precargan en la próxima reserva; la conversación se elige en cada turno.
 */
export function CamposAlergias({ alergias, detalle, onCambio }: {
  alergias: readonly Alergia[]; detalle: string;
  onCambio: (alergias: Alergia[], detalle: string) => void;
}) {
  const marcar = (a: Alergia, si: boolean) => onCambio((Object.keys(ALERGIAS) as Alergia[]).filter(x => (x === a ? si : alergias.includes(x))), detalle);
  return <fieldset className="preferencia">
    <legend>¿Tenés alergias o sensibilidades?</legend>
    <p className="ayuda">Las ve solo quien te atiende, para cuidarte. Si no tenés, dejalo en blanco.</p>
    <div className="casillas">{(Object.keys(ALERGIAS) as Alergia[]).map(a => <label key={a} className="check">
      <input type="checkbox" checked={alergias.includes(a)} onChange={e => marcar(a, e.target.checked)} /><span>{ALERGIAS[a]}</span>
    </label>)}</div>
    <label>Otra (contanos)<input maxLength={LARGO_MAXIMO_ALERGIAS_DETALLE} value={detalle} onChange={e => onCambio([...alergias], e.target.value)} placeholder="Por ejemplo: me irrita el esmalte de color" /></label>
  </fieldset>;
}

const OPCIONES: { valor: Conversacion | null; texto: string }[] = [
  { valor: "TRANQUILA", texto: "Prefiero disfrutarlo en silencio" },
  { valor: "CONVERSAR", texto: "Me gusta conversar" },
  { valor: null, texto: "No tengo preferencia" },
];

export function CampoConversacion({ valor, onCambio }: { valor: Conversacion | null; onCambio: (v: Conversacion | null) => void }) {
  return <fieldset className="preferencia">
    <legend>Durante el servicio…</legend>
    <div className="opciones-conversacion" role="radiogroup">{OPCIONES.map(o => <label key={o.texto} className="check">
      <input type="radio" name="conversacion" checked={valor === o.valor} onChange={() => onCambio(o.valor)} /><span>{o.texto}</span>
    </label>)}</div>
  </fieldset>;
}

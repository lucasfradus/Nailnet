import { useEffect, useState, type FormEvent } from "react";
import type { CompraGiftCardEstado, SedePublica } from "@nailnet/contracts/publico";
import { api, ErrorApi, useCarga, type Carga } from "./api";
import { dinero, fechaLarga } from "./formato";
import { Paso } from "./pasos";

/**
 * Gift card comprada online (doc 35, etapa 2). Regala uno o varios servicios de una sede; se paga con Mercado
 * Pago y el código llega por email (a quien la recibe, o a quien la compra). Vale solo en esa sede y vence a
 * los 6 meses. Al volver de Mercado Pago, `EstadoCompraGiftCard` espera la acreditación y muestra el código.
 */

// sessionStorage, como el token de la reserva: es una credencial y no sobrevive a la pestaña.
const CLAVE = "nailnet.giftcard";
const guardarToken = (token: string | null) => { try { if (token) sessionStorage.setItem(CLAVE, token); else sessionStorage.removeItem(CLAVE); } catch { /* sin almacenamiento */ } };
const leerToken = () => { try { return sessionStorage.getItem(CLAVE); } catch { return null; } };
const MAX_SERVICIOS = 6;
const MAX_VUELTAS = 40; // 40 × 3 s = 2 minutos esperando la acreditación

export function Regalar({ sedes, sedeInicial, onVolver }: { sedes: Carga<SedePublica[]>; sedeInicial?: SedePublica; onVolver: () => void }) {
  const [sede, setSede] = useState<SedePublica | undefined>(sedeInicial ?? (sedes.datos?.length === 1 ? sedes.datos[0] : undefined));
  if (!sede) return <Paso titulo="Regalá una gift card" ayuda="Elegí la sede: la gift card vale solo ahí.">
    {sedes.cargando && !sedes.datos ? <p className="cargando" role="status">Cargando…</p>
      : <ul className="opciones">{(sedes.datos ?? []).map(s => <li key={s.id}><button type="button" className="opcion" onClick={() => setSede(s)}><strong>{s.nombre}</strong><span className="flecha" aria-hidden="true">→</span></button></li>)}</ul>}
    <button type="button" className="enlace" onClick={onVolver}>Volver a reservar</button>
  </Paso>;
  return <FormularioRegalo sede={sede} cambiarSede={sedes.datos && sedes.datos.length > 1 ? () => setSede(undefined) : null} onVolver={onVolver} />;
}

function FormularioRegalo({ sede, cambiarSede, onVolver }: { sede: SedePublica; cambiarSede: (() => void) | null; onVolver: () => void }) {
  const servicios = useCarga(s => api.servicios(sede.id, s), [sede.id]);
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [datos, setDatos] = useState({ nombre: "", email: "", para: "", suEmail: "", mensaje: "" });
  const [estado, setEstado] = useState<{ enviando?: boolean; error?: string }>({});
  const lista = servicios.datos ?? [];
  const total = lista.filter(s => elegidos.includes(s.id)).reduce((t, s) => t + Number(s.precio), 0);
  const campo = (k: keyof typeof datos) => ({ value: datos[k], onChange: (e: { target: { value: string } }) => setDatos(d => ({ ...d, [k]: e.target.value })) });
  const alternar = (id: string) => setElegidos(e => (e.includes(id) ? e.filter(x => x !== id) : e.length >= MAX_SERVICIOS ? e : [...e, id]));

  async function pagar(e: FormEvent) {
    e.preventDefault();
    if (!elegidos.length) { setEstado({ error: "Elegí al menos un servicio." }); return; }
    setEstado({ enviando: true });
    try {
      const r = await api.comprarGiftCard(sede.id, { servicioIds: elegidos, comprador: { nombre: datos.nombre.trim(), email: datos.email.trim() }, destinatario: { nombre: datos.para.trim() || null, email: datos.suEmail.trim() || null }, mensaje: datos.mensaje.trim() || null });
      guardarToken(r.token);
      window.location.assign(r.url);
    } catch (err) { setEstado({ error: err instanceof ErrorApi ? err.message : "No pudimos iniciar el pago. Probá de nuevo." }); }
  }

  const categorias = [...new Set(lista.map(s => s.categoria))];
  return <Paso titulo="Regalá una gift card" ayuda={`Regalás servicios en ${sede.nombre}. Vence a los 6 meses y cada servicio se usa una vez.`}>
    {cambiarSede && <p className="aviso">Sede: <strong>{sede.nombre}</strong> · <button type="button" className="enlace" onClick={cambiarSede}>Cambiar</button></p>}
    <form className="datos" onSubmit={pagar} noValidate>
      <fieldset className="preferencia">
        <legend>¿Qué regalás?</legend>
        {servicios.cargando && !servicios.datos ? <p className="cargando" role="status">Cargando…</p>
          : servicios.error ? <p className="error" role="alert">{servicios.error.message}</p>
          : !lista.length ? <p className="vacio">Esta sede todavía no tiene servicios para regalar online.</p>
          : categorias.map(c => <div key={c} className="regalo-grupo">
            <p className="ayuda">{c}</p>
            {lista.filter(s => s.categoria === c).map(s => <label key={s.id} className="check">
              <input type="checkbox" checked={elegidos.includes(s.id)} onChange={() => alternar(s.id)} /><span>{s.nombre} · {dinero(s.precio)}</span>
            </label>)}
          </div>)}
      </fieldset>
      <label>Tu nombre<input required maxLength={80} autoComplete="name" {...campo("nombre")} /></label>
      <label>Tu email<input required type="email" maxLength={254} autoComplete="email" inputMode="email" {...campo("email")} /><small>Si no ponés el email de quien la recibe, el código te llega a vos.</small></label>
      <label>¿Para quién?<input maxLength={80} {...campo("para")} placeholder="Opcional" /></label>
      <label>Su email<input type="email" maxLength={254} inputMode="email" {...campo("suEmail")} placeholder="Opcional: le mandamos el código directo" /></label>
      <label>Mensaje<input maxLength={300} {...campo("mensaje")} placeholder="¡Feliz cumple!" /></label>
      {estado.error && <p className="error" role="alert">{estado.error}</p>}
      <button type="submit" className="principal" disabled={estado.enviando || !elegidos.length}>{estado.enviando ? "Abriendo Mercado Pago…" : elegidos.length ? `Pagar ${dinero(String(total))} con Mercado Pago` : "Elegí qué regalás"}</button>
      <p className="ayuda">El código lo puede usar quien lo tenga. Vale solo en {sede.nombre}.</p>
    </form>
    <button type="button" className="enlace" onClick={onVolver}>Volver a reservar</button>
  </Paso>;
}

/**
 * Vuelta de Mercado Pago (`?giftcard=retorno&payment_id=…`): pide al backend que consulte el pago y espera la
 * acreditación (cada 3 segundos, hasta 2 minutos). El estado sale del backend, nunca de los parámetros.
 */
export function EstadoCompraGiftCard({ onSalir }: { onSalir: () => void }) {
  const [token] = useState(leerToken);
  const [compra, setCompra] = useState<CompraGiftCardEstado | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vueltas, setVueltas] = useState(0);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const pagoId = q.get("payment_id") ?? q.get("collection_id");
    window.history.replaceState(window.history.state, "", window.location.pathname);
    if (token && pagoId && /^\d{1,30}$/.test(pagoId)) api.verificarCompraGiftCard(token, pagoId).catch(() => { /* la notificación de Mercado Pago llega igual */ });
  }, [token]);
  useEffect(() => {
    if (!token || compra?.estado === "PAGADA" || vueltas > MAX_VUELTAS) return;
    const control = new AbortController();
    const id = setTimeout(() => api.compraGiftCard(token, control.signal).then(
      c => { setCompra(c); setVueltas(v => v + 1); },
      e => { if (!control.signal.aborted) setError(e instanceof Error ? e.message : "No pudimos consultar la compra"); },
    ), vueltas ? 3000 : 0);
    return () => { clearTimeout(id); control.abort(); };
  }, [token, vueltas, compra?.estado]);

  const salir = () => { guardarToken(null); onSalir(); };
  if (!token) return <Paso titulo="Tu gift card"><p className="ayuda">No encontramos la compra en este navegador. Si pagaste, el código te llega por email.</p><button type="button" className="principal" onClick={salir}>Ir a reservar</button></Paso>;
  if (error) return <Paso titulo="Tu gift card"><p className="error" role="alert">{error}</p><button type="button" className="secundario" onClick={salir}>Ir a reservar</button></Paso>;
  if (!compra || compra.estado === "PENDIENTE") {
    const agotado = vueltas > MAX_VUELTAS;
    return <Paso titulo={agotado ? "Todavía no se acreditó el pago" : "Confirmando tu pago…"}>
      <p className="ayuda" role="status">{agotado ? `Apenas Mercado Pago lo confirme, mandamos el código a ${compra?.email ?? "tu email"}.` : "Mercado Pago está acreditando el pago. Es cuestión de segundos."}</p>
      {agotado && <button type="button" className="secundario" onClick={salir}>Ir a reservar</button>}
    </Paso>;
  }
  return <Paso titulo="¡Listo! Tu gift card">
    <div className="ticket gift-card-portal">
      <p className="ayuda">{compra.sede}{compra.para ? ` · para ${compra.para}` : ""}</p>
      <p className="gift-card-codigo"><strong>{compra.codigo}</strong></p>
      <p>{compra.servicios.join(" + ")} · {dinero(compra.total)}</p>
      {compra.venceEn && <p className="ayuda">Vale hasta el {fechaLarga(compra.venceEn, "America/Argentina/Buenos_Aires")}, solo en {compra.sede}. Cada servicio se usa una vez.</p>}
    </div>
    <p className="aviso" role="status">También lo mandamos a {compra.email}. Para usarla, reservá un turno y mostrá el código al pagar.</p>
    <button type="button" className="principal" onClick={salir}>Reservar un turno</button>
  </Paso>;
}

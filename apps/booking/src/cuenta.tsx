import { useEffect, useState, type FormEvent } from "react";
import { CamposAlergias } from "./preferencias";
import { plazoCancelacion, validarPerfilCliente, type Alergia, type EstadoReservaPublico, type PerfilCliente, type TurnoCliente } from "@nailnet/contracts/publico";
import { api, useCarga } from "./api";
import { EscribirASede } from "./cancelar";
import { dinero, fechaLarga, hora } from "./formato";
import { ordenSecuencia } from "./navegacion";
import { Foto, Paso } from "./pasos";

/**
 * Cuenta de cliente (doc 33): la clienta entra con un código que recibe por email y ve sus turnos y datos.
 * La sesión se guarda en localStorage (dura 60 días): a diferencia del token de invitado, la idea es que la
 * clienta no tenga que volver a entrar en cada visita. «Salir» la revoca en el servidor.
 */
export type Sesion = { token: string; email: string; expiraEn: string };

const CLAVE = "nailnet.cuenta";
export function leerSesion(): Sesion | null {
  try {
    const s = JSON.parse(localStorage.getItem(CLAVE) ?? "null") as Sesion | null;
    return s?.token && s.email && new Date(s.expiraEn) > new Date() ? s : null;
  } catch { return null; }
}
export function guardarSesion(s: Sesion | null) {
  try { if (s) localStorage.setItem(CLAVE, JSON.stringify(s)); else localStorage.removeItem(CLAVE); }
  catch { /* sin almacenamiento la sesión dura lo que la pestaña */ }
}

const mensaje = (e: unknown) => (e instanceof Error ? e.message : "Error inesperado. Probá de nuevo.");

/** Dos pasos: email → código de 6 números. El código llega por email y vence a los 10 minutos. */
export function Entrar({ onEntrar, titulo = "Entrá a tu cuenta", ayuda = "Te mandamos un código por email, sin contraseñas. Con tu cuenta ves tus turnos y reservás sin volver a cargar tus datos.", emailInicial = "" }: {
  onEntrar: (s: Sesion) => void;
  /** Al reservar se usa con otro texto: validar el email es obligatorio para tomar el turno. */
  titulo?: string; ayuda?: string; emailInicial?: string;
}) {
  const [email, setEmail] = useState(emailInicial);
  const [enviado, setEnviado] = useState<string | null>(null);
  const [codigo, setCodigo] = useState("");
  const [estado, setEstado] = useState<{ enCurso?: boolean; error?: string; aviso?: string }>({});

  async function pedir(e?: FormEvent) {
    e?.preventDefault();
    const destino = enviado ?? email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destino)) { setEstado({ error: "Revisá el email." }); return; }
    setEstado({ enCurso: true });
    try {
      await api.pedirCodigo(destino);
      setEstado({ aviso: enviado ? "Te mandamos un código nuevo. El anterior ya no sirve." : undefined });
      setEnviado(destino); setCodigo("");
    } catch (err) { setEstado({ error: mensaje(err) }); }
  }

  async function verificar(e: FormEvent) {
    e.preventDefault();
    if (!enviado) return;
    if (!/^\d{6}$/.test(codigo)) { setEstado({ error: "El código tiene 6 números." }); return; }
    setEstado({ enCurso: true });
    try {
      const s = await api.entrar(enviado, codigo);
      onEntrar({ token: s.token, expiraEn: s.expiraEn, email: enviado.toLowerCase() });
    } catch (err) { setEstado({ error: mensaje(err) }); }
  }

  if (!enviado) return <Paso titulo={titulo} ayuda={ayuda}>
    <form className="datos" onSubmit={pedir} noValidate>
      <label>Email<input required type="email" maxLength={254} autoComplete="email" inputMode="email" value={email} onChange={e => setEmail(e.target.value)} /></label>
      {estado.error && <p className="error" role="alert">{estado.error}</p>}
      <button type="submit" className="principal" disabled={estado.enCurso}>{estado.enCurso ? "Enviando…" : "Mandame el código"}</button>
    </form>
  </Paso>;

  return <Paso titulo="Revisá tu email" ayuda={`Te mandamos un código de 6 números a ${enviado}. Vence en 10 minutos.`}>
    <form className="datos" onSubmit={verificar} noValidate>
      <label>Código<input className="codigo" required inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={codigo} onChange={e => { setCodigo(e.target.value.replace(/\D/g, "").slice(0, 6)); setEstado({}); }} /></label>
      {estado.aviso && <p className="aviso" role="status">{estado.aviso}</p>}
      {estado.error && <p className="error" role="alert">{estado.error}</p>}
      <button type="submit" className="principal" disabled={estado.enCurso || codigo.length !== 6}>{estado.enCurso ? "Entrando…" : "Entrar"}</button>
    </form>
    <div className="acciones">
      <button type="button" className="enlace" onClick={() => pedir()} disabled={estado.enCurso}>Mandarme otro código</button>
      <button type="button" className="enlace" onClick={() => { setEnviado(null); setEstado({}); }}>Usar otro email</button>
    </div>
  </Paso>;
}

const ESTADO: Record<EstadoReservaPublico, string> = {
  PENDIENTE_PAGO: "Pendiente de seña", PAGO_EN_REVISION: "Pago en revisión", CONFIRMADA: "Confirmado",
  ATENDIDA: "Realizado", AUSENTE: "Ausente", CANCELADA: "Cancelado", EXPIRADA: "Vencido",
};

/** Mis turnos y Mis datos. `onRepetir` arma la reserva con el mismo servicio y profesional; devuelve un aviso si no se puede. */
export function MiCuenta({ sesion, onSalir, onRepetir, onPerfil, onVencida }: {
  sesion: Sesion;
  onSalir: () => void;
  onRepetir: (t: TurnoCliente) => Promise<string | null>;
  onPerfil: (p: PerfilCliente) => void;
  onVencida: () => void;
}) {
  const [pestana, setPestana] = useState<"turnos" | "datos">("turnos");
  return <Paso titulo="Tu cuenta" ayuda={sesion.email}>
    <div className="pestanas" role="tablist" aria-label="Secciones de tu cuenta">
      <button type="button" role="tab" aria-selected={pestana === "turnos"} onClick={() => setPestana("turnos")}>Mis turnos</button>
      <button type="button" role="tab" aria-selected={pestana === "datos"} onClick={() => setPestana("datos")}>Mis datos</button>
    </div>
    {pestana === "turnos" ? <MisTurnos sesion={sesion} onRepetir={onRepetir} onVencida={onVencida} /> : <MisDatos sesion={sesion} onPerfil={onPerfil} onVencida={onVencida} />}
    <div className="acciones"><button type="button" className="secundario" onClick={onSalir}>Salir de la cuenta</button></div>
  </Paso>;
}

/** Sesión vencida o cerrada en otro lado: se avisa a App una sola vez (no durante el render). */
function useVencida(vencida: boolean, onVencida: () => void) {
  useEffect(() => { if (vencida) onVencida(); }, [vencida]);
}

function MisTurnos({ sesion, onRepetir, onVencida }: { sesion: Sesion; onRepetir: (t: TurnoCliente) => Promise<string | null>; onVencida: () => void }) {
  const carga = useCarga(s => api.turnos(sesion.token, s), [sesion.token]);
  const [aviso, setAviso] = useState<string | null>(null);
  useVencida(carga.error?.codigo === "NO_ENCONTRADO", onVencida);
  if (carga.cargando && !carga.datos) return <p className="cargando" role="status">Cargando tus turnos…</p>;
  if (carga.error || !carga.datos) return <div className="error" role="alert"><p>{carga.error?.message}</p><button type="button" className="secundario" onClick={carga.recargar}>Reintentar</button></div>;
  // Con valores por defecto: durante un deploy el portal nuevo puede hablar un rato con la API anterior.
  const { proximos, anteriores, plazoCancelacionMinutos: plazo = 30, saldosAFavor = [] } = carga.datos;
  const repetir = async (t: TurnoCliente) => { setAviso(null); setAviso(await onRepetir(t)); };
  return <>
    {aviso && <p className="aviso" role="status">{aviso}</p>}
    {saldosAFavor.map(s => <p key={s.sede} className="aviso">Tenés {dinero(s.monto)} a favor en Sicurella {s.sede}. Te los descontamos la próxima vez que vengas.</p>)}
    <h3>Próximos</h3>
    {proximos.length ? <ul className="turnos">{proximos.map(t => <li key={t.id}><Turno turno={t} sesion={sesion} plazo={plazo} onCambio={carga.recargar} /></li>)}</ul>
      : <p className="vacio">No tenés turnos reservados.</p>}
    <h3>Anteriores</h3>
    {anteriores.length ? <ul className="turnos">{anteriores.map(t => <li key={t.id}><Turno turno={t} sesion={sesion} plazo={plazo} onRepetir={() => repetir(t)} /></li>)}</ul>
      : <p className="vacio">Acá vas a ver los turnos que ya pasaron.</p>}
  </>;
}

function Turno({ turno: t, sesion, plazo, onCambio, onRepetir }: { turno: TurnoCliente; sesion: Sesion; plazo: number; onCambio?: () => void; onRepetir?: () => Promise<void> }) {
  const [confirmando, setConfirmando] = useState(false);
  const [estado, setEstado] = useState<{ enCurso?: boolean; error?: string }>({});
  const tz = t.sede.timezone;
  const primero = t.items[0]!;
  const proximo = !onRepetir;
  const conSena = Number(t.sena) > 0 && (t.pago === "APROBADO" || t.estado === "CONFIRMADA");
  // Carrito (doc 45): una reserva con varios servicios se ve con su secuencia y se cancela entera.
  const varios = t.items.length > 1;

  async function cancelar() {
    setEstado({ enCurso: true });
    try { await api.cancelarTurno(sesion.token, t.id); onCambio?.(); }
    catch (e) { setEstado({ error: mensaje(e) }); setConfirmando(false); }
  }
  async function repetir() {
    setEstado({ enCurso: true });
    try { await onRepetir?.(); } finally { setEstado({}); }
  }

  return <article className="turno">
    <Foto ruta={primero.imagenUrl} nombre={primero.servicio} className="turno-foto" />
    <div className="turno-cuerpo">
      <span className={`etiqueta-estado estado-${t.estado.toLowerCase()}`}>{ESTADO[t.estado]}</span>
      <strong>{t.items.map(i => i.servicio).join(" + ")}</strong>
      <span className="ticket-cuando">{fechaLarga(primero.inicio, tz)} · {hora(primero.inicio, tz)} h</span>
      {varios
        ? <ol className="secuencia">{ordenSecuencia(t).map(i => <li key={i.n}><strong>{hora(i.inicio, tz)}</strong> {i.servicio} con {i.profesional}{i.aLaVez && " (a la vez)"}</li>)}</ol>
        : <span className="turno-detalle">con {primero.profesional}</span>}
      <span className="turno-detalle">Sicurella {t.sede.nombre}</span>
      {proximo && Number(t.sena) > 0 && <span className="turno-detalle">Seña: {dinero(t.sena)}</span>}
      {estado.error && <p className="error" role="alert">{estado.error}</p>}
      {confirmando ? <div className="confirmar" role="group" aria-label="Confirmar cancelación">
        <p>{varios ? `¿Cancelás la reserva entera? Se cancelan los ${t.items.length} servicios y los horarios quedan libres para otra persona.` : "¿Cancelás este turno? El horario queda libre para otra persona."}{conSena ? " Si pagaste seña, queda a tu favor para la próxima vez que vengas a esta sede." : ""}</p>
        <div className="acciones">
          <button type="button" className="peligro" onClick={cancelar} disabled={estado.enCurso}>{estado.enCurso ? "Cancelando…" : varios ? "Sí, cancelar todo" : "Sí, cancelar"}</button>
          <button type="button" className="secundario" onClick={() => setConfirmando(false)} disabled={estado.enCurso}>No, mantenerlo</button>
        </div>
      </div> : <div className="turno-acciones">
        {t.puedeCancelar && <button type="button" className="secundario" onClick={() => setConfirmando(true)}>{varios ? "Cancelar reserva" : "Cancelar turno"}</button>}
        {proximo && !t.puedeCancelar && t.estado === "CONFIRMADA" && <>
          <small>Se puede cancelar online {plazoCancelacion(plazo)}. Si no podés venir, avisanos.</small>
          <EscribirASede whatsapp={t.sede.whatsapp} sede={t.sede.nombre} texto={`¡Hola! No voy a poder ir a mi turno del ${fechaLarga(primero.inicio, tz)} a las ${hora(primero.inicio, tz)}.`} />
        </>}
        {t.estado === "PENDIENTE_PAGO" && <small>Si la seña no se acredita a tiempo, el horario se libera.</small>}
        {onRepetir && <button type="button" className="secundario" onClick={repetir} disabled={estado.enCurso}>{estado.enCurso ? "Buscando…" : "Reservar de nuevo"}</button>}
      </div>}
    </div>
  </article>;
}

function MisDatos({ sesion, onPerfil, onVencida }: { sesion: Sesion; onPerfil: (p: PerfilCliente) => void; onVencida: () => void }) {
  const carga = useCarga(s => api.perfil(sesion.token, s), [sesion.token]);
  const [form, setForm] = useState<{ nombre: string; apellido: string; telefono: string; alergias: Alergia[]; alergiasDetalle: string } | null>(null);
  const [estado, setEstado] = useState<{ enCurso?: boolean; error?: string; ok?: boolean }>({});
  useVencida(carga.error?.codigo === "NO_ENCONTRADO", onVencida);
  if (carga.cargando && !carga.datos) return <p className="cargando" role="status">Cargando tus datos…</p>;
  if (carga.error || !carga.datos) return <div className="error" role="alert"><p>{carga.error?.message}</p><button type="button" className="secundario" onClick={carga.recargar}>Reintentar</button></div>;
  const p = carga.datos;
  const valores = form ?? { nombre: p.nombre ?? "", apellido: p.apellido ?? "", telefono: p.telefono ?? "", alergias: p.alergias, alergiasDetalle: p.alergiasDetalle ?? "" };
  const campo = (k: "nombre" | "apellido" | "telefono") => ({ value: valores[k], onChange: (e: { target: { value: string } }) => { setForm({ ...valores, [k]: e.target.value }); setEstado({}); } });

  async function guardar(e: FormEvent) {
    e.preventDefault();
    const v = validarPerfilCliente({ nombre: valores.nombre, apellido: valores.apellido || null, telefono: valores.telefono, alergias: valores.alergias, alergiasDetalle: valores.alergiasDetalle || null });
    if (!v.ok) { setEstado({ error: v.mensaje }); return; }
    setEstado({ enCurso: true });
    try { const nuevo = await api.guardarPerfil(sesion.token, v.valor); onPerfil(nuevo); setForm(null); carga.recargar(); setEstado({ ok: true }); }
    catch (err) { setEstado({ error: mensaje(err) }); }
  }

  return <form className="datos" onSubmit={guardar} noValidate>
    <p className="ayuda">{p.nombre ? "Los usamos para tus reservas y para avisarte cambios." : "Completalos una vez y quedan cargados para tus próximas reservas."}</p>
    <label>Nombre<input required maxLength={80} autoComplete="given-name" {...campo("nombre")} /></label>
    <label>Apellido<input maxLength={80} autoComplete="family-name" {...campo("apellido")} /></label>
    <label>Email<input type="email" value={p.email} readOnly /></label>
    <small className="ayuda">El email es tu acceso a la cuenta: no se puede cambiar desde acá.</small>
    <label>Teléfono<input required type="tel" maxLength={30} autoComplete="tel" inputMode="tel" {...campo("telefono")} /></label>
    <CamposAlergias alergias={valores.alergias} detalle={valores.alergiasDetalle} onCambio={(alergias, alergiasDetalle) => { setForm({ ...valores, alergias, alergiasDetalle }); setEstado({}); }} />
    {estado.error && <p className="error" role="alert">{estado.error}</p>}
    {estado.ok && <p className="aviso" role="status">Datos guardados.</p>}
    <button type="submit" className="principal" disabled={estado.enCurso}>{estado.enCurso ? "Guardando…" : "Guardar"}</button>
  </form>;
}

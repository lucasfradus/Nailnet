import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CamposAlergias, CampoConversacion } from "./preferencias";
import { PreguntasServicio, RESPUESTA_VACIA, conRespuestas, reducirFoto, type RespuestaItem } from "./preguntas";
import { validarReservaPublica, type Alergia, type Conversacion, type ProfesionalPublico, type ReservaPublicaRespuesta, type SedePublica, type ServicioPublico, type TurnoPublico } from "@nailnet/contracts/publico";
import { api, ErrorApi, urlImagen, useCarga, type Carga } from "./api";
import { conjuncion, dinero, duracion, fechaEn, fechaLarga, hora, partesDia, sumarDias } from "./formato";
import { itemsDe, type ALaVez, type NombrePaso } from "./navegacion";

/** Días que ofrece el selector. El horizonte real lo aplica el backend por sede: un día fuera de él viene sin turnos. */
const DIAS_VISIBLES = 14;

export function Paso({ titulo, ayuda, children }: { titulo: string; ayuda?: string; children: ReactNode }) {
  const encabezado = useRef<HTMLHeadingElement>(null);
  // Al cambiar de paso se vuelve arriba (barra y resumen a la vista) y el foco va al título para lectores de pantalla y teclado.
  useEffect(() => { window.scrollTo(0, 0); encabezado.current?.focus({ preventScroll: true }); }, [titulo]);
  return <section className="paso"><h2 tabIndex={-1} ref={encabezado}>{titulo}</h2>{ayuda && <p className="ayuda">{ayuda}</p>}{children}</section>;
}

/** Estados de carga y error comunes; `vacio` se muestra si la lista llegó sin elementos. */
function Cargado<T>({ carga, vacio, children }: { carga: Carga<T[]>; vacio: string; children: (datos: T[]) => ReactNode }) {
  if (carga.cargando) return <p className="cargando" role="status">Cargando…</p>;
  if (carga.error) return <div className="error" role="alert"><p>{carga.error.message}</p><button type="button" className="secundario" onClick={carga.recargar}>Reintentar</button></div>;
  if (!carga.datos?.length) return <p className="vacio">{vacio}</p>;
  return <>{children(carga.datos)}</>;
}

/**
 * Imagen del catálogo con reemplazo si no hay o no carga: un fondo con la inicial, para que la grilla
 * no quede con huecos. Decorativa (alt vacío): el nombre siempre está escrito al lado.
 */
export function Foto({ ruta, nombre, className }: { ruta: string | null; nombre: string; className: string }) {
  const [fallo, setFallo] = useState(false);
  // Avatares chicos a 96 px; tarjetas de servicio a 640 (dos columnas en escritorio, pantallas densas); el resto a 320.
  const clases = className.split(" ");
  const src = urlImagen(ruta, clases.includes("avatar") && !clases.includes("grande") ? 96 : clases.includes("servicio-foto") ? 640 : 320);
  if (!src || fallo) return <span className={`${className} sin-foto`} aria-hidden="true">{nombre.trim()[0]?.toUpperCase()}</span>;
  return <img src={src} alt="" className={className} loading="lazy" decoding="async" onError={() => setFallo(true)} />;
}

/** Marca la opción elegida antes, para que al volver a un paso se vea qué se había elegido. */
const marcada = (si: boolean) => (si ? "true" : undefined);

/** Con una sola sede la elige App: mientras tanto no se muestra la pregunta, para que no aparezca y desaparezca. */
export function PasoSede({ carga, elegida, aviso, onElegir }: { carga: Carga<SedePublica[]>; elegida?: string; aviso?: string | null; onElegir: (sede: SedePublica) => void }) {
  if ((carga.cargando && !carga.datos) || carga.datos?.length === 1) return <p className="cargando" role="status">Cargando…</p>;
  return <Paso titulo="¿En qué sede?">
    {aviso && <p className="aviso" role="status">{aviso}</p>}
    <Cargado carga={carga} vacio="Por ahora no hay sedes con reservas online.">
      {lista => <ul className="opciones">{lista.map(s => <li key={s.id}><button type="button" className="opcion" aria-current={marcada(s.id === elegida)} onClick={() => onElegir(s)}><strong>{s.nombre}</strong><span className="flecha" aria-hidden="true">→</span></button></li>)}</ul>}
    </Cargado>
  </Paso>;
}

export function PasoServicio({ sede, elegido, onElegir }: { sede: SedePublica; elegido?: string; onElegir: (servicio: ServicioPublico) => void }) {
  const carga = useCarga(s => api.servicios(sede.id, s), [sede.id]);
  return <Paso titulo="Elegí el servicio" ayuda="La seña se descuenta del precio y se abona al reservar.">
    <Cargado carga={carga} vacio="Esta sede todavía no tiene servicios para reservar online.">
      {lista => { const abierta = lista.find(s => s.id === elegido)?.categoria; return [...new Set(lista.map(s => s.categoria))].map(categoria => { const deCategoria = lista.filter(s => s.categoria === categoria); return <details key={categoria} className="categoria" open={categoria === abierta}>
        {/* Desplegable por categoría: todas cerradas al entrar; si se vuelve con un servicio ya elegido, abierta la suya. `open` se lee solo al montar. */}
        <summary><span>{categoria}</span><small>{deCategoria.length} {deCategoria.length === 1 ? "servicio" : "servicios"}</small></summary>
        <ul className="servicios">{deCategoria.map(s => <li key={s.id}>
          <button type="button" className="servicio" aria-current={marcada(s.id === elegido)} onClick={() => onElegir(s)}>
            <Foto ruta={s.imagenUrl} nombre={s.nombre} className="servicio-foto" />
            <span className="servicio-cuerpo">
              <strong>{s.nombre}</strong>
              {s.descripcion && <span className="servicio-descripcion">{s.descripcion}</span>}
              <span className="servicio-datos"><span>{duracion(s.duracionMinutos)}</span><span className="precio">{dinero(s.precio)}</span></span>
              {(s.preciosMedio ?? []).map(p => <span key={p.precio} className="precio-medio">{dinero(p.precio)} con {conjuncion(p.medios)}</span>)}
              <small>Seña {dinero(s.sena)}</small>
            </span>
          </button>
        </li>)}</ul>
      </details>; }); }}
    </Cargado>
  </Paso>;
}

/**
 * Servicios a la vez (reunión con Sicurella, 2026-12-02): si el servicio tiene pares en el catálogo, se ofrece
 * sumar uno, con otra profesional al mismo tiempo. Con uno sumado se elige profesional para cada servicio
 * (o «cualquiera») y se sigue con «Continuar»; sin sumar, elegir la profesional avanza como siempre.
 */
export function PasoProfesional({ sede, servicio, elegido, aLaVez, onElegir }: {
  sede: SedePublica; servicio: ServicioPublico; elegido: ProfesionalPublico | null | undefined; aLaVez: ALaVez | null | undefined;
  onElegir: (profesional: ProfesionalPublico | null, aLaVez: ALaVez | null) => void;
}) {
  const carga = useCarga(s => api.profesionales(sede.id, servicio.id, s), [sede.id, servicio.id]);
  const combinables = useCarga(s => servicio.simultaneos?.length ? api.servicios(sede.id, s).then(l => l.filter(x => servicio.simultaneos.includes(x.id))) : Promise.resolve([]), [sede.id, servicio.id]);
  const [extra, setExtra] = useState<ServicioPublico | null>(aLaVez?.servicio ?? null);
  const delExtra = useCarga(s => (extra ? api.profesionales(sede.id, extra.id, s) : Promise.resolve([])), [sede.id, extra?.id]);
  const [p1, setP1] = useState<ProfesionalPublico | null>(elegido ?? null);
  const [p2, setP2] = useState<ProfesionalPublico | null>(aLaVez?.profesional ?? null);
  return <Paso titulo="¿Con quién?" ayuda={extra ? "Elegí quién te atiende en cada servicio, o dejá «cualquiera» para ver más horarios." : "Si te da lo mismo, te mostramos todos los horarios disponibles."}>
    {!!combinables.datos?.length && <fieldset className="preferencia a-la-vez">
      <legend>¿Sumás algo a la vez?</legend>
      <p className="ayuda">Con otra profesional, al mismo tiempo: arrancan juntas y terminás antes.</p>
      <div className="chips">
        <button type="button" className="chip" aria-pressed={!extra} onClick={() => setExtra(null)}>Solo {servicio.nombre}</button>
        {combinables.datos.map(s => <button type="button" key={s.id} className="chip" aria-pressed={extra?.id === s.id} onClick={() => { setExtra(s); setP2(null); }}>+ {s.nombre} · {dinero(s.precio)}</button>)}
      </div>
    </fieldset>}
    {extra ? <>
      <ElegirProfesional servicio={servicio} carga={carga} elegido={p1} ocupado={p2} onElegir={setP1} />
      <ElegirProfesional servicio={extra} carga={delExtra} elegido={p2} ocupado={p1} onElegir={setP2} />
      <button type="button" className="principal" onClick={() => onElegir(p1, { servicio: extra, profesional: p2 })}>Continuar</button>
    </> : <Cargado carga={carga} vacio="No hay profesionales disponibles para este servicio en esta sede.">
      {lista => <ul className="profesionales">
        <li><button type="button" className="profesional cualquiera" aria-current={marcada(elegido === null)} onClick={() => onElegir(null, null)}>
          <span className="grupo-fotos" aria-hidden="true">{lista.slice(0, 3).map(p => <Foto key={p.id} ruta={p.fotoUrl} nombre={p.nombre} className="avatar" />)}</span>
          <span><strong>Cualquier profesional</strong><small>Más horarios disponibles</small></span>
        </button></li>
        {lista.map(p => <li key={p.id}><button type="button" className="profesional" aria-current={marcada(p.id === elegido?.id)} onClick={() => onElegir(p, null)}>
          <Foto ruta={p.fotoUrl} nombre={p.nombre} className="avatar grande" />
          <strong>{p.nombre}</strong>
        </button></li>)}
      </ul>}
    </Cargado>}
  </Paso>;
}

/** Profesional para uno de los servicios a la vez. La que ya hace el otro servicio no puede hacer los dos. */
function ElegirProfesional({ servicio, carga, elegido, ocupado, onElegir }: {
  servicio: ServicioPublico; carga: Carga<ProfesionalPublico[]>; elegido: ProfesionalPublico | null; ocupado: ProfesionalPublico | null; onElegir: (p: ProfesionalPublico | null) => void;
}) {
  return <fieldset className="preferencia">
    <legend>Para {servicio.nombre}</legend>
    <Cargado carga={carga} vacio="No hay profesionales para este servicio en esta sede.">
      {lista => <div className="opciones-conversacion" role="radiogroup">
        <label className="check"><input type="radio" name={`pro-${servicio.id}`} checked={elegido === null} onChange={() => onElegir(null)} /><span>Cualquier profesional</span></label>
        {lista.map(p => <label key={p.id} className="check">
          <input type="radio" name={`pro-${servicio.id}`} checked={elegido?.id === p.id} disabled={ocupado?.id === p.id} onChange={() => onElegir(p)} />
          <span>{p.nombre}{ocupado?.id === p.id ? " (ya te atiende en el otro servicio)" : ""}</span>
        </label>)}
      </div>}
    </Cargado>
  </fieldset>;
}

/**
 * Busca, día por día dentro de la tira, el próximo con turnos después de `desde`. Un pedido por día y se corta
 * en el primero que tenga: lo habitual es encontrarlo en uno o dos. `undefined` mientras busca; `null` si no hay.
 */
function useProximoConTurnos(buscar: boolean, dias: string[], desde: string, consultar: (fecha: string, signal: AbortSignal) => Promise<TurnoPublico[]>) {
  const [resultado, setResultado] = useState<{ desde: string; fecha: string | null } | null>(null);
  useEffect(() => {
    if (!buscar) return;
    const control = new AbortController();
    (async () => {
      for (const d of dias.slice(dias.indexOf(desde) + 1)) {
        if ((await consultar(d, control.signal)).length) return d;
      }
      return null;
    })().then(fecha => setResultado({ desde, fecha }), () => { if (!control.signal.aborted) setResultado({ desde, fecha: null }); });
    return () => control.abort();
    // `dias` y `consultar` se derivan de `desde` y del recorrido; cambian en cada render.
  }, [buscar, desde]);
  return buscar && resultado?.desde === desde ? resultado.fecha : undefined;
}

export function PasoHorario({ sede, servicio, profesional, aLaVez, fecha, fechaElegida, elegido, aviso, onFecha, onElegir }: {
  sede: SedePublica; servicio: ServicioPublico; profesional: ProfesionalPublico | null; aLaVez: ALaVez | null | undefined; fecha: string;
  /** false si `fecha` es la de hoy por defecto: si no tiene turnos, se salta solo al próximo día que tenga. */
  fechaElegida: boolean;
  elegido?: TurnoPublico; aviso: string | null;
  onFecha: (fecha: string) => void; onElegir: (turno: TurnoPublico) => void;
}) {
  const hoy = fechaEn(sede.timezone);
  const dias = Array.from({ length: DIAS_VISIBLES }, (_, i) => sumarDias(hoy, i));
  // El día elegido queda a la vista en la tira aunque esté lejos (al volver a este paso, por ejemplo).
  const tira = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = tira.current, dia = t?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (t && dia) t.scrollLeft = dia.offsetLeft - (t.clientWidth - dia.offsetWidth) / 2;
  }, [fecha]);
  const desplazar = (sentido: 1 | -1) => tira.current?.scrollBy({ left: sentido * tira.current.clientWidth * 0.8 });
  // Con un servicio a la vez, los horarios son los que tienen a las dos profesionales libres al mismo tiempo.
  const items = itemsDe(servicio, profesional, aLaVez);
  const carga = useCarga(s => api.disponibilidad(sede.id, fecha, items, s), [sede.id, servicio.id, profesional?.id, aLaVez?.servicio.id, aLaVez?.profesional?.id, fecha]);

  const vacio = !carga.cargando && !carga.error && carga.datos?.length === 0;
  const [pedido, setPedido] = useState<string | null>(null);
  const buscando = vacio && (!fechaElegida || pedido === fecha);
  const proximo = useProximoConTurnos(buscando, dias, fecha, (d, s) => api.disponibilidad(sede.id, d, items, s));
  // La búsqueda automática (sin día elegido) salta directo; la pedida también.
  useEffect(() => { if (proximo) onFecha(proximo); }, [proximo]);

  return <Paso titulo="Elegí día y horario">
    {aviso && <p className="error" role="alert">{aviso}</p>}
    <div className="tira">
      <button type="button" className="desplazar" aria-label="Días anteriores" onClick={() => desplazar(-1)}>‹</button>
      <div className="dias" role="group" aria-label="Día" ref={tira}>
        {dias.map(d => { const p = partesDia(d); return <button type="button" key={d} className="dia" aria-pressed={d === fecha} onClick={() => onFecha(d)}><small>{p.semana}</small><strong>{p.numero}</strong><small>{p.mes}</small></button>; })}
      </div>
      <button type="button" className="desplazar" aria-label="Días siguientes" onClick={() => desplazar(1)}>›</button>
    </div>
    {vacio
      ? buscando && proximo !== null ? <p className="cargando" role="status">Buscando el próximo día con turnos…</p>
        : <div className="vacio">
          <p>{buscando ? "No encontramos turnos libres en los próximos días. Probá con otro profesional o consultá en la sede." : "No quedan horarios este día."}</p>
          {!buscando && fecha !== dias.at(-1) && <button type="button" className="secundario" onClick={() => setPedido(fecha)}>Ver el próximo día con turnos</button>}
        </div>
      : <Cargado carga={carga} vacio="">
        {turnos => <ul className="horarios" aria-label={`Horarios del ${partesDia(fecha).semana} ${partesDia(fecha).numero}`}>
          {turnos.map(t => <li key={t.inicio}><button type="button" className="horario" aria-current={marcada(t.inicio === elegido?.inicio)} onClick={() => onElegir(t)}>{hora(t.inicio, sede.timezone)}</button></li>)}
        </ul>}
      </Cargado>}
  </Paso>;
}

/** Datos de la clienta para reservar; las alergias se precargan de la ficha y vuelven a ella al reservar. */
export type Contacto = { nombre: string; apellido: string; email: string; telefono: string; alergias: Alergia[]; alergiasDetalle: string };

/**
 * Datos del invitado y envío. La Idempotency-Key se conserva mientras el contenido no cambie: reintentar
 * tras un corte de red no duplica la reserva. Si el contenido cambia, es un intento nuevo con otra clave.
 */
export function PasoDatos({ sede, servicio, profesional, aLaVez, turno, contacto, onContacto, onReservada, onNoDisponible, sesion, onVerificar }: {
  sede: SedePublica; servicio: ServicioPublico; profesional: ProfesionalPublico | null; aLaVez: ALaVez | null | undefined; turno: TurnoPublico;
  contacto: Contacto; onContacto: (c: Contacto) => void;
  /**
   * Cuenta de cliente (doc 33): con sesión, el email queda fijo (es el verificado) y la reserva actualiza su ficha.
   * Si el portal ofrece la cuenta, este paso solo se muestra con sesión: el email se valida antes de retener el turno.
   */
  sesion?: { token: string; email: string } | null;
  /** El backend pidió el email verificado (la sesión venció mientras completaba): volver a validar. */
  onVerificar: () => void;
  onReservada: (r: ReservaPublicaRespuesta) => void; onNoDisponible: (mensaje: string) => void;
}) {
  const terminos = useCarga(s => api.terminos(s), []);
  const [conversacion, setConversacion] = useState<Conversacion | null>(null);
  // Respuestas a las preguntas de cada servicio, por posición en el pedido (doc 40).
  const servicios = [servicio, ...(aLaVez ? [aLaVez.servicio] : [])];
  const [respuestas, setRespuestas] = useState<RespuestaItem[]>(servicios.map(() => RESPUESTA_VACIA));
  const responder = (n: number, v: RespuestaItem) => setRespuestas(rs => rs.map((r, i) => (i === n ? v : r)));
  // Reservado, pero alguna foto no subió: se avisa antes de seguir (el turno no depende de la foto).
  const [sinFoto, setSinFoto] = useState<{ reserva: ReservaPublicaRespuesta; mensaje: string } | null>(null);
  const [acepta, setAcepta] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intento = useRef<{ cuerpo: string; clave: string } | null>(null);
  const campo = (k: "nombre" | "apellido" | "email" | "telefono") => ({ value: contacto[k], onChange: (e: { target: { value: string } }) => onContacto({ ...contacto, [k]: e.target.value }) });

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    // Con «cualquiera» no se fija el profesional: el backend vuelve a asignar uno libre al tomar el turno.
    const validacion = validarReservaPublica({
      sedeId: sede.id, fecha: fechaEn(sede.timezone, turno.inicio), inicio: turno.inicio,
      items: itemsDe(servicio, profesional, aLaVez).map((i, n) => {
        const r = respuestas[n];
        return conRespuestas(r) ? { ...i, respuestas: { presion: r.presion, ocasion: r.ocasion, ocasionDetalle: r.ocasionDetalle } } : i;
      }),
      cliente: { nombre: contacto.nombre, apellido: contacto.apellido || null, email: sesion?.email ?? contacto.email, telefono: contacto.telefono },
      preferencias: { conversacion, alergias: contacto.alergias, alergiasDetalle: contacto.alergiasDetalle || null },
      aceptaTerminos: acepta,
    });
    if (!validacion.ok) { setError(validacion.mensaje); return; }
    const cuerpo = JSON.stringify(validacion.valor);
    if (intento.current?.cuerpo !== cuerpo) intento.current = { cuerpo, clave: crypto.randomUUID() };
    setEnviando(true); setError(null);
    try {
      const reserva = await api.reservar(validacion.valor, intento.current.clave, sesion?.token);
      // Fotos de referencia, con el token de la reserva recién creada. Si alguna falla, el turno ya está tomado.
      const fallas: string[] = [];
      for (const [n, s] of servicios.entries()) {
        const foto = respuestas[n]?.foto;
        if (!foto || !s.preguntas?.includes("FOTO_REFERENCIA")) continue;
        try { await api.subirFoto(reserva.token, n, await reducirFoto(foto)); }
        catch (err) { fallas.push(err instanceof ErrorApi ? err.message : "Error inesperado"); }
      }
      if (fallas.length) { setSinFoto({ reserva, mensaje: fallas[0]! }); return; }
      onReservada(reserva);
    } catch (err) {
      const e = err instanceof ErrorApi ? err : new ErrorApi(0, "INTERNO", "Error inesperado. Probá de nuevo.");
      if (e.codigo === "NO_DISPONIBLE") { onNoDisponible("Ese horario se acaba de ocupar. Elegí otro, por favor."); return; }
      // No consume la clave: después de validar, el mismo intento sigue sirviendo.
      if (e.codigo === "EMAIL_NO_VERIFICADO") { onVerificar(); return; }
      // 429 y errores internos liberan la clave en el backend; 422 queda recordado: el próximo intento usa otra.
      if (e.codigo === "INVALIDO") intento.current = null;
      setError(e.codigo === "CONFLICTO_IDEMPOTENCIA" ? "Ya estamos procesando tu reserva. Esperá unos segundos y probá de nuevo." : e.message);
    } finally { setEnviando(false); }
  }

  if (sinFoto) return <Paso titulo="Tu turno quedó reservado">
    <p className="aviso" role="status">No pudimos subir la foto de referencia: {sinFoto.mensaje} Podés mostrarla el día del turno.</p>
    <button type="button" className="principal" onClick={() => onReservada(sinFoto.reserva)}>Continuar</button>
  </Paso>;

  return <Paso titulo="Tus datos" ayuda="Los usamos solo para gestionar el turno y avisarte cambios.">
    <form className="datos" onSubmit={enviar} noValidate>
      <label>Nombre<input required maxLength={80} autoComplete="given-name" {...campo("nombre")} /></label>
      <label>Apellido<input maxLength={80} autoComplete="family-name" {...campo("apellido")} /></label>
      {sesion
        ? <label>Email<input type="email" value={sesion.email} readOnly /><small>Es el email de tu cuenta.</small></label>
        : <label>Email<input required type="email" maxLength={254} autoComplete="email" inputMode="email" {...campo("email")} /></label>}
      <label>Teléfono<input required type="tel" maxLength={30} autoComplete="tel" inputMode="tel" {...campo("telefono")} /></label>
      {servicios.map((s, n) => <PreguntasServicio key={`${n}-${s.id}`} servicio={s} valor={respuestas[n] ?? RESPUESTA_VACIA} onCambio={v => responder(n, v)} />)}
      <CampoConversacion valor={conversacion} onCambio={setConversacion} />
      <CamposAlergias alergias={contacto.alergias} detalle={contacto.alergiasDetalle} onCambio={(alergias, alergiasDetalle) => onContacto({ ...contacto, alergias, alergiasDetalle })} />
      {terminos.error && <p className="error" role="alert">No pudimos cargar los términos. <button type="button" className="enlace" onClick={terminos.recargar}>Reintentar</button></p>}
      {terminos.datos?.map(t => <details key={t.clave} className="terminos"><summary>{t.titulo}</summary><p>{t.texto}</p></details>)}
      <label className="check"><input type="checkbox" checked={acepta} onChange={e => setAcepta(e.target.checked)} disabled={!terminos.datos} />
        <span>Leí y acepto {terminos.datos?.length ? "los términos de la reserva" : "las condiciones de la reserva"}.</span></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="principal" disabled={enviando || !terminos.datos}>{enviando ? "Reservando…" : `Reservar · seña ${dinero(String(Number(servicio.sena) + Number(aLaVez?.servicio.sena ?? 0)))}`}</button>
    </form>
  </Paso>;
}

type Cambiable = Exclude<NombrePaso, "datos">;

/** Lo elegido hasta ahora; cada dato lleva a su paso para cambiarlo sin retroceder de a uno. */
export function Resumen({ sede, servicio, profesional, aLaVez, turno, cambiarSede, onCambiar }: {
  sede?: SedePublica; servicio?: ServicioPublico; profesional?: ProfesionalPublico | null; aLaVez?: ALaVez | null; turno?: TurnoPublico;
  cambiarSede: boolean; onCambiar: (paso: Cambiable) => void;
}) {
  if (!sede) return null;
  const dato = (paso: Cambiable, etiqueta: string, valor: ReactNode, cambiable = true) => <div>
    <dt>{etiqueta}</dt>
    <dd><span className="con-avatar">{valor}</span>{cambiable && <button type="button" className="enlace cambiar" aria-label={`Cambiar ${etiqueta.toLowerCase()}`} onClick={() => onCambiar(paso)}>Cambiar</button>}</dd>
  </div>;
  return <div className={servicio ? "resumen con-foto" : "resumen"}>
    {servicio && <Foto ruta={servicio.imagenUrl} nombre={servicio.nombre} className="resumen-foto" />}
    <dl>
      {dato("sede", "Sede", sede.nombre, cambiarSede)}
      {servicio && dato("servicio", "Servicio", `${servicio.nombre} · ${dinero(servicio.precio)}${(servicio.preciosMedio ?? []).map(p => ` (${dinero(p.precio)} con ${conjuncion(p.medios)})`).join("")}`)}
      {aLaVez && dato("profesional", "A la vez", `${aLaVez.servicio.nombre} · ${dinero(aLaVez.servicio.precio)}`)}
      {profesional !== undefined && dato("profesional", "Profesional", aLaVez
        ? `${profesional?.nombre ?? "Cualquiera"} y ${aLaVez.profesional?.nombre ?? "cualquiera"}`
        : <>{profesional && <Foto ruta={profesional.fotoUrl} nombre={profesional.nombre} className="avatar mini" />}{profesional?.nombre ?? "Cualquiera"}</>)}
      {turno && dato("horario", "Turno", `${fechaLarga(turno.inicio, sede.timezone)}, ${hora(turno.inicio, sede.timezone)} h`)}
    </dl>
  </div>;
}

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CamposAlergias, CampoConversacion } from "./preferencias";
import { Pin } from "./pin";
import { PreguntasServicio, RESPUESTA_VACIA, conRespuestas, reducirFoto, type RespuestaItem } from "./preguntas";
import { MAXIMO_SERVICIOS_RESERVA, validarReservaPublica, type Alergia, type Conversacion, type PackPublico, type ProfesionalPublico, type ReservaPublicaRespuesta, type SedePublica, type ServicioPublico, type TurnoPublico } from "@nailnet/contracts/publico";
import { api, ErrorApi, urlImagen, useCarga, type Carga } from "./api";
import { origenGuardado } from "./origen";
import { medicionMeta } from "./pixel";
import { conjuncion, dinero, duracion, fechaEn, fechaLarga, hora, partesDia, sumarDias } from "./formato";
import { buscarServicios, conFiltro, conjuncionY, filtrosRapidos, itemsDe, mejorPrecio, ordenSecuencia, packDe, precioTotal, senaTotal, terminosVisibles, type ItemCarrito, type NombrePaso } from "./navegacion";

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
  // Avatares chicos y la miniatura del resumen a 96 px; el resto (filas de servicio de 64 px, en pantallas densas) a 320.
  const clases = className.split(" ");
  const chica = (clases.includes("avatar") && !clases.includes("grande")) || clases.includes("resumen-foto");
  const src = urlImagen(ruta, chica ? 96 : 320);
  if (!src || fallo) return <span className={`${className} sin-foto`} aria-hidden="true">{nombre.trim()[0]?.toUpperCase()}</span>;
  return <img src={src} alt="" className={className} loading="lazy" decoding="async" onError={() => setFallo(true)} />;
}

/** Marca la opción elegida antes, para que al volver a un paso se vea qué se había elegido. */
const marcada = (si: boolean) => (si ? "true" : undefined);

/** Dirección del local, si está cargada. */
export const DireccionSede = ({ sede }: { sede: SedePublica }) => (sede.direccion ? <p className="direccion-sede"><Pin />{sede.direccion}</p> : null);

/** Con una sola sede la elige App: mientras tanto no se muestra la pregunta, para que no aparezca y desaparezca. */
export function PasoSede({ carga, elegida, conServicios, aviso, onElegir }: { carga: Carga<SedePublica[]>; elegida?: string; /** Ya hay servicios elegidos: otra sede los descarta. */ conServicios: boolean; aviso?: string | null; onElegir: (sede: SedePublica) => void }) {
  if ((carga.cargando && !carga.datos) || carga.datos?.length === 1) return <p className="cargando" role="status">Cargando…</p>;
  return <Paso titulo="¿En qué sede?" ayuda={conServicios ? "Si cambiás de sede vas a elegir de nuevo los servicios: los precios, las profesionales y los horarios son de cada una." : undefined}>
    {aviso && <p className="aviso" role="status">{aviso}</p>}
    <Cargado carga={carga} vacio="Por ahora no hay sedes con reservas online.">
      {lista => <ul className="opciones">{lista.map(s => <li key={s.id}><button type="button" className="opcion" aria-current={marcada(s.id === elegida)} onClick={() => onElegir(s)}><span><strong>{s.nombre}</strong>{s.direccion && <small>{s.direccion}</small>}</span><span className="flecha" aria-hidden="true">→</span></button></li>)}</ul>}
    </Cargado>
  </Paso>;
}

/**
 * Servicios de la reserva (doc 45). Tocar un servicio lo suma a la reserva y sigue a elegir profesional, así que
 * reservar uno solo es igual que antes. Para sumar otro se vuelve acá (desde «¿Sumás algo más?» o «atrás»): la
 * reserva se ve arriba, con lo ya elegido y la opción de quitarlo. El buscador filtra por nombre, categoría y
 * descripción, sin importar tildes.
 */
export function PasoServicio({ sede, items, onElegir, onPack, onQuitar, onContinuar }: {
  sede: SedePublica; items: ItemCarrito[];
  onElegir: (servicio: ServicioPublico) => void; onPack: (pack: PackPublico, servicio: ServicioPublico) => void; onQuitar: (servicioId: string) => void; onContinuar: () => void;
}) {
  const carga = useCarga(s => api.servicios(sede.id, s), [sede.id]);
  const packs = useCarga(s => api.packs(sede.id, s), [sede.id]);
  const packElegido = packDe(items);
  const [consulta, setConsulta] = useState("");
  // Filtro rápido elegido en cada categoría larga (null: todos).
  const [filtros, setFiltros] = useState<Record<string, string | null>>({});
  const elegidos = new Set(items.filter(i => !i.pack).map(i => i.servicio.id));
  const lleno = items.length >= MAXIMO_SERVICIOS_RESERVA;
  /**
   * Fila compacta: foto chica, nombre y duración, y a la derecha el precio más bajo (el del medio con descuento, si
   * lo hay). La seña se nombra solo si el servicio la pide: con seña cero no hay nada que avisar.
   */
  const tarjeta = (s: ServicioPublico) => {
    const mejor = mejorPrecio(s);
    return <li key={s.id}>
      <button type="button" className="servicio" aria-current={marcada(elegidos.has(s.id))} disabled={lleno && !elegidos.has(s.id)} onClick={() => onElegir(s)}>
        <Foto ruta={s.imagenUrl} nombre={s.nombre} className="servicio-foto" />
        <span className="servicio-cuerpo">
          <strong>{s.nombre}</strong>
          {elegidos.has(s.id) && <span className="en-reserva">✓ En tu reserva</span>}
          {s.descripcion && <span className="servicio-descripcion">{s.descripcion}</span>}
          <span className="servicio-datos">{duracion(s.duracionMinutos)}{mejor && <> · {dinero(s.precio)}</>}{Number(s.sena) > 0 && <> · Seña {dinero(s.sena)}</>}</span>
        </span>
        <span className="servicio-precio">
          <strong className="precio">{dinero(mejor?.precio ?? s.precio)}</strong>
          {mejor && <small>{conjuncion(mejor.medios).toLowerCase()}</small>}
        </span>
      </button>
    </li>;
  };
  /** Pack de sesiones (doc 69): se reserva el primer turno y se paga completo en el local. */
  const tarjetaPack = (p: PackPublico, s: ServicioPublico) => {
    const mejor = mejorPrecio({ ...s, precio: p.precio, preciosMedio: p.preciosMedio });
    return <li key={p.id}>
      <button type="button" className="servicio" aria-current={marcada(packElegido?.id === p.id)} onClick={() => onPack(p, s)}>
        <Foto ruta={s.imagenUrl} nombre={p.nombre} className="servicio-foto" />
        <span className="servicio-cuerpo">
          <strong>{p.nombre}</strong>
          <span className="servicio-datos">{p.total} sesiones de {s.nombre}, para usar en {p.vigenciaDias} días{mejor && <> · {dinero(p.precio)}</>}</span>
        </span>
        <span className="servicio-precio">
          <strong className="precio">{dinero(mejor?.precio ?? p.precio)}</strong>
          {mejor && <small>{conjuncion(mejor.medios).toLowerCase()}</small>}
        </span>
      </button>
    </li>;
  };
  // La explicación de la seña solo si algún servicio de la sede la pide.
  const conSena = (carga.datos ?? []).filter(s => Number(s.sena) > 0).length;
  const ayudaSena = !conSena ? undefined : conSena === carga.datos?.length
    ? "La seña se descuenta del precio y se abona al reservar."
    : "Los servicios con seña la indican: se descuenta del precio y se abona al reservar.";
  return <Paso titulo={packElegido ? "Cambiá lo que elegiste" : items.length ? "Sumá otro servicio" : "Elegí el servicio"}
    ayuda={packElegido ? "El primer turno de un pack va solo: si tocás otro servicio, lo reemplaza." : items.length ? `Tocá otro servicio para sumarlo a la misma reserva (hasta ${MAXIMO_SERVICIOS_RESERVA}).` : ayudaSena}>
    {items.length > 0 && <Carrito items={items} lleno={lleno} onQuitar={onQuitar} onContinuar={onContinuar} />}
    <Cargado carga={carga} vacio="Esta sede todavía no tiene servicios para reservar online.">
      {lista => {
        const encontrados = buscarServicios(lista, consulta);
        const ofrecidos = (packs.datos ?? []).flatMap(p => { const s = lista.find(x => x.id === p.servicioId); return s ? [[p, s] as const] : []; });
        const abierta = lista.find(s => s.id === items.at(-1)?.servicio.id)?.categoria;
        return <>
          <label className="buscador">
            <span className="visualmente-oculto">Buscar servicio</span>
            <input type="search" value={consulta} onChange={e => setConsulta(e.target.value)} placeholder="Buscá un servicio: semipermanente, pies, cejas…" autoComplete="off" enterKeyHint="search" />
          </label>
          {consulta.trim()
            ? encontrados.length
              ? <ul className="servicios" aria-label="Resultados de la búsqueda">{encontrados.map(tarjeta)}</ul>
              : <p className="vacio">No encontramos «{consulta.trim()}». Probá con otra palabra o mirá las categorías.</p>
            : [...new Set(lista.map(s => s.categoria))].map(categoria => {
              const deCategoria = lista.filter(s => s.categoria === categoria);
              const opciones = filtrosRapidos(deCategoria);
              const filtro = opciones.find(f => f === filtros[categoria]) ?? null;
              const elegir = (f: string | null) => setFiltros(fs => ({ ...fs, [categoria]: f }));
              return <details key={categoria} className="categoria" open={categoria === abierta}>
                {/* Desplegable por categoría: todas cerradas al entrar; si se vuelve con servicios elegidos, abierta la del último. `open` se lee solo al montar. */}
                <summary><span>{categoria}</span><small>{deCategoria.length} {deCategoria.length === 1 ? "servicio" : "servicios"}</small></summary>
                {opciones.length > 0 && <div className="chips filtros" role="group" aria-label={`Filtrar ${categoria}`}>
                  <button type="button" className="chip" aria-pressed={filtro === null} onClick={() => elegir(null)}>Todos</button>
                  {opciones.map(f => <button type="button" key={f} className="chip" aria-pressed={filtro === f} onClick={() => elegir(filtro === f ? null : f)}>{f}</button>)}
                </div>}
                <ul className="servicios">{(filtro ? conFiltro(deCategoria, filtro) : deCategoria).map(tarjeta)}</ul>
              </details>;
            })}
          {!consulta.trim() && ofrecidos.length > 0 && <details className="categoria" open={!!packElegido}>
            <summary><span>Packs</span><small>{ofrecidos.length} {ofrecidos.length === 1 ? "pack" : "packs"}</small></summary>
            <p className="ayuda">Reservás el primer turno, sin seña, y pagás el pack completo ese día en el local. Los demás turnos los coordinás con la sede. Los días para usarlo corren desde el primer turno.</p>
            <ul className="servicios">{ofrecidos.map(([p, s]) => tarjetaPack(p, s))}</ul>
          </details>}
        </>;
      }}
    </Cargado>
  </Paso>;
}

/** Lo que lleva la reserva hasta ahora, con la opción de quitar cada servicio. */
function Carrito({ items, lleno, onQuitar, onContinuar }: { items: ItemCarrito[]; lleno: boolean; onQuitar: (servicioId: string) => void; onContinuar: () => void }) {
  return <div className="carrito" role="group" aria-label="Tu reserva">
    <p className="carrito-titulo"><strong>Tu reserva</strong><small>{items.length} {items.length === 1 ? "servicio" : "servicios"} · {dinero(precioTotal(items))}</small></p>
    <ul>{items.map(i => <li key={i.servicio.id}>
      <span>{i.servicio.nombre}<small> · {duracion(i.servicio.duracionMinutos)}</small></span>
      <button type="button" className="enlace" aria-label={`Quitar ${i.servicio.nombre}`} onClick={() => onQuitar(i.servicio.id)}>Quitar</button>
    </li>)}</ul>
    {lleno && <p className="ayuda">Llegaste al máximo de {MAXIMO_SERVICIOS_RESERVA} servicios por reserva.</p>}
    <button type="button" className="principal" onClick={onContinuar}>Continuar</button>
  </div>;
}

/**
 * Profesional de cada servicio. Con un solo servicio es como siempre: tocar una profesional (o «cualquiera»)
 * avanza. Con varios se elige para cada uno (de entrada, «cualquiera») y se sigue con «Continuar». Arriba se
 * ofrece sumar algo más: los servicios que se pueden hacer a la vez (pares del catálogo, doc 34) y cualquier
 * otro, que lleva de vuelta al paso de servicios.
 */
export function PasoProfesional({ sede, items, onElegir, onCambiar, onSumar, onQuitar, onOtroServicio }: {
  sede: SedePublica; items: ItemCarrito[];
  onElegir: (items: ItemCarrito[]) => void;
  /** Con varios servicios, cada elección se guarda en la selección: ir a sumar otro servicio no la pierde. */
  onCambiar: (servicioId: string, profesional: ProfesionalPublico | null) => void;
  onSumar: (servicio: ServicioPublico) => void; onQuitar: (servicioId: string) => void; onOtroServicio: () => void;
}) {
  const varios = items.length > 1;
  const primero = items[0]!;
  const carga = useCarga(s => api.profesionales(sede.id, primero.servicio.id, s), [sede.id, primero.servicio.id]);
  // Pares del catálogo de lo que ya está en la reserva, que todavía no se sumaron.
  const pares = new Set(items.flatMap(i => i.servicio.simultaneos ?? []));
  const ids = new Set(items.map(i => i.servicio.id));
  const combinables = useCarga(s => (pares.size ? api.servicios(sede.id, s) : Promise.resolve([])), [sede.id, pares.size > 0]);
  const sugeridos = (combinables.datos ?? []).filter(s => pares.has(s.id) && !ids.has(s.id));
  const lleno = items.length >= MAXIMO_SERVICIOS_RESERVA;

  // Sumar algo más va al final: primero la decisión del paso (con quién), después la oferta.
  const sumarMas = !lleno && !packDe(items) && <fieldset className="preferencia a-la-vez">
    <legend>¿Sumás algo más?</legend>
    <p className="ayuda">{sugeridos.length ? "Lo marcado «a la vez» lo hace otra profesional al mismo tiempo, y terminás antes. Lo demás va a continuación." : "Va en la misma reserva, a continuación."}</p>
    <div className="chips">
      {sugeridos.map(s => <button type="button" key={s.id} className="chip" onClick={() => onSumar(s)}>+ {s.nombre} · a la vez · {dinero(s.precio)}</button>)}
      <button type="button" className="chip" onClick={onOtroServicio}>+ Otro servicio</button>
    </div>
  </fieldset>;
  return <Paso titulo="¿Con quién?" ayuda={varios ? "Elegí quién te atiende en cada servicio, o dejá «cualquiera» para ver más horarios." : "Si te da lo mismo, te mostramos todos los horarios disponibles."}>
    {varios ? <>
      {items.map(i => <ElegirProfesional key={i.servicio.id} sede={sede} servicio={i.servicio} elegido={i.profesional ?? null}
        onElegir={p => onCambiar(i.servicio.id, p)} onQuitar={() => onQuitar(i.servicio.id)} />)}
      {sumarMas}
      <button type="button" className="principal" onClick={() => onElegir(items.map(i => ({ servicio: i.servicio, profesional: i.profesional ?? null })))}>Continuar</button>
    </> : <><Cargado carga={carga} vacio="No hay profesionales disponibles para este servicio en esta sede.">
      {lista => <ul className="profesionales">
        <li><button type="button" className="profesional cualquiera" aria-current={marcada(primero.profesional === null)} onClick={() => onElegir([{ ...primero, profesional: null }])}>
          <span className="grupo-fotos" aria-hidden="true">{lista.slice(0, 3).map(p => <Foto key={p.id} ruta={p.fotoUrl} nombre={p.nombre} className="avatar" />)}</span>
          <span><strong>Cualquier profesional</strong><small>Más horarios disponibles</small></span>
        </button></li>
        {lista.map(p => <li key={p.id}><button type="button" className="profesional" aria-current={marcada(p.id === primero.profesional?.id)} onClick={() => onElegir([{ ...primero, profesional: p }])}>
          <Foto ruta={p.fotoUrl} nombre={p.nombre} className="avatar grande" />
          <strong>{p.nombre}</strong>
        </button></li>)}
      </ul>}
    </Cargado>{sumarMas}</>}
  </Paso>;
}

/** Profesional para uno de los servicios de la reserva. */
function ElegirProfesional({ sede, servicio, elegido, onElegir, onQuitar }: {
  sede: SedePublica; servicio: ServicioPublico; elegido: ProfesionalPublico | null; onElegir: (p: ProfesionalPublico | null) => void; onQuitar: () => void;
}) {
  const carga = useCarga(s => api.profesionales(sede.id, servicio.id, s), [sede.id, servicio.id]);
  return <fieldset className="preferencia">
    <legend>Para {servicio.nombre} <button type="button" className="enlace quitar" aria-label={`Quitar ${servicio.nombre} de la reserva`} onClick={onQuitar}>Quitar</button></legend>
    <Cargado carga={carga} vacio="No hay profesionales para este servicio en esta sede.">
      {lista => <div className="opciones-conversacion" role="radiogroup">
        <label className="check"><input type="radio" name={`pro-${servicio.id}`} checked={elegido === null} onChange={() => onElegir(null)} /><span>Cualquier profesional</span></label>
        {lista.map(p => <label key={p.id} className="check">
          <input type="radio" name={`pro-${servicio.id}`} checked={elegido?.id === p.id} onChange={() => onElegir(p)} />
          <span>{p.nombre}</span>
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

export function PasoHorario({ sede, items: carrito, fecha, fechaElegida, elegido, aviso, onFecha, onElegir }: {
  sede: SedePublica; items: ItemCarrito[]; fecha: string;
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
  // Con varios servicios, cada horario es el de inicio de la secuencia que arma el servidor (doc 44).
  const items = itemsDe(carrito);
  const clave = items.map(i => `${i.servicioId}:${i.profesionalId ?? ""}`).join(",");
  const carga = useCarga(s => api.disponibilidad(sede.id, fecha, items, s), [sede.id, clave, fecha]);
  const varios = carrito.length > 1;

  const vacio = !carga.cargando && !carga.error && carga.datos?.length === 0;
  const [pedido, setPedido] = useState<string | null>(null);
  const buscando = vacio && (!fechaElegida || pedido === fecha);
  const proximo = useProximoConTurnos(buscando, dias, fecha, (d, s) => api.disponibilidad(sede.id, d, items, s));
  // La búsqueda automática (sin día elegido) salta directo; la pedida también.
  useEffect(() => { if (proximo) onFecha(proximo); }, [proximo]);

  return <Paso titulo="Elegí día y horario" ayuda={varios ? "Es la hora de llegada: los servicios van uno detrás del otro, y a la vez los que se pueden hacer juntos." : undefined}>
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
          {turnos.map(t => <li key={t.inicio}><button type="button" className="horario" aria-current={marcada(t.inicio === elegido?.inicio)} onClick={() => onElegir(t)}>
            {hora(t.inicio, sede.timezone)}{varios && <small>a {hora(t.fin, sede.timezone)}</small>}
          </button></li>)}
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
export function PasoDatos({ sede, items, turno, contacto, onContacto, onReservada, onNoDisponible, onOtroHorario, onCambiarSede, sesion, onVerificar }: {
  sede: SedePublica; items: ItemCarrito[]; turno: TurnoPublico;
  /** Volver a elegir horario: lo ofrece el error de superposición con otro turno de la clienta (doc 44). */
  onOtroHorario: () => void;
  /** Null si no hay otra sede. */
  onCambiarSede: (() => void) | null;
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
  const servicios = items.map(i => i.servicio);
  const pack = packDe(items);
  const [respuestas, setRespuestas] = useState<RespuestaItem[]>(servicios.map(() => RESPUESTA_VACIA));
  const responder = (n: number, v: RespuestaItem) => setRespuestas(rs => rs.map((r, i) => (i === n ? v : r)));
  // Reservado, pero alguna foto no subió: se avisa antes de seguir (el turno no depende de la foto).
  const [sinFoto, setSinFoto] = useState<{ reserva: ReservaPublicaRespuesta; mensaje: string } | null>(null);
  const [acepta, setAcepta] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<{ mensaje: string; otroHorario?: boolean } | null>(null);
  const intento = useRef<{ cuerpo: string; clave: string } | null>(null);
  const campo = (k: "nombre" | "apellido" | "email" | "telefono") => ({ value: contacto[k], onChange: (e: { target: { value: string } }) => onContacto({ ...contacto, [k]: e.target.value }) });

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    // Con «cualquiera» no se fija el profesional: el backend vuelve a asignar uno libre al tomar el turno.
    const validacion = validarReservaPublica({
      sedeId: sede.id, fecha: fechaEn(sede.timezone, turno.inicio), inicio: turno.inicio,
      items: itemsDe(items).map((i, n) => {
        const r = respuestas[n];
        return conRespuestas(r) ? { ...i, respuestas: { presion: r.presion, ocasion: r.ocasion, ocasionDetalle: r.ocasionDetalle } } : i;
      }),
      cliente: { nombre: contacto.nombre, apellido: contacto.apellido || null, email: sesion?.email ?? contacto.email, telefono: contacto.telefono },
      preferencias: { conversacion, alergias: contacto.alergias, alergiasDetalle: contacto.alergiasDetalle || null },
      aceptaTerminos: acepta,
      ...(pack ? { packId: pack.id } : {}),
    });
    if (!validacion.ok) { setError({ mensaje: validacion.mensaje }); return; }
    const cuerpo = JSON.stringify(validacion.valor);
    if (intento.current?.cuerpo !== cuerpo) intento.current = { cuerpo, clave: crypto.randomUUID() };
    setEnviando(true); setError(null);
    try {
      // `medicion` y `origen` van aparte del cuerpo que decide la clave: si cambian entre reintentos, sigue siendo el mismo intento.
      const reserva = await api.reservar({ ...validacion.valor, medicion: medicionMeta(), origen: origenGuardado() }, intento.current.clave, sesion?.token);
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
      // El 422 de superposición (doc 44) trae el turno con el que choca y termina en «elegí otro horario»: se
      // muestra tal cual, con el botón para volver a los horarios.
      setError(e.codigo === "CONFLICTO_IDEMPOTENCIA" ? { mensaje: "Ya estamos procesando tu reserva. Esperá unos segundos y probá de nuevo." }
        : { mensaje: e.message, otroHorario: e.codigo === "INVALIDO" && /otro horario/i.test(e.message) });
    } finally { setEnviando(false); }
  }

  if (sinFoto) return <Paso titulo="Tu turno quedó reservado">
    <p className="aviso" role="status">No pudimos subir la foto de referencia: {sinFoto.mensaje} Podés mostrarla el día del turno.</p>
    <button type="button" className="principal" onClick={() => onReservada(sinFoto.reserva)}>Continuar</button>
  </Paso>;

  return <Paso titulo="Tus datos" ayuda={`Los usamos para gestionar el turno y avisarte cambios.${terminos.datos?.some(t => t.clave === "publicidad-meta") ? " En los términos, más abajo, está el detalle." : ""}`}>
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
      {terminos.datos && terminosVisibles(terminos.datos).map(t => <details key={t.clave} className="terminos"><summary>{t.titulo}</summary>{t.parrafos.map((p, n) => <p key={n}>{p}</p>)}</details>)}
      <label className="check"><input type="checkbox" checked={acepta} onChange={e => setAcepta(e.target.checked)} disabled={!terminos.datos} />
        <span>Leí y acepto {terminos.datos?.length ? "los términos de la reserva" : "las condiciones de la reserva"}.</span></label>
      {/* Última oportunidad de ver que es otra sede, antes de tomar el turno o pagar la seña. */}
      <section className="revisar" aria-label="Revisá tu turno">
        <div><small>Revisá antes de confirmar</small><strong>Tu turno es en {sede.nombre}</strong><DireccionSede sede={sede} /></div>
        <div>
          <p>{fechaLarga(turno.inicio, sede.timezone)}, {hora(turno.inicio, sede.timezone)} h</p>
          <p>{conjuncionY(servicios.map(s => s.nombre))}</p>
          {pack && <p>Ese día pagás en el local el pack completo: {dinero(pack.precio)}{pack.preciosMedio.map(m => ` (${dinero(m.precio)} con ${conjuncion(m.medios)})`).join("")}. Los otros turnos los coordinás con la sede.</p>}
          {onCambiarSede && <button type="button" className="enlace cambiar" onClick={onCambiarSede}>Cambiar sede</button>}
        </div>
      </section>
      {error && <div className="error" role="alert">
        <p>{error.mensaje}</p>
        {error.otroHorario && <button type="button" className="secundario" onClick={onOtroHorario}>Elegir otro horario</button>}
      </div>}
      <button type="submit" className="principal" disabled={enviando || !terminos.datos}>{enviando ? "Reservando…" : Number(senaTotal(items)) > 0 ? `Reservar en ${sede.nombre} · seña ${dinero(senaTotal(items))}` : `Confirmar turno en ${sede.nombre}`}</button>
    </form>
  </Paso>;
}

type Cambiable = Exclude<NombrePaso, "datos">;

/**
 * Lo elegido hasta ahora; cada dato lleva a su paso para cambiarlo sin retroceder de a uno. Con varios servicios
 * y el horario elegido muestra la secuencia: a qué hora empieza cada servicio y con quién (doc 45).
 */
export function Resumen({ sede, items, conProfesional, turno, cambiarSede, onCambiar }: {
  sede?: SedePublica; items?: ItemCarrito[]; conProfesional: boolean; turno?: TurnoPublico;
  cambiarSede: boolean; onCambiar: (paso: Cambiable) => void;
}) {
  // En el paso de servicio la sede ya está en la portada.
  const primero = items?.[0];
  if (!sede || !primero) return null;
  const tz = sede.timezone;
  const dato = (paso: Cambiable, etiqueta: string, valor: ReactNode, cambiable = true) => <div>
    <dt>{etiqueta}</dt>
    <dd><span className="con-avatar">{valor}</span>{cambiable && <button type="button" className="enlace cambiar" aria-label={`Cambiar ${etiqueta.toLowerCase()}`} onClick={() => onCambiar(paso)}>Cambiar</button>}</dd>
  </div>;
  const varios = (items?.length ?? 0) > 1;
  const nombre = (servicioId: string) => items?.find(i => i.servicio.id === servicioId)?.servicio.nombre ?? "Servicio";
  // Plegado es una línea (lo elegido, de lo más a lo menos importante); al tocarla se ve el detalle con «Cambiar».
  const linea = [
    varios ? conjuncionY(items!.map(i => i.servicio.nombre)) : primero.servicio.nombre,
    conProfesional && !varios ? primero.profesional?.nombre ?? "Cualquiera" : null,
    turno ? `${fechaLarga(turno.inicio, tz)}, ${hora(turno.inicio, tz)} h` : null,
    sede.nombre,
  ].filter(Boolean).join(" · ");
  return <details className="resumen">
    <summary>
      <Foto ruta={primero.servicio.imagenUrl} nombre={primero.servicio.nombre} className="resumen-foto" />
      <span className="resumen-linea">{linea}</span>
      <span className="resumen-ver" aria-hidden="true" />
    </summary>
    <dl>
      {dato("sede", "Sede", sede.nombre, cambiarSede)}
      {primero && !varios && dato("servicio", "Servicio", `${primero.servicio.nombre} · ${dinero(primero.servicio.precio)}${(primero.servicio.preciosMedio ?? []).map(p => ` (${dinero(p.precio)} con ${conjuncion(p.medios)})`).join("")}`)}
      {varios && dato("servicio", `${items!.length} servicios`, `${conjuncionY(items!.map(i => i.servicio.nombre))} · ${dinero(precioTotal(items!))}`)}
      {primero && conProfesional && !turno && dato("profesional", "Profesional", varios
        ? items!.map(i => `${i.servicio.nombre}: ${i.profesional?.nombre ?? "cualquiera"}`).join(" · ")
        : <>{primero.profesional && <Foto ruta={primero.profesional.fotoUrl} nombre={primero.profesional.nombre} className="avatar mini" />}{primero.profesional?.nombre ?? "Cualquiera"}</>)}
      {primero && conProfesional && turno && !varios && dato("profesional", "Profesional",
        <>{primero.profesional && <Foto ruta={primero.profesional.fotoUrl} nombre={primero.profesional.nombre} className="avatar mini" />}{primero.profesional?.nombre ?? "Cualquiera"}</>)}
      {turno && dato("horario", "Turno", varios
        ? <span className="secuencia">
          <span>{fechaLarga(turno.inicio, tz)}, de {hora(turno.inicio, tz)} a {hora(turno.fin, tz)} h</span>
          <ol>{ordenSecuencia(turno).map((i, n) => <li key={n}><strong>{hora(i.inicio, tz)}</strong> {nombre(i.servicioId)} con {i.profesional}{i.aLaVez && " (a la vez)"}</li>)}</ol>
        </span>
        : `${fechaLarga(turno.inicio, tz)}, ${hora(turno.inicio, tz)} h`)}
    </dl>
  </details>;
}


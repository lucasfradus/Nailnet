import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { TurnoCliente } from "@nailnet/contracts/publico";
import { api, ErrorApi, useCarga } from "./api";
import { CancelarDesdeEmail } from "./cancelar";
import { Entrar, MiCuenta, guardarSesion, leerSesion, type Sesion } from "./cuenta";
import { enlaceCancelar, olvidarEnlaceCancelar } from "./enlace-cancelar";
import { fechaEn } from "./formato";
import { empezarPack, entradaHistorial, leerEntrada, NOMBRES, ORDEN, pasoVisible, quitarServicio, rutaDeSede, slugDeRuta, sumarServicio, type ItemCarrito, type NombrePaso, type Seleccion } from "./navegacion";
import { pixel } from "./pixel";
import { DireccionSede, PasoDatos, PasoHorario, PasoProfesional, PasoSede, PasoServicio, Resumen, type Contacto } from "./pasos";
import { Pin } from "./pin";
import { FotoPortada } from "./portada";
import { EstadoCompraGiftCard, Regalar } from "./regalar";
import { EstadoReserva, guardarReserva, leerReservaGuardada, type ReservaGuardada } from "./reserva";
import { BotonWhatsapp, mensajeWhatsapp, whatsappDe } from "./whatsapp";

const CONTACTO_VACIO: Contacto = { nombre: "", apellido: "", email: "", telefono: "", alergias: [], alergiasDetalle: "" };
const TITULO = "Sicurella · Reservas";

/**
 * Recorrido P01: sede → servicio → profesional → horario → datos → estado de la reserva. Desde el doc 45 la
 * reserva es un carrito de hasta 5 servicios: con uno solo el recorrido es el de siempre.
 */
export function App() {
  const [reserva, setReserva] = useState<ReservaGuardada | null>(leerReservaGuardada);
  const [inicial] = useState(() => leerEntrada(window.history.state));
  const [paso, setPaso] = useState<NombrePaso>(inicial?.paso ?? "sede");
  const [sel, setSel] = useState<Seleccion>(inicial?.sel ?? {});
  const [contacto, setContacto] = useState(CONTACTO_VACIO);
  const [aviso, setAviso] = useState<string | null>(null);
  // Sede pedida en el link (`/lomada`). Se olvida al elegir otra a mano.
  const [slugPedido, setSlugPedido] = useState(() => (enlaceCancelar() ? null : slugDeRuta(window.location.pathname)));
  const sedes = useCarga(s => api.sedes(s), []);

  // Cuenta de cliente (doc 33). `vista` se superpone al recorrido: entrar o ver la cuenta no pierde lo elegido.
  const [sesion, setSesion] = useState<Sesion | null>(leerSesion);
  // "regalar" y "giftcard" (vuelta de Mercado Pago tras comprar una gift card, doc 35) también se superponen.
  // "cancelar": se llegó por el enlace del email (doc 68).
  const [vista, setVista] = useState<"reserva" | "entrar" | "cuenta" | "regalar" | "giftcard" | "cancelar">(
    () => (enlaceCancelar() ? "cancelar" : new URLSearchParams(window.location.search).get("giftcard") === "retorno" ? "giftcard" : "reserva"));
  const acceso = useCarga(s => api.acceso(s).catch(() => ({ disponible: false })), []);
  const cuentaDisponible = !!acceso.datos?.disponible;
  function cambiarSesion(s: Sesion | null) {
    guardarSesion(s); setSesion(s);
    if (!s) setContacto(CONTACTO_VACIO);
  }
  /** Con sesión, los datos de contacto salen de la ficha (sin pisar lo que ya se escribió en esta visita). */
  useEffect(() => {
    if (!sesion) return;
    const control = new AbortController();
    api.perfil(sesion.token, control.signal).then(
      p => setContacto(c => ({
        nombre: c.nombre || p.nombre || "", apellido: c.apellido || p.apellido || "", email: p.email, telefono: c.telefono || p.telefono || "",
        alergias: c.alergias.length ? c.alergias : p.alergias, alergiasDetalle: c.alergiasDetalle || p.alergiasDetalle || "",
      })),
      e => { if (e instanceof ErrorApi && e.codigo === "NO_ENCONTRADO") cambiarSesion(null); },
    );
    return () => control.abort();
  }, [sesion?.token]);
  async function salir() {
    if (sesion) api.salir(sesion.token).catch(() => { /* se borra igual del navegador */ });
    cambiarSesion(null); setVista("reserva");
  }

  const primerPaso: NombrePaso = sel.sedeFija ? "servicio" : "sede";
  const visible = pasoVisible(paso, sel, primerPaso);
  const posicion = (p: NombrePaso) => ORDEN.indexOf(p) - ORDEN.indexOf(primerPaso);

  /**
   * La entrada actual del historial siempre refleja paso y selección (así sobreviven a una recarga), y la ruta,
   * la sede elegida: un link copiado en cualquier paso abre esa sede. Mientras cargan las sedes se respeta la
   * ruta pedida; la consulta (vuelta de Mercado Pago) la limpia `EstadoReserva`.
   */
  const sedesListas = !!sedes.datos;
  useEffect(() => {
    // Mientras se ve el turno a cancelar la dirección queda en /cancelar: así una recarga lo vuelve a mostrar.
    if (vista === "cancelar") return;
    const ruta = sel.sede || sedesListas ? rutaDeSede(sel.sede) : window.location.pathname;
    window.history.replaceState(entradaHistorial(paso, sel), "", ruta + window.location.search + window.location.hash);
  }, [paso, sel, sedesListas, vista]);
  useEffect(() => { document.title = sel.sede ? `Reservá en ${sel.sede.nombre} · Sicurella` : TITULO; }, [sel.sede]);
  // Retroceso en curso hacia la lista de sedes (`cambiarSede`).
  const aSede = useRef(false);
  // Atrás/adelante del navegador: cambia el paso y conserva lo elegido, para mostrarlo marcado al volver.
  useEffect(() => {
    const alNavegar = (e: PopStateEvent) => {
      setPaso(aSede.current ? "sede" : leerEntrada(e.state)?.paso ?? "sede");
      aSede.current = false;
    };
    window.addEventListener("popstate", alNavegar);
    return () => window.removeEventListener("popstate", alNavegar);
  }, []);
  /**
   * Sede fija: la única de la organización, o la del link. No hay nada que elegir: se reemplaza la entrada (no se
   * apila) para que «atrás» no vuelva a la lista de sedes.
   */
  const deRuta = slugPedido ? sedes.datos?.find(s => s.slug === slugPedido) : undefined;
  const fija = sedes.datos?.length === 1 ? sedes.datos[0] : deRuta;
  const fijando = !!fija && !sel.sede;
  useEffect(() => {
    if (fija && !sel.sede) { setSel({ sede: fija, sedeFija: true }); setPaso("servicio"); }
  }, [fija, sel.sede]);
  const rutaDesconocida = !!slugPedido && !!sedes.datos && sedes.datos.length > 1 && !deRuta;

  /**
   * Única forma de moverse entre pasos. Hacia adelante apila una entrada por paso; hacia atrás retrocede en el
   * historial (el paso lo fija `popstate`), así cada entrada sigue correspondiendo a un paso.
   */
  function irA(destino: NombrePaso, nueva: Seleccion = sel) {
    setSel(nueva); setAviso(null);
    const desde = posicion(paso), hasta = posicion(destino);
    if (hasta > desde) {
      for (let i = desde + 1; i <= hasta; i++) window.history.pushState(entradaHistorial(ORDEN[ORDEN.indexOf(primerPaso) + i]!, nueva), "");
      setPaso(destino);
    } else if (hasta < desde) window.history.go(hasta - desde);
  }
  /** Suma un servicio al carrito; el pixel lo mide solo si es nuevo. */
  function sumar(s: ItemCarrito["servicio"]): Seleccion {
    if (!sel.items?.some(i => i.servicio.id === s.id)) pixel.sumoServicio(s, sel.sede?.nombre ?? "");
    return sumarServicio(sel, s);
  }
  /**
   * A la lista de sedes, conservando lo elegido hasta que se toque otra. Con la sede del link no hay entrada de
   * «sede» en el historial: la primera (servicio) pasa a serlo y el recorrido queda como si se hubiera elegido a mano.
   */
  const puedeCambiarSede = (sedes.datos?.length ?? 0) > 1;
  function cambiarSede() {
    if (!sel.sedeFija) { irA("sede"); return; }
    const atras = posicion(visible);
    setSlugPedido(null); setAviso(null); setSel({ ...sel, sedeFija: false });
    if (atras > 0) { aSede.current = true; window.history.go(-atras); } else setPaso("sede");
  }
  const volver = () => irA(ORDEN[ORDEN.indexOf(visible) - 1]!);

  function terminar(nueva: ReservaGuardada | null) {
    guardarReserva(nueva); setReserva(nueva);
  }
  /** Otra reserva: la actual, si sigue en pie, queda a mano en el encabezado («Ver mi reserva»). */
  function reiniciar(descartar: boolean) {
    terminar(descartar || !reserva ? null : { ...reserva, oculta: true });
    irA(primerPaso, sel.sedeFija ? { sede: sel.sede, sedeFija: true } : {});
  }
  const verReserva = () => { setVista("reserva"); if (reserva) terminar({ ...reserva, oculta: false }); };

  /**
   * «Reservar de nuevo» desde Mis turnos: misma sede, servicios y profesionales, directo a elegir horario. Si
   * algún servicio ya no se ofrece online devuelve el aviso; si alguna profesional ya no lo hace, se elige otra.
   */
  async function repetir(t: TurnoCliente): Promise<string | null> {
    const sede = sedes.datos?.find(s => s.id === t.sede.id);
    if (!sede) return `La sede ${t.sede.nombre} no tiene reservas online por ahora.`;
    try {
      const servicios = await api.servicios(sede.id);
      const items: ItemCarrito[] = [];
      for (const item of t.items) {
        if (items.some(i => i.servicio.id === item.servicioId)) continue;
        const servicio = servicios.find(s => s.id === item.servicioId);
        if (!servicio) return `«${item.servicio}» ya no se reserva online en ${sede.nombre}. Elegí otro servicio desde «Reservar».`;
        const profesional = (await api.profesionales(sede.id, servicio.id)).find(p => p.id === item.profesionalId);
        items.push({ servicio, profesional });
      }
      if (reserva && !reserva.oculta) terminar({ ...reserva, oculta: true });
      setSlugPedido(null); setVista("reserva");
      irA(items.every(i => i.profesional) ? "horario" : "profesional", { sede, sedeFija: sedes.datos?.length === 1, items, fecha: undefined, turno: undefined });
      return null;
    } catch (e) { return e instanceof Error ? e.message : "No pudimos armar la reserva. Probá de nuevo."; }
  }
  const viendoReserva = !!reserva && !reserva.oculta;
  function irAReservar() { olvidarEnlaceCancelar(); setVista("reserva"); }
  /** El logo vuelve al primer paso conservando lo elegido (como «atrás» varias veces). */
  function alInicio(e: MouseEvent) {
    e.preventDefault();
    if (!viendoReserva) irA(primerPaso);
  }

  // Repetir una elección ya hecha conserva lo elegido después; cambiarla lo descarta.
  const { turno } = sel;
  // La selección puede venir del historial de antes de cargar la dirección: se prefiere la sede recién leída.
  const sede = sedes.datos?.find(s => s.id === sel.sede?.id) ?? sel.sede;
  const items = sel.items ?? [];
  const conProfesional = items.length > 0 && items.every(i => i.profesional !== undefined);
  let contenido;
  if (vista === "cancelar") {
    contenido = <CancelarDesdeEmail enlace={enlaceCancelar() ?? ""} onSalir={() => irAReservar()} />;
  } else if (vista === "giftcard") {
    contenido = <EstadoCompraGiftCard onSalir={() => setVista("reserva")} />;
  } else if (vista === "regalar") {
    contenido = <Regalar sedes={sedes} sedeInicial={sede} onVolver={() => setVista("reserva")} />;
  } else if (vista === "entrar" && !sesion) {
    contenido = <Entrar onEntrar={s => { cambiarSesion(s); setVista(paso === "datos" ? "reserva" : "cuenta"); }} />;
  } else if (vista === "cuenta" && sesion) {
    contenido = <MiCuenta sesion={sesion} onSalir={salir} onRepetir={repetir} onVencida={() => { cambiarSesion(null); setVista("entrar"); }}
      onPerfil={p => setContacto({ nombre: p.nombre ?? "", apellido: p.apellido ?? "", email: p.email, telefono: p.telefono ?? "", alergias: p.alergias, alergiasDetalle: p.alergiasDetalle ?? "" })} />;
  } else if (reserva && viendoReserva) {
    // Tras una reserva vencida se puede volver a los horarios con la misma elección, si sigue en memoria.
    const puedeVolver = !!sede && conProfesional;
    contenido = <EstadoReserva reserva={reserva} onNueva={reiniciar} onOtroHorario={puedeVolver ? () => { terminar(null); irA("horario", { ...sel, turno: undefined }); } : null} />;
  } else if (fijando) {
    contenido = <p className="cargando" role="status">Cargando…</p>;
  } else if (visible === "sede" || !sede) {
    contenido = <PasoSede carga={sedes} elegida={sede?.id} conServicios={items.length > 0} aviso={rutaDesconocida ? `No encontramos la sede «${slugPedido}». Elegí una de la lista.` : null}
      onElegir={s => { setSlugPedido(null); irA("servicio", s.id === sede?.id ? sel : { sede: s, sedeFija: false }); }} />;
  } else if (visible === "servicio" || !items.length) {
    // Tocar un servicio lo suma (o, si ya estaba, lo deja) y sigue a elegir profesional: con uno solo, como siempre.
    contenido = <PasoServicio sede={sede} items={items} onElegir={s => irA("profesional", sumar(s))}
      onPack={(p, s) => irA("profesional", empezarPack(sel, p, s))}
      onQuitar={id => setSel(quitarServicio(sel, id))} onContinuar={() => irA("profesional")} />;
  } else if (visible === "profesional" || !conProfesional) {
    contenido = <PasoProfesional sede={sede} items={items}
      onSumar={s => setSel(sumar(s))} onQuitar={id => setSel(quitarServicio(sel, id))} onOtroServicio={() => irA("servicio")}
      onCambiar={(id, p) => setSel({ ...sel, items: items.map(i => (i.servicio.id === id ? { ...i, profesional: p } : i)), turno: undefined })}
      onElegir={nuevos => {
        // Misma elección: se conserva el horario; cualquier cambio de profesional lo descarta.
        const igual = conProfesional && nuevos.every((n, i) => items[i]?.profesional?.id === n.profesional?.id && (items[i]?.profesional === null) === (n.profesional === null));
        irA("horario", igual ? sel : { ...sel, items: nuevos, turno: undefined });
      }} />;
  } else if (visible === "horario" || !turno) {
    contenido = <PasoHorario sede={sede} items={items} fecha={sel.fecha ?? fechaEn(sede.timezone)} fechaElegida={!!sel.fecha} elegido={turno} aviso={aviso}
      onFecha={fecha => setSel(s => ({ ...s, fecha }))} onElegir={t => { pixel.eligioHorario(items.map(i => i.servicio), sede.nombre); irA("datos", { ...sel, turno: t }); }} />;
  } else if (acceso.cargando && !acceso.datos) {
    contenido = <p className="cargando" role="status">Cargando…</p>;
  } else if (cuentaDisponible && !sesion) {
    // Reunión con Sicurella (2026-12-02): para reservar se valida el email con un código, antes de retener el
    // horario (la retención corre recién al enviar los datos). De paso queda creada la cuenta, sin contraseña.
    contenido = <Entrar emailInicial={contacto.email} titulo="Confirmá tu email"
      ayuda="Te mandamos un código de 6 números para confirmar que el email es tuyo. Así cuidamos tu turno y queda creada tu cuenta, sin contraseñas."
      onEntrar={cambiarSesion} />;
  } else {
    contenido = <PasoDatos sede={sede} items={items} turno={turno} contacto={contacto} onContacto={setContacto}
      onOtroHorario={() => irA("horario", { ...sel, turno: undefined })} onCambiarSede={puedeCambiarSede ? cambiarSede : null}
      sesion={sesion} onVerificar={() => cambiarSesion(null)}
      onReservada={r => {
        pixel.reservo(r, items.map(i => i.servicio), sede.nombre);
        terminar({ token: r.token, timezone: sede.timezone });
        // Con la reserva hecha, los pasos del historial ya no sirven: se vuelve al primero para que «atrás» no reabra el formulario.
        irA(primerPaso);
      }}
      onNoDisponible={mensaje => { irA("horario", { ...sel, turno: undefined }); setAviso(mensaje); }} />;
  }

  // El contador aparece cuando ya se sabe cuántos pasos hay (depende de si la sede es fija).
  const regalando = vista === "regalar" || vista === "giftcard" || vista === "cancelar";
  const enCuenta = regalando || (vista !== "reserva" && (vista === "entrar" ? !sesion : !!sesion));
  const conBarra = !enCuenta && !viendoReserva && !fijando && (!!sede || (sedes.datos?.length ?? 0) > 1);
  const numero = posicion(visible) + 1, total = ORDEN.length - ORDEN.indexOf(primerPaso);
  // El resumen muestra solo lo elegido en pasos anteriores al visible.
  const antes = (p: NombrePaso) => ORDEN.indexOf(p) < ORDEN.indexOf(visible);
  const whatsapp = whatsappDe(sede, sedes.datos);
  return <main className={whatsapp ? "con-whatsapp" : undefined}>
    <header>
      <a className="marca" href={rutaDeSede(sel.sedeFija ? sede : undefined)} onClick={alInicio} aria-label="Sicurella, ir al inicio">
        <img src="/sicurella-logo-teal.svg" alt="" width={153} height={28} />
      </a>
      <div className="encabezado-acciones">
        {reserva?.oculta && <button type="button" className="mi-reserva" onClick={verReserva}>Ver mi reserva</button>}
        {enCuenta && <button type="button" className="mi-reserva" onClick={irAReservar}>Reservar</button>}
        {!enCuenta && <button type="button" className="mi-reserva" onClick={() => setVista("regalar")}>Regalar</button>}
        {!enCuenta && cuentaDisponible && <button type="button" className="mi-reserva" onClick={() => setVista(sesion ? "cuenta" : "entrar")}>{sesion ? "Mi cuenta" : "Entrar"}</button>}
      </div>
    </header>
    {conBarra && <nav className="barra" aria-label="Pasos de la reserva">
      {visible !== primerPaso && <button type="button" className="volver" onClick={volver} aria-label="Volver al paso anterior">←</button>}
      <p className="etapa"><small>Paso {numero} de {total}</small><strong>{NOMBRES[visible]}</strong></p>
      {sede && visible !== "sede" && <p className="barra-sede"><Pin /><span className="visualmente-oculto">Sede: </span><span className="barra-sede-nombre">{sede.nombre}</span></p>}
      <span className="segmentos" aria-hidden="true">{Array.from({ length: total }, (_, i) => <span key={i} className={i < numero ? "hecho" : undefined} />)}</span>
    </nav>}
    {!enCuenta && !viendoReserva && !fijando && visible === "sede" && <div className="portada">
      {/* Hasta saber las sedes no se pide la foto: con una sola, la que va es la suya. */}
      {(sedes.datos || sedes.error) && <FotoPortada />}
      <div><p className="etiqueta">Tu momento, a tu tiempo</p><p className="lema">Reservá tu turno en un minuto.</p></div>
    </div>}
    {/* Al elegir servicio la portada dice en qué sede se reserva: muchas clientas llegan por un link compartido. */}
    {!enCuenta && !viendoReserva && visible === "servicio" && sede && <section className="portada-sede" aria-label="Sede de la reserva">
      <div className="portada">
        <FotoPortada ruta={sede.portadaUrl} />
        <div><p>Estás reservando en</p><p className="lema">{sede.nombre}</p><DireccionSede sede={sede} /></div>
      </div>
      {/* Con una sola sede en el portal no hay a cuál cambiar, pero la marca tiene otras sucursales: se aclara. */}
      <p className="otra-sede">{puedeCambiarSede
        ? <><span>¿No es tu sucursal?</span><button type="button" className="enlace cambiar" onClick={cambiarSede}>Cambiar sede</button></>
        : <span>Los turnos de esta página son solo para esta sucursal.</span>}</p>
    </section>}
    {/* `key` por paso: el resumen arranca plegado en cada paso, aunque se haya abierto en el anterior. */}
    {!enCuenta && !viendoReserva && <Resumen key={visible} sede={antes("sede") ? sede : undefined} items={antes("servicio") ? items : undefined}
      conProfesional={antes("profesional") && conProfesional} turno={antes("horario") ? turno : undefined}
      cambiarSede={puedeCambiarSede} onCambiar={p => (p === "sede" ? cambiarSede() : irA(p))} />}
    {contenido}
    <footer>Reservá online en pocos pasos. Los horarios se muestran en la hora de la sede.</footer>
    {whatsapp && <BotonWhatsapp whatsapp={whatsapp} mensaje={mensajeWhatsapp(sede, items[0]?.servicio)} onAbrir={() => pixel.escribioWhatsapp(sede?.nombre)} />}
  </main>;
}

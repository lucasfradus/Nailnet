"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

/**
 * Avisos de reservas web en vivo (doc 41). Consulta /api/avisos-web cada 20 s (también con la pestaña en
 * segundo plano, para la notificación del navegador) y, cuando aparece una reserva que no conocía,
 * muestra un cartel, suena (si está activado) y actualiza el contador del lateral y el título de la pestaña.
 * El primer dato llega del servidor: lo que ya estaba pendiente al abrir el panel no vuelve a sonar.
 */

type AvisoVivo = { id: string; tipo: "NUEVA" | "CANCELADA"; conSena: boolean; creado: string; cliente: string; inicio: string | null; servicios: string[] };
type Resumen = { sedeId: string; pendientes: number; recientes: AvisoVivo[] };

export const RUTA_AVISOS_WEB = "/reservas-web";
const CADA_MS = 20_000;
export const CLAVE_SONIDO = "nailnet_avisos_sonido";

/** Contadores en vivo por ruta del menú; el lateral los prefiere al número que vino del servidor. */
const Contadores = createContext<Record<string, number>>({});
export const useAvisoVivo = (href: string): number | undefined => useContext(Contadores)[href];

export const sonidoActivo = () => typeof localStorage === "undefined" || localStorage.getItem(CLAVE_SONIDO) !== "no";

/** Dos tonos cortos. Si el navegador todavía no dejó reproducir (nadie tocó la página), no suena y listo. */
export function sonar() {
  try {
    const ctx = new AudioContext();
    [880, 1320].forEach((frecuencia, i) => {
      const t = ctx.currentTime + i * 0.18;
      const osc = ctx.createOscillator(), vol = ctx.createGain();
      osc.frequency.value = frecuencia;
      vol.gain.setValueAtTime(0.0001, t);
      vol.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
      vol.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(vol).connect(ctx.destination);
      osc.start(t); osc.stop(t + 0.17);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch { /* sin audio */ }
}

const titulo = (a: AvisoVivo) => a.tipo === "CANCELADA" ? "Turno cancelado desde la web" : a.conSena ? "Nueva reserva web · seña pagada" : "Nueva reserva web";

export function AvisosWebVivo({ sedeId, timezone, inicial, children }: {
  sedeId: string | null; timezone: string;
  /** null: el usuario no gestiona turnos en esta sede; no se consulta nada. */
  inicial: { pendientes: number; ids: string[] } | null;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const ruta = usePathname();
  const rutaActual = useRef(ruta);
  useEffect(() => { rutaActual.current = ruta; }, [ruta]);
  const [pendientes, setPendientes] = useState(inicial?.pendientes ?? 0);
  const [carteles, setCarteles] = useState<AvisoVivo[]>([]);
  const conocidos = useRef(new Set<string>());

  // El servidor manda la verdad en cada navegación o refresco (p. ej. después de marcar vistos).
  const pendientesServidor = inicial?.pendientes;
  const idsServidor = inicial?.ids.join(",") ?? "";
  useEffect(() => {
    if (pendientesServidor !== undefined) setPendientes(pendientesServidor);
    for (const id of idsServidor.split(",").filter(Boolean)) conocidos.current.add(id);
  }, [pendientesServidor, idsServidor]);
  // Cambiar de sede: lo que ya estaba pendiente en la otra no es "nuevo".
  const sedeVista = useRef(sedeId);
  useEffect(() => {
    if (sedeVista.current === sedeId) return;
    sedeVista.current = sedeId;
    conocidos.current = new Set(idsServidor.split(",").filter(Boolean));
    setCarteles([]);
  }, [sedeId, idsServidor]);

  const formato = useCallback((iso: string) => new Intl.DateTimeFormat("es-AR", { timeZone: timezone, weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)), [timezone]);

  const habilitado = inicial !== null && !!sedeId;
  useEffect(() => {
    if (!habilitado) return;
    let vivo = true;
    const consultar = async () => {
      let datos: Resumen | null = null;
      try {
        const r = await fetch("/api/avisos-web", { cache: "no-store" });
        if (!r.ok) return;
        datos = await r.json() as Resumen | null;
      } catch { return; }
      if (!vivo || !datos || datos.sedeId !== sedeId) return;
      const nuevos = datos.recientes.filter(a => !conocidos.current.has(a.id));
      for (const a of datos.recientes) conocidos.current.add(a.id);
      setPendientes(datos.pendientes);
      if (!nuevos.length) return;
      setCarteles(c => [...nuevos, ...c.filter(x => !nuevos.some(n => n.id === x.id))].slice(0, 3));
      if (sonidoActivo()) sonar();
      if (document.hidden && "Notification" in window && Notification.permission === "granted") {
        for (const a of nuevos.slice(0, 3)) {
          const n = new Notification(titulo(a), { body: [a.cliente, a.servicios.join(" + "), a.inicio && formato(a.inicio)].filter(Boolean).join(" · "), tag: a.id });
          n.onclick = () => { window.focus(); router.push(RUTA_AVISOS_WEB); n.close(); };
        }
      }
      if (rutaActual.current === RUTA_AVISOS_WEB) router.refresh();
    };
    const id = setInterval(consultar, CADA_MS);
    const alVolver = () => { if (!document.hidden) void consultar(); };
    document.addEventListener("visibilitychange", alVolver);
    return () => { vivo = false; clearInterval(id); document.removeEventListener("visibilitychange", alVolver); };
  }, [habilitado, sedeId, formato, router]);

  // "(3) Reservas web · Sicurella": se ve aunque la pestaña no esté al frente. Next reescribe el título al
  // navegar (después de este efecto), así que se observa el <head> y se vuelve a poner el prefijo.
  useEffect(() => {
    const aplicar = () => {
      const base = document.title.replace(/^\(\d+\+?\) /, "");
      const titulo = habilitado && pendientes > 0 ? `(${pendientes > 99 ? "99+" : pendientes}) ${base}` : base;
      if (document.title !== titulo) document.title = titulo;
    };
    aplicar();
    const observador = new MutationObserver(aplicar);
    observador.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => observador.disconnect();
  }, [pendientes, habilitado]);

  const cerrar = (id: string) => setCarteles(c => c.filter(x => x.id !== id));
  return <Contadores.Provider value={habilitado ? { [RUTA_AVISOS_WEB]: pendientes } : {}}>
    {children}
    {carteles.length > 0 && <div className="avisos-web" role="status" aria-live="polite">
      {carteles.map(a => <div key={a.id} className={a.tipo === "CANCELADA" ? "aviso-web cancelada" : "aviso-web"}>
        <div>
          <strong>{titulo(a)}</strong>
          <p>{a.cliente} · {a.servicios.join(" + ")}{a.inicio && <> · <b>{formato(a.inicio)}</b></>}</p>
          <Link href={RUTA_AVISOS_WEB} onClick={() => setCarteles([])}>Ver reservas web</Link>
        </div>
        <button type="button" className="aviso-web-cerrar" aria-label="Cerrar aviso" onClick={() => cerrar(a.id)}>×</button>
      </div>)}
    </div>}
  </Contadores.Provider>;
}

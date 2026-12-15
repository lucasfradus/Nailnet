"use client";
import { useEffect, useState } from "react";
import { CLAVE_SONIDO, sonar, sonidoActivo } from "@/components/avisos-web";

type Permiso = NotificationPermission | "no-soportado";

/**
 * Preferencias de este navegador (no del usuario): cada computadora de recepción decide si suena y si
 * muestra la notificación del sistema cuando el panel está en otra pestaña.
 */
export function PreferenciasAvisos() {
  const [sonido, setSonido] = useState(true);
  const [permiso, setPermiso] = useState<Permiso>("default");
  useEffect(() => {
    setSonido(sonidoActivo());
    setPermiso("Notification" in window ? Notification.permission : "no-soportado");
  }, []);

  const cambiarSonido = (activo: boolean) => {
    setSonido(activo);
    if (activo) { localStorage.removeItem(CLAVE_SONIDO); sonar(); } else localStorage.setItem(CLAVE_SONIDO, "no");
  };
  const pedirPermiso = async () => setPermiso(await Notification.requestPermission());

  return <div className="en-linea preferencias-avisos">
    <label className="check"><input type="checkbox" checked={sonido} onChange={e => cambiarSonido(e.target.checked)} />Sonar cuando entra una reserva</label>
    {permiso === "default" && <button type="button" className="secundario" onClick={pedirPermiso}>Avisarme aunque esté en otra pestaña</button>}
    {permiso === "granted" && <span className="ayuda">Avisos del navegador activados en esta computadora.</span>}
    {permiso === "denied" && <span className="ayuda">El navegador bloqueó los avisos; se pueden habilitar desde el candado de la barra de direcciones.</span>}
  </div>;
}

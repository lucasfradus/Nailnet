import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { capturarEnlaceCancelar } from "./enlace-cancelar";
import { capturarOrigen } from "./origen";
import { iniciarPixel } from "./pixel";
import { erroresDeReact, iniciarSentry } from "./sentry";
import "./style.css";
// El enlace para cancelar lleva un secreto: sale de la dirección antes de que nadie más la lea.
const limpia = capturarEnlaceCancelar(window.location.href);
if (limpia) history.replaceState(history.state, "", limpia);
// Abrir otro enlace con esta página ya abierta solo cambia el hash: el navegador no recarga por su cuenta.
window.addEventListener("hashchange", () => {
  const otra = capturarEnlaceCancelar(window.location.href);
  if (otra) { history.replaceState(null, "", otra); window.location.reload(); }
});
// Sentry antes que el resto, para que un error al arrancar también llegue.
iniciarSentry();
// Cada paso vuelve arriba por su cuenta (ver `Paso`); el navegador no debe restaurar el scroll de otra pantalla.
history.scrollRestoration = "manual";
// Antes de dibujar: el portal limpia la dirección al avanzar.
capturarOrigen();
iniciarPixel();
createRoot(document.getElementById("root")!, erroresDeReact).render(<StrictMode><App/></StrictMode>);

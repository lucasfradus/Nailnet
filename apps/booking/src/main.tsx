import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { capturarOrigen } from "./origen";
import { iniciarPixel } from "./pixel";
import { erroresDeReact, iniciarSentry } from "./sentry";
import "./style.css";
// Primero Sentry, para que un error al arrancar también llegue.
iniciarSentry();
// Cada paso vuelve arriba por su cuenta (ver `Paso`); el navegador no debe restaurar el scroll de otra pantalla.
history.scrollRestoration = "manual";
// Antes de dibujar: el portal limpia la dirección al avanzar.
capturarOrigen();
iniciarPixel();
createRoot(document.getElementById("root")!, erroresDeReact).render(<StrictMode><App/></StrictMode>);

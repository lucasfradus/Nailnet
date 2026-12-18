import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { FormularioIngreso } from "../acceso/formularios";
import { TarjetaAcceso } from "../acceso/tarjeta";
import { destinoTrasIngreso, leerTokenSesion, sesionActual } from "@/lib/sesion";

export const metadata: Metadata = { title: "Ingresar · Sicurella" };
export default async function Login({ searchParams }: { searchParams: Promise<{ siguiente?: string | string[] }> }) {
  const { siguiente } = await searchParams;
  const destino = destinoTrasIngreso(typeof siguiente === "string" ? siguiente : null);
  // Sin cookie no se consulta la base: la pantalla de ingreso no depende de ella.
  if (await leerTokenSesion() && await sesionActual()) redirect(destino ?? "/");
  return <TarjetaAcceso titulo="Ingresar">
    {destino && <p>Ingresá para conectar el asistente con tu cuenta.</p>}
    <FormularioIngreso siguiente={destino} />
    <p className="pie"><a href="/recuperar">Olvidé mi contraseña</a></p>
  </TarjetaAcceso>;
}

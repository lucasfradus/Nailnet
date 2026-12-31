import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { obtenerCliente } from "@nailnet/database/clientes";
import { datosVentaPack } from "@nailnet/database/packs";
import { Formulario } from "@/components/formulario";
import { db } from "@/lib/db";
import { requerirOrganizacion } from "@/lib/contexto";
import { accionCrearCliente } from "../../../acciones";
import { BuscarCliente } from "../../../agenda/nuevo/buscar-cliente";
import { CamposCliente } from "../../../clientes/campos";
import { accionVenderPack } from "../../acciones";
import { VenderPack } from "./vender-pack";

export const metadata: Metadata = { title: "Vender pack · Sicurella" };
const RUTA = "/ventas/packs/nueva";

/** Venta de un pack sin turno (doc 69): para quién, cuál, y se cobra completo en el acto. */
export default async function NuevoPack({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const { cliente: clienteId } = await searchParams;
  const { sesion, organizacion, sede, puede } = await requerirOrganizacion();
  if (!puede.verVentas || !sede) notFound();
  const cliente = clienteId ? await obtenerCliente(db(), sesion.usuario.id, organizacion.id, clienteId).catch(e => { if (e instanceof AccesoDenegado) return null; throw e; }) : null;
  const d = await datosVentaPack(db(), sesion.usuario.id, organizacion.id, sede.id);
  return <section className="panel">
    <p className="eyebrow"><Link href="/ventas/packs">PACKS</Link> · {sede.nombre.toUpperCase()}</p>
    <h1>Vender pack</h1>
    <p className="ayuda">Si hoy también se hace la primera sesión, cobrale el turno y elegí el pack ahí: queda todo en una venta.</p>
    <section className="form-seccion"><h2>¿Para quién?</h2>
      {cliente ? <div className="cliente-elegido"><div><strong>{cliente.nombre} {cliente.apellido}</strong><small>{[cliente.telefono, cliente.email].filter(Boolean).join(" · ")}</small></div><Link href={RUTA}>Cambiar</Link></div> : <>
        <BuscarCliente base="" ruta={RUTA} />
        {puede.editarClientes && <details><summary>+ Cliente nuevo</summary>
          <Formulario accion={accionCrearCliente} boton="Crear y elegir">
            <input type="hidden" name="sedeId" value={sede.id} /><input type="hidden" name="volver" value={RUTA} /><CamposCliente />
          </Formulario>
        </details>}
      </>}
    </section>
    {!d.packs.length ? <p className="alerta aviso">Esta sede no tiene packs a la venta. Se cargan en <Link href="/catalogo/packs">Catálogo › Packs</Link>.</p>
      : cliente && <VenderPack accion={accionVenderPack} sedeId={sede.id} clienteId={cliente.id} clave={randomUUID()} packs={d.packs}
        medios={d.medios.map(m => ({ id: m.id, nombre: m.nombre, tipo: m.tipo, ajuste: m.ajuste.toString() }))} redondeo={d.redondeo} cajaAbierta={d.cajaAbierta} />}
  </section>;
}

import Link from "next/link";
import { resumenAvisosWeb } from "@nailnet/database/avisos-web";
import { AvisosWebVivo, RUTA_AVISOS_WEB } from "@/components/avisos-web";
import { Lateral, type GrupoMenu } from "@/components/lateral";
import { db } from "@/lib/db";
import { SelectorContexto } from "@/components/selector-contexto";
import { contextoPanel } from "@/lib/contexto";
import { incidenciasAbiertas } from "@/lib/incidencias";
import { ROLES } from "@/lib/etiquetas";
import { salir } from "../acceso/actions";
import { elegirContexto } from "./acciones";

const iniciales = (nombre: string) => nombre.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]!.toUpperCase()).join("") || "?";

export default async function Panel({ children }: { children: React.ReactNode }) {
  const { sesion, organizaciones, organizacion, sedes, sede, puede, asignaciones } = await contextoPanel();
  const incidencias = await incidenciasAbiertas();
  // Reservas web (doc 41): null si no gestiona turnos en la sede elegida (no ve el ítem ni el aviso).
  const avisosWeb = organizacion && sede ? await resumenAvisosWeb(db(), sesion.usuario.id, organizacion.id, sede.id) : null;
  const rol = asignaciones?.[0] ? ROLES[asignaciones[0].rol] ?? asignaciones[0].rol : sesion.usuario.email;
  const grupos: GrupoMenu[] = [
    { items: [
      { href: "/", etiqueta: "Inicio", icono: "inicio" },
      ...puede.verSedes ? [{ href: "/recepcion", etiqueta: "Recepción", icono: "recepcion" } as const, { href: "/agenda", etiqueta: "Agenda", icono: "agenda" } as const] : [],
      ...avisosWeb ? [{ href: RUTA_AVISOS_WEB, etiqueta: "Reservas web", icono: "campana", aviso: avisosWeb.pendientes } as const] : [],
      ...puede.verClientes ? [{ href: "/clientes", etiqueta: "Clientes", icono: "clientes" } as const] : [],
      ...puede.verVentas ? [{ href: "/ventas", etiqueta: "Ventas", icono: "ventas" } as const] : [],
      ...puede.verCajas ? [{ href: "/cajas", etiqueta: "Cajas", icono: "caja" } as const] : puede.verCaja ? [{ href: "/caja", etiqueta: "Caja", icono: "caja" } as const] : [],
      ...puede.verGastos ? [{ href: "/gastos", etiqueta: "Gastos", icono: "gastos" } as const] : [],
      ...puede.verStock ? [{ href: "/stock", etiqueta: "Stock", icono: "stock" } as const] : [],
      ...puede.verUniformes ? [{ href: "/uniformes", etiqueta: "Uniformes", icono: "uniformes" } as const] : [],
      ...puede.verReportes ? [{ href: "/reportes", etiqueta: "Reportes", icono: "reportes" } as const] : [],
      ...puede.verFinanzas ? [{ href: "/finanzas", etiqueta: "Finanzas", icono: "finanzas" } as const] : [],
      ...puede.misTurnos ? [{ href: "/mis-turnos", etiqueta: "Mis turnos", icono: "agenda" } as const] : [],
      ...puede.verComisiones || puede.misComisiones ? [{ href: "/comisiones", etiqueta: puede.verComisiones ? "Liquidación de sueldos" : "Mis comisiones", icono: "comisiones" } as const] : [],
      ...puede.misNotas ? [{ href: "/notas", etiqueta: "Notas a administración", icono: "notas" } as const] : [],
      ...puede.miUniforme ? [{ href: "/mi-uniforme", etiqueta: "Mi uniforme", icono: "uniformes" } as const] : [],
    ] },
    { titulo: "Configuración", icono: "configuracion", items: [
      ...puede.verSedes ? [
        { href: "/sedes", etiqueta: "Sedes", icono: "sedes" } as const,
        { href: "/catalogo", etiqueta: "Catálogo", icono: "catalogo" } as const,
      ] : [],
      // Doc 15: administración de sede, franquiciado y master (sede:administrar).
      ...puede.editarSedes ? [{ href: "/feriados", etiqueta: "Feriados", icono: "agenda" } as const] : [],
      ...puede.verStock ? [{ href: "/productos", etiqueta: "Productos", icono: "productos" } as const] : [],
      ...puede.verSedes ? [
        { href: "/profesionales", etiqueta: "Staff", icono: "profesionales" } as const,
      ] : [],
      ...puede.verUsuarios ? [{ href: "/usuarios", etiqueta: "Usuarios", icono: "usuarios" } as const] : [],
      ...puede.administrarConsentimientos ? [{ href: "/consentimientos", etiqueta: "Consentimientos", icono: "consentimientos" } as const] : [],
    ] },
    // Incidencias (M04): null si el rol no accede; el número es lo que nadie revisó todavía.
    { items: [
      ...incidencias === null ? [] : [{ href: "/incidencias", etiqueta: "Incidencias", icono: "incidencias", aviso: incidencias } as const],
      // Conector MCP (doc 38): cómo conectar Claude o ChatGPT y qué puede hacer.
      ...puede.usarAsistente ? [{ href: "/asistente", etiqueta: "Asistente", icono: "asistente" } as const] : [],
    ] },
  ];
  return <AvisosWebVivo sedeId={sede?.id ?? null} timezone={sede?.timezone ?? "America/Argentina/Buenos_Aires"}
    inicial={avisosWeb && { pendientes: avisosWeb.pendientes, ids: avisosWeb.recientes.map(a => a.id) }}><div className="app">
    <Lateral grupos={grupos}>
      <form action={salir} className="usuario">
        <span className="avatar" aria-hidden="true">{iniciales(sesion.usuario.nombre)}</span>
        <Link href="/cuenta" className="usuario-datos" title="Mi cuenta"><strong>{sesion.usuario.nombre}</strong><span>{rol}</span></Link>
        <button className="secundario">Salir</button>
      </form>
    </Lateral>
    <div className="cuerpo">
      <header className="barra">
        {organizacion && <SelectorContexto accion={elegirContexto} organizaciones={organizaciones} organizacion={organizacion}
          sedes={sedes.map(s => ({ id: s.id, nombre: s.nombre }))} sede={sede && { id: sede.id, nombre: sede.nombre }} />}
      </header>
      <main className="contenido">{children}</main>
    </div>
  </div></AvisosWebVivo>;
}

import Link from "next/link";
import { NOMBRE_PUESTO } from "@nailnet/domain/personal";
import { pendientesFicha, type PestanaFicha } from "@nailnet/domain/ficha-staff";
import { CambiosSinGuardar } from "@/components/cambios-sin-guardar";
import { Pestanas } from "@/components/pestanas";
import { cargarFicha, enlaceFicha, RUTA } from "./datos";

const NOMBRE: Record<PestanaFicha, string> = { datos: "Datos y legajo", jornada: "Jornada y ausencias", servicios: "Servicios y comisiones", pagos: "Pagos y accesos", uniformes: "Uniformes" };

/** La cabecera de la ficha (doc 59): quién es, en qué estado está y qué le falta. El resto va en pestañas con su URL. */
export default async function FichaStaff({ params, children }: { params: Promise<{ profesionalId: string }>; children: React.ReactNode }) {
  const { profesionalId } = await params;
  const { p, comisiones, firmas, legajo, pagos, pestanas } = await cargarFicha(profesionalId);
  const nombre = [p.nombre, p.apellido].filter(Boolean).join(" ");
  const pendientes = p.editable ? pendientesFicha({
    activo: p.activo, atiendeTurnos: p.atiendeTurnos, puesto: p.puesto, conFoto: !!p.fotoId, servicios: p.servicioIds.length, reglasComision: comisiones?.reglas.length ?? 0,
    legajo: legajo && { dni: legajo.legajo.dni, sugeridos: Object.keys(legajo.sugeridos).length, fotosDni: legajo.fotos.length },
    sedes: p.sedes.filter(s => s.activo).map(s => { const m = pagos.find(x => x.sedeId === s.sedeId); return { nombre: s.nombre, conJornada: Object.values(s.semana).some(r => r?.length), conModalidad: m ? !!m.vigente : null }; }),
    faltaFirmar: !!firmas?.vigente && !firmas.firmoVigente,
  }) : [];

  return <section className="panel">
    <p className="eyebrow"><Link href="/profesionales">STAFF</Link></p>
    <div className="ficha-staff-cabecera">
      {p.fotoId ? <img src={`/api/public/v1/imagenes/${p.fotoId}?w=320`} alt={`Foto de ${p.nombre}`} className="miniatura retrato" />
        : <div className="miniatura retrato vacia" aria-hidden="true">{`${p.nombre[0] ?? ""}${p.apellido?.[0] ?? ""}`.toUpperCase()}</div>}
      <div>
        <h1>{nombre}</h1>
        <p>{p.puesto ? NOMBRE_PUESTO[p.puesto] : "Puesto sin definir"} · {p.sedes.filter(s => s.activo).map(s => s.nombre).join(" · ") || "Sin sede activa"}</p>
        <p className="ficha-staff-estado">
          <span className={p.activo ? "tag estado-confirmada" : "tag"}>{p.activo ? "Activo" : "Inactivo"}</span>
          {!p.atiendeTurnos && <span className="tag">No atiende turnos</span>}
        </p>
      </div>
    </div>
    {!p.activo && <p className="alerta error">Inactivo: no aparece en la agenda.</p>}
    {p.activo && !p.atiendeTurnos && <p className="ayuda">No aparece en la agenda, la grilla, el tablero ni el portal. Recepción le marca la entrada y la salida, y su jornada sirve para comparar las horas.</p>}
    {p.otrasSedes > 0 && <p className="ayuda">También trabaja en {p.otrasSedes} {p.otrasSedes === 1 ? "sede" : "sedes"} fuera de tu alcance; su jornada allí bloquea esos horarios.</p>}
    {pendientes.length > 0 && <div className="alerta aviso ficha-staff-pendientes"><strong>Falta completar</strong>
      <ul>{pendientes.map(x => <li key={x.texto}><Link href={enlaceFicha(p.id, x.pestana)}>{x.texto}</Link></li>)}</ul></div>}

    {pestanas.length > 1 && <Pestanas base={`/profesionales/${p.id}`} etiqueta={`Ficha de ${nombre}`} items={pestanas.map(x => ({ ruta: RUTA[x], etiqueta: NOMBRE[x] }))} />}
    <CambiosSinGuardar>{children}</CambiosSinGuardar>
  </section>;
}

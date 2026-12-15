import "dotenv/config";
import { hashPassword, validarPassword, verificarPassword } from "@nailnet/domain/credenciales";
import { createDatabase } from "../src/client.ts";
import { agregarTratamientosDemo, cargarImagenesDemo, crearCatalogoDemo } from "./demo-catalogo.ts";
import { crearFixture } from "./fixture.ts";
// Datos sintéticos: nunca en producción. Staging corre con NODE_ENV=production (builds reales), así
// que debe declararse con NAILNET_AMBIENTE=staging además de ALLOW_DEMO_SEED=true.
const ambiente = process.env.NAILNET_AMBIENTE;
const permitido = process.env.ALLOW_DEMO_SEED === "true" && ambiente !== "produccion" && (process.env.NODE_ENV !== "production" || ambiente === "staging");
if (!permitido) throw new Error("Seed demo deshabilitado: requiere ALLOW_DEMO_SEED=true y, si NODE_ENV=production, NAILNET_AMBIENTE=staging. Nunca en NAILNET_AMBIENTE=produccion.");
const db = createDatabase();
try {
  const id = "00000000-0000-4000-8000-000000000001";
  if (await db.organizacion.findUnique({ where: { id } })) console.info("Demo existente; no se modificó la organización.");
  else {
    await crearFixture(db, id);
    // Slug público para probar el portal: /api/public/v1/organizaciones/demo/sedes
    // Nombre de la marca: es lo que firma los emails a clientes («Sicurella · Distrito 57»), no «NailNet».
    await db.organizacion.update({ where: { id }, data: { slug: "demo", nombre: "Sicurella" } });
    console.info("Demo creada (slug «demo»). Usuarios sintéticos sin contraseña.");
  }
  // También se agrega a una demo creada antes del portal, siempre que no tenga catálogo propio.
  if (await db.servicio.count({ where: { organizacionId: id } })) console.info("La demo ya tiene catálogo; no se modificó.");
  else {
    await crearCatalogoDemo(db, id);
    console.info("Catálogo demo creado: servicios, profesionales, horarios y términos para el portal.");
  }
  // Universos de recepción (doc 31): la demo ofrece también tratamientos, para ver las dos pestañas.
  // Una demo ya modificada a mano (sede renombrada, categoría con el mismo nombre) no frena el despliegue.
  try {
    if (await agregarTratamientosDemo(db, id)) console.info("Tratamientos demo creados: masajes y cejas en Centro.");
  } catch (e) { console.warn(`No se agregaron los tratamientos demo: ${e instanceof Error ? e.message : e}`); }
  // Igual que los tratamientos: una demo tocada a mano (fotos quitadas desde el panel, master sin membresía
  // activa) no frena el despliegue. Pasó en staging el 2026-12-14 y dejó trabados dos deploys.
  try {
    const imagenes = await cargarImagenesDemo(db, id);
    if (imagenes) console.info(`Imágenes demo cargadas: ${imagenes}.`);
  } catch (e) { console.warn(`No se cargaron las imágenes demo: ${e instanceof Error ? e.message : e}`); }
  // Contraseña de prueba del master demo, para entrar a staging (y conectar Claude, doc 38) sin email.
  // Solo con DEMO_PASSWORD_MASTER cargada; se reescribe solo si cambió, así no se tocan sesiones en cada deploy.
  const passwordDemo = process.env.DEMO_PASSWORD_MASTER;
  if (passwordDemo) {
    const problema = validarPassword(passwordDemo);
    if (problema) throw new Error(`DEMO_PASSWORD_MASTER no sirve: ${problema}`);
    const master = await db.usuario.findUniqueOrThrow({ where: { email: `master-${id}@example.invalid` }, select: { id: true, passwordHash: true } });
    if (!master.passwordHash || !await verificarPassword(passwordDemo, master.passwordHash)) {
      await db.usuario.update({ where: { id: master.id }, data: { passwordHash: await hashPassword(passwordDemo), passwordActualizadaEn: new Date() } });
      console.info("Contraseña del master demo actualizada desde DEMO_PASSWORD_MASTER.");
    }
  }
} finally { await db.$disconnect(); }

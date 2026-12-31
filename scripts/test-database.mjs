import EmbeddedPostgres from "embedded-postgres";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

// Cluster exclusivo de esta ejecución. Nunca reutiliza una base configurada.
const directory = await mkdtemp(join(tmpdir(), "nailnet-db-test-"));
const password = randomBytes(24).toString("hex");
const port = Number(process.env.TEST_POSTGRES_PORT ?? 55433);
const logs = [];
const pg = new EmbeddedPostgres({
  databaseDir: directory, user: "nailnet", password, port, persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  onLog: () => {}, onError: message => { logs.push(String(message)); },
});
const url = `postgresql://nailnet:${password}@localhost:${port}/nailnet_test`;
async function run(file, args, cwd = process.cwd(), extra = {}) {
  const child = spawn(process.execPath, [file, ...args], {
    cwd, stdio: "inherit", env: { ...process.env, DATABASE_URL: url, TEST_DATABASE_URL: url, ...extra },
  });
  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", code => code === 0 ? resolve() : reject(new Error(`Falló ${file}: ${code}`)));
  });
}
const root = process.cwd();
const database = join(root, "packages/database");
try {
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("nailnet_test");
  await run(join(root, "node_modules/prisma/build/index.js"), ["migrate", "deploy"], database);
  // Reaplicar no debe duplicar migraciones.
  await run(join(root, "node_modules/prisma/build/index.js"), ["migrate", "deploy"], database);
  for (let i = 0; i < 2; i++) await run(join(root, "node_modules/tsx/dist/cli.mjs"), ["prisma/seed.ts"], database, { ALLOW_DEMO_SEED: "true" });
  await run(join(root, "node_modules/tsx/dist/cli.mjs"), ["--test", "tests/foundation.test.ts", "tests/packs.test.ts", "tests/finanzas.test.ts", "tests/cancelar-mail.test.ts", "tests/origen-reserva.test.ts", "tests/agenda-turnos.test.ts", "tests/dashboard.test.ts", "tests/auth.test.ts", "tests/administracion.test.ts", "tests/gestion-usuarios.test.ts", "tests/configuracion.test.ts", "tests/clientes.test.ts", "tests/historial-cliente.test.ts", "tests/catalogo.test.ts", "tests/catalogo-sede.test.ts", "tests/profesionales.test.ts", "tests/disponibilidad.test.ts", "tests/reservas.test.ts", "tests/recepcion.test.ts", "tests/operacion.test.ts", "tests/publico.test.ts", "tests/carrito.test.ts", "tests/imagenes.test.ts", "tests/preguntas-servicio.test.ts", "tests/jobs.test.ts", "tests/meta.test.ts", "tests/pagos.test.ts", "tests/emails.test.ts", "tests/stock.test.ts", "tests/producto-sede.test.ts", "tests/gastos.test.ts", "tests/ventas.test.ts", "tests/cuentas.test.ts", "tests/incidencias.test.ts", "tests/notas-staff.test.ts", "tests/tablero.test.ts", "tests/sentar.test.ts", "tests/agenda-dia.test.ts", "tests/avisos-web.test.ts", "tests/reservas-web-agrupadas.test.ts", "tests/reportes.test.ts", "tests/flexibilidad.test.ts", "tests/cambiar-profesional.test.ts", "tests/sumar-a-reserva.test.ts", "tests/cambiar-servicio.test.ts", "tests/medios-pago.test.ts", "tests/comisiones.test.ts", "tests/liquidaciones.test.ts", "tests/recibos-staff.test.ts", "tests/uniformes.test.ts", "tests/correcciones-profesional.test.ts", "tests/adelantos.test.ts", "tests/solicitudes-adelanto.test.ts", "tests/sueldos.test.ts", "tests/staff-sin-turnos.test.ts", "tests/mis-turnos.test.ts", "tests/consentimiento-staff.test.ts", "tests/cuenta-cliente.test.ts", "tests/gift-cards.test.ts", "tests/gift-cards-online.test.ts", "tests/conciliacion-pagos.test.ts", "tests/facturacion.test.ts", "tests/oauth.test.ts", "tests/mcp-lectura.test.ts", "tests/mcp-escritura.test.ts", "tests/mcp-bitacora.test.ts", "tests/quitar-servicio.test.ts"], database);
} catch (error) {
  console.error(logs.slice(-5).join("\n"));
  throw error;
} finally {
  await pg.stop();
  // Windows puede tardar en liberar los archivos tras detener PostgreSQL.
  const target = resolve(directory);
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("nailnet-db-test-")) throw new Error("Directorio temporal inesperado");
  await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

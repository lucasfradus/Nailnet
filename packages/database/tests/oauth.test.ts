import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AccesoDenegado } from "@nailnet/domain";
import { hashToken } from "@nailnet/domain/credenciales";
import { createDatabase } from "../src/client.ts";
import { crearFixture } from "../prisma/fixture.ts";
import { actualizarSede } from "../src/access.ts";
import { DemasiadosIntentos, establecerPassword } from "../src/auth.ts";
import { cambiarMiPassword } from "../src/cuenta.ts";
import { misPermisos } from "../src/mcp.ts";
import { ErrorOAuth, POLITICA_OAUTH, REDIRECTS_CLAUDE, REDIRECT_CHATGPT, asistenteDeRedirect, canjearCodigo, conexionesClaude, emitirCodigo, registrarCliente, renovarToken, revisarSolicitud, revocarConexion, revocarToken, validarTokenAcceso } from "../src/oauth.ts";
import { conOrigen } from "../src/origen.ts";

// Criterio de aceptación de la etapa 1 del conector MCP (D24, doc 38).

const CLAVE = "clave de prueba suficientemente larga";
const REDIRECT = REDIRECTS_CLAUDE[0]!;
const EMISOR = "https://admin.example.test";
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const oauth = (codigo: string) => (e: unknown) => e instanceof ErrorOAuth && e.codigo === codigo;

test("conector MCP: OAuth, revocación y origen de la auditoría", async (t) => {
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL es obligatoria");
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    const a = await crearFixture(db);
    const otra = await crearFixture(db);
    await establecerPassword(db, a.recepcion.id, CLAVE);
    const cliente = await registrarCliente(db, { metadatos: { client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" }, ip: "192.0.2.1" });

    const solicitud = async (challenge: string) => {
      const r = await revisarSolicitud(db, { client_id: cliente.client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "xyz" }, EMISOR);
      assert.ok(r.ok);
      return r.solicitud;
    };
    const autorizar = async (usuarioId: string, organizacionId = a.org.id) => {
      const { verifier, challenge } = pkce();
      return { code: await emitirCodigo(db, { usuarioId, organizacionId, solicitud: await solicitud(challenge) }), verifier };
    };
    const conectar = async (usuarioId: string) => {
      const { code, verifier } = await autorizar(usuarioId);
      return canjearCodigo(db, { clientId: cliente.client_id, code, codeVerifier: verifier, redirectUri: REDIRECT });
    };

    await t.test("registro: solo las redirect URIs de Claude, siempre como cliente público", async () => {
      assert.equal(cliente.token_endpoint_auth_method, "none");
      assert.deepEqual(cliente.redirect_uris, [REDIRECT]);
      for (const redirect_uris of [["https://otro.example/callback"], [REDIRECT, "https://otro.example/callback"], [], undefined, "https://claude.ai/api/mcp/auth_callback"]) {
        await assert.rejects(registrarCliente(db, { metadatos: { client_name: "X", redirect_uris }, ip: "192.0.2.2" }), oauth("invalid_redirect_uri"));
      }
      // Los intentos rechazados quedan registrados para el límite.
      assert.equal(await db.intentoAcceso.count({ where: { tipo: "OAUTH_REGISTRO", ip: "192.0.2.2", exitoso: false } }), 5);
    });

    await t.test("registro: ChatGPT entra con su URI fija o la de su conector, y nada más de chatgpt.com", async () => {
      const fija = await registrarCliente(db, { metadatos: { redirect_uris: [REDIRECT_CHATGPT] }, ip: "192.0.2.20" });
      assert.equal(fija.client_name, "ChatGPT", "sin client_name, el nombre sale de la redirect URI");
      const porConector = "https://chatgpt.com/connector/oauth/abc_123-XYZ";
      const ambas = await registrarCliente(db, { metadatos: { client_name: "ChatGPT", redirect_uris: [REDIRECT_CHATGPT, porConector] }, ip: "192.0.2.20" });
      assert.deepEqual(ambas.redirect_uris, [REDIRECT_CHATGPT, porConector]);
      assert.equal((await registrarCliente(db, { metadatos: { redirect_uris: [REDIRECT] }, ip: "192.0.2.20" })).client_name, "Claude");
      for (const uri of [
        "https://chatgpt.com/otra/ruta", "https://chatgpt.com/connector/oauth/", "https://chatgpt.com/connector/oauth/a/b",
        "https://chatgpt.com/connector/oauth/a?x=1", "http://chatgpt.com/connector_platform_oauth_redirect",
        "https://chatgpt.com.example/connector_platform_oauth_redirect", `${REDIRECT_CHATGPT}/`,
      ]) {
        await assert.rejects(registrarCliente(db, { metadatos: { redirect_uris: [uri] }, ip: "192.0.2.21" }), oauth("invalid_redirect_uri"), uri);
      }
      // Una solicitud de ChatGPT pasa la revisión y la pantalla la presenta como ChatGPT.
      const r = await revisarSolicitud(db, { client_id: fija.client_id, redirect_uri: REDIRECT_CHATGPT, response_type: "code", code_challenge: pkce().challenge, code_challenge_method: "S256" }, EMISOR);
      assert.ok(r.ok);
      assert.equal(asistenteDeRedirect(r.solicitud.redirectUri), "ChatGPT");
      assert.equal(asistenteDeRedirect(REDIRECT), "Claude");
    });

    await t.test("autorización: cliente o redirect ajenos no redirigen; sin PKCE S256 vuelve con error", async () => {
      const { challenge } = pkce();
      const base = { client_id: cliente.client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256" };
      const ajena = await revisarSolicitud(db, { ...base, redirect_uri: "https://otro.example/callback" }, EMISOR);
      assert.ok(!ajena.ok && !ajena.redirigir);
      const otraDeClaude = await revisarSolicitud(db, { ...base, redirect_uri: REDIRECTS_CLAUDE[1] }, EMISOR);
      assert.ok(!otraDeClaude.ok && !otraDeClaude.redirigir, "una URI de Claude que el cliente no registró tampoco vale");
      const desconocido = await revisarSolicitud(db, { ...base, client_id: randomUUID() }, EMISOR);
      assert.ok(!desconocido.ok && !desconocido.redirigir);
      const plano = await revisarSolicitud(db, { ...base, code_challenge_method: "plain", state: "abc" }, EMISOR);
      assert.ok(!plano.ok && plano.redirigir);
      const url = new URL(plano.redirigir);
      assert.equal(url.origin + url.pathname, REDIRECT);
      assert.equal(url.searchParams.get("error"), "invalid_request");
      assert.equal(url.searchParams.get("state"), "abc");
      assert.equal(url.searchParams.get("iss"), EMISOR, "RFC 9207: los errores también llevan iss");
      const sinChallenge = await revisarSolicitud(db, { ...base, code_challenge: undefined }, EMISOR);
      assert.ok(!sinChallenge.ok && sinChallenge.redirigir);
    });

    await t.test("organización ajena denegada al emitir el código", async () => {
      const { challenge } = pkce();
      await assert.rejects(emitirCodigo(db, { usuarioId: a.admin.id, organizacionId: otra.org.id, solicitud: await solicitud(challenge) }), AccesoDenegado);
      assert.equal(await db.codigoOAuth.count({ where: { organizacionId: otra.org.id } }), 0);
    });

    await t.test("canje: tokens opacos, solo el hash en la base, y acceso con usuario y organización", async () => {
      const r = await conectar(a.admin.id);
      assert.equal(r.token_type, "Bearer");
      assert.equal(r.expires_in, 3600);
      assert.equal(await db.tokenOAuth.count({ where: { tokenHash: { in: [r.access_token, r.refresh_token] } } }), 0);
      assert.equal(await db.tokenOAuth.count({ where: { tokenHash: { in: [hashToken(r.access_token), hashToken(r.refresh_token)] } } }), 2);
      const acceso = await validarTokenAcceso(db, r.access_token);
      assert.equal(acceso?.usuarioId, a.admin.id);
      assert.equal(acceso?.organizacionId, a.org.id);
      // El de renovación no sirve como acceso.
      assert.equal(await validarTokenAcceso(db, r.refresh_token), null);
      // Queda en la auditoría de la organización.
      assert.equal(await db.auditLog.count({ where: { organizacionId: a.org.id, actorId: a.admin.id, accion: "mcp.conectar" } }), 1);
    });

    await t.test("PKCE incorrecto rechazado, y el código queda consumido", async () => {
      const { code, verifier } = await autorizar(a.admin.id);
      await assert.rejects(canjearCodigo(db, { clientId: cliente.client_id, code, codeVerifier: pkce().verifier, redirectUri: REDIRECT }), oauth("invalid_grant"));
      await assert.rejects(canjearCodigo(db, { clientId: cliente.client_id, code, codeVerifier: verifier, redirectUri: REDIRECT }), oauth("invalid_grant"));
    });

    await t.test("código de un solo uso: reusarlo revoca lo que se emitió con él", async () => {
      const { code, verifier } = await autorizar(a.admin.id);
      const entrada = { clientId: cliente.client_id, code, codeVerifier: verifier, redirectUri: REDIRECT };
      const r = await canjearCodigo(db, entrada);
      assert.ok(await validarTokenAcceso(db, r.access_token));
      await assert.rejects(canjearCodigo(db, entrada), oauth("invalid_grant"));
      assert.equal(await validarTokenAcceso(db, r.access_token), null);
      await assert.rejects(renovarToken(db, { clientId: cliente.client_id, refreshToken: r.refresh_token }), oauth("invalid_grant"));
    });

    await t.test("canje simultáneo del mismo código: gana uno solo", async () => {
      const { code, verifier } = await autorizar(a.admin.id);
      const entrada = { clientId: cliente.client_id, code, codeVerifier: verifier, redirectUri: REDIRECT };
      const carrera = await Promise.allSettled([canjearCodigo(db, entrada), canjearCodigo(db, entrada)]);
      assert.equal(carrera.filter(r => r.status === "fulfilled").length, 1);
    });

    await t.test("código vencido, de otro cliente o con otra redirect URI no sirve", async () => {
      const vencido = await autorizar(a.admin.id);
      await db.codigoOAuth.updateMany({ where: { codigoHash: hashToken(vencido.code) }, data: { createdAt: new Date(Date.now() - 120_000), expiraEn: new Date(Date.now() - 60_000) } });
      await assert.rejects(canjearCodigo(db, { clientId: cliente.client_id, code: vencido.code, codeVerifier: vencido.verifier }), oauth("invalid_grant"));

      const otroCliente = await registrarCliente(db, { metadatos: { redirect_uris: REDIRECTS_CLAUDE }, ip: "192.0.2.3" });
      const ajeno = await autorizar(a.admin.id);
      await assert.rejects(canjearCodigo(db, { clientId: otroCliente.client_id, code: ajeno.code, codeVerifier: ajeno.verifier }), oauth("invalid_grant"));

      const redirect = await autorizar(a.admin.id);
      await assert.rejects(canjearCodigo(db, { clientId: cliente.client_id, code: redirect.code, codeVerifier: redirect.verifier, redirectUri: REDIRECTS_CLAUDE[1] }), oauth("invalid_grant"));
      await assert.rejects(canjearCodigo(db, { clientId: "no-es-uuid", code: redirect.code, codeVerifier: redirect.verifier }), oauth("invalid_client"));
    });

    await t.test("rotación de la renovación; reusar una ya usada revoca toda la conexión", async () => {
      const r1 = await conectar(a.admin.id);
      const r2 = await renovarToken(db, { clientId: cliente.client_id, refreshToken: r1.refresh_token });
      assert.notEqual(r2.refresh_token, r1.refresh_token);
      assert.notEqual(r2.access_token, r1.access_token);
      assert.ok(await validarTokenAcceso(db, r2.access_token));
      // El token copiado vuelve a presentarse: se revoca la familia completa.
      await assert.rejects(renovarToken(db, { clientId: cliente.client_id, refreshToken: r1.refresh_token }), oauth("invalid_grant"));
      assert.equal(await validarTokenAcceso(db, r2.access_token), null);
      assert.equal(await validarTokenAcceso(db, r1.access_token), null);
      await assert.rejects(renovarToken(db, { clientId: cliente.client_id, refreshToken: r2.refresh_token }), oauth("invalid_grant"));
    });

    await t.test("renovación vencida o de otro cliente no sirve", async () => {
      const r = await conectar(a.admin.id);
      const otroCliente = await registrarCliente(db, { metadatos: { redirect_uris: [REDIRECT] }, ip: "192.0.2.3" });
      await assert.rejects(renovarToken(db, { clientId: otroCliente.client_id, refreshToken: r.refresh_token }), oauth("invalid_grant"));
      await db.tokenOAuth.updateMany({ where: { tokenHash: hashToken(r.refresh_token) }, data: { createdAt: new Date(Date.now() - POLITICA_OAUTH.renovacionMs - 2000), expiraEn: new Date(Date.now() - 1000) } });
      await assert.rejects(renovarToken(db, { clientId: cliente.client_id, refreshToken: r.refresh_token }), oauth("invalid_grant"));
    });

    await t.test("token revocado corta en la siguiente llamada (endpoint de revocación)", async () => {
      const r = await conectar(a.admin.id);
      assert.ok(await validarTokenAcceso(db, r.access_token));
      // Revocar con otro client_id no hace nada.
      await revocarToken(db, { token: r.refresh_token, clientId: randomUUID() });
      assert.ok(await validarTokenAcceso(db, r.access_token));
      await revocarToken(db, { token: r.refresh_token, clientId: cliente.client_id });
      assert.equal(await validarTokenAcceso(db, r.access_token), null);
      await assert.rejects(renovarToken(db, { clientId: cliente.client_id, refreshToken: r.refresh_token }), oauth("invalid_grant"));
      // Un token desconocido no falla: RFC 7009 responde igual.
      await revocarToken(db, { token: randomBytes(32).toString("base64url") });
    });

    await t.test("«Mi cuenta»: lista las conexiones y revocar una corta en la siguiente llamada", async () => {
      const r = await conectar(a.franquiciado.id);
      const conexiones = await conexionesClaude(db, a.franquiciado.id);
      assert.equal(conexiones.length, 1);
      assert.equal(conexiones[0]!.organizacion, a.org.nombre);
      assert.equal(conexiones[0]!.cliente, "Claude");
      // Otro usuario no puede revocar la conexión ajena aunque conozca la familia.
      assert.equal(await revocarConexion(db, a.admin.id, conexiones[0]!.familia), 0);
      assert.ok(await validarTokenAcceso(db, r.access_token));
      assert.equal(await revocarConexion(db, a.franquiciado.id, conexiones[0]!.familia), 2);
      assert.equal(await validarTokenAcceso(db, r.access_token), null);
      assert.deepEqual(await conexionesClaude(db, a.franquiciado.id), []);
      assert.equal(await db.auditLog.count({ where: { actorId: a.franquiciado.id, accion: "mcp.desconectar" } }), 1);
    });

    await t.test("usuario desactivado o sin membresía corta en la siguiente llamada", async () => {
      const r = await conectar(a.master.id);
      assert.ok(await validarTokenAcceso(db, r.access_token));
      await db.usuario.update({ where: { id: a.master.id }, data: { activo: false } });
      assert.equal(await validarTokenAcceso(db, r.access_token), null);
      // Reactivarlo no revive la conexión: quedó revocada.
      await db.usuario.update({ where: { id: a.master.id }, data: { activo: true } });
      assert.equal(await validarTokenAcceso(db, r.access_token), null);
      await assert.rejects(renovarToken(db, { clientId: cliente.client_id, refreshToken: r.refresh_token }), oauth("invalid_grant"));

      const m = await conectar(a.master.id);
      await db.membresiaOrganizacion.update({ where: { organizacionId_usuarioId: { organizacionId: a.org.id, usuarioId: a.master.id } }, data: { activo: false } });
      assert.equal(await validarTokenAcceso(db, m.access_token), null);
      await db.membresiaOrganizacion.update({ where: { organizacionId_usuarioId: { organizacionId: a.org.id, usuarioId: a.master.id } }, data: { activo: true } });
    });

    await t.test("cambiar la contraseña corta las conexiones con Claude", async () => {
      const r = await conectar(a.recepcion.id);
      const sesion = await db.sesion.create({ data: { usuarioId: a.recepcion.id, tokenHash: hashToken(randomBytes(32).toString("base64url")), expiraEn: new Date(Date.now() + 3600_000) } });
      await cambiarMiPassword(db, a.recepcion.id, sesion.id, { actual: CLAVE, nueva: "otra clave suficientemente larga" });
      assert.equal(await validarTokenAcceso(db, r.access_token), null);
    });

    await t.test("límite de intentos fallidos en /oauth/token, por IP y por cliente", async () => {
      const ip = "203.0.113.50";
      const basura = () => randomBytes(32).toString("base64url");
      for (let i = 0; i < POLITICA_OAUTH.maxFallosTokenPorIp; i++) {
        await assert.rejects(canjearCodigo(db, { clientId: randomUUID(), code: basura(), codeVerifier: basura(), ip }), oauth("invalid_grant"));
      }
      await assert.rejects(canjearCodigo(db, { clientId: randomUUID(), code: basura(), codeVerifier: basura(), ip }), DemasiadosIntentos);
      // Bloqueado incluso con un código válido, dentro de la ventana.
      const { code, verifier } = await autorizar(a.admin.id);
      await assert.rejects(canjearCodigo(db, { clientId: cliente.client_id, code, codeVerifier: verifier, ip }), DemasiadosIntentos);

      const clientId = randomUUID();
      for (let i = 0; i < POLITICA_OAUTH.maxFallosTokenPorCliente; i++) {
        await assert.rejects(renovarToken(db, { clientId, refreshToken: basura() }), oauth("invalid_grant"));
      }
      await assert.rejects(renovarToken(db, { clientId, refreshToken: basura() }), DemasiadosIntentos);
    });

    await t.test("límite de registros por IP", async () => {
      const ip = "203.0.113.60";
      for (let i = 0; i < POLITICA_OAUTH.maxRegistrosPorIp; i++) await registrarCliente(db, { metadatos: { redirect_uris: [REDIRECT] }, ip });
      await assert.rejects(registrarCliente(db, { metadatos: { redirect_uris: [REDIRECT] }, ip }), DemasiadosIntentos);
    });

    await t.test("mis_permisos: rol, sedes y qué puede hacer según access.ts", async () => {
      const admin = await misPermisos(db, a.admin.id, a.org.id);
      assert.deepEqual(admin.roles, [{ rol: "Administración de sede", alcance: "la sede Centro" }]);
      assert.deepEqual(admin.sedes, ["Centro"]);
      assert.ok(admin.puede.includes("Cambiar precio, duración y seña de los servicios en la sede"));
      assert.ok(admin.noPuede.includes("Administrar el catálogo general de servicios"));

      const recepcion = await misPermisos(db, a.recepcion.id, a.org.id);
      assert.deepEqual(recepcion.sedes, ["Centro", "Norte"]);
      assert.ok(recepcion.puede.includes("Editar datos de contacto y observaciones de las clientas"));
      assert.ok(recepcion.noPuede.includes("Cambiar precio, duración y seña de los servicios en la sede"));

      const profesional = await misPermisos(db, a.profesional.id, a.org.id);
      assert.deepEqual(profesional.sedes, []);
      assert.ok(profesional.puede.includes("Ver tus propias comisiones"));

      await assert.rejects(misPermisos(db, a.admin.id, otra.org.id), AccesoDenegado);
    });

    await t.test("auditoría: origen MCP dentro del conector, PANEL fuera", async () => {
      await conOrigen("MCP", () => actualizarSede(db, a.master.id, a.org.id, a.centro.id, { direccion: "Av. Siempre Viva 742" }));
      await actualizarSede(db, a.master.id, a.org.id, a.centro.id, { direccion: "Av. Siempre Viva 744" });
      const registros = await db.auditLog.findMany({ where: { entidadId: a.centro.id, accion: "sede.actualizar" }, orderBy: { createdAt: "asc" }, select: { origen: true } });
      assert.deepEqual(registros.map(r => r.origen), ["MCP", "PANEL"]);
    });
  } finally { await db.$disconnect(); }
});

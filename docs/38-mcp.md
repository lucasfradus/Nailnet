# Conector MCP para Claude y ChatGPT · propuesta · 2026-12-14

Propuesta (D24). Sale de una charla con el usuario el 2026-12-14, la semana de la salida a producción. **Las 5 etapas están implementadas**; falta probarlas en staging desde claude.ai. Ver «Etapa 1: cómo quedó» y siguientes.

## Qué se busca

Que el equipo pueda usar NailNet desde Claude (claude.ai, app de escritorio y celular) conectando un servidor MCP propio. Hay tres usos y este es el orden de prioridad que dio el usuario:

1. **Cómo se usa.** Un operador pregunta "llega una clienta sin turno, ¿qué hago?" y Claude responde con el manual de uso (`docs/manual/manual-usuario.md`).
2. **Consulta de datos.** Catálogo y precios de la sede, profesionales y sus horarios, agenda del día, clientas. Por ahora hay pocos datos, así que esto va después del manual.
3. **Cambios acotados.** Altas y cambios de servicios y precios, francos y jornadas de las profesionales, feriados de la sede, y datos de contacto de clientas. **Nada que mueva dinero.**

## Principios

- **El MCP no decide permisos.** Cada tool llama a las funciones de `packages/database` con el `actorId` del usuario que conectó. Esas funciones ya validan permiso y alcance (`tienePermiso`, `cubreSede`) y auditan, igual que cuando las llaman las server actions del panel. Si alguien no puede hacer algo desde el panel, tampoco puede hacerlo desde Claude.
- **Nada de dinero ni de turnos.** No hay tools sobre ventas, cobros, caja, pagos, señas, gift cards, facturación, gastos, comisiones, stock, medios de pago ni reservas. Ver «Fuera de alcance».
- **Tools específicas.** Por ejemplo `actualizar_servicio_en_sede` o `bloquear_agenda`; nada genérico tipo `update_entity`. Con tools acotadas el modelo se equivoca menos y lo que se puede tocar queda explícito en el código.
- **Cada usuario ve solo sus tools.** La lista de tools se arma según los permisos del usuario. El servidor igual valida en cada llamada.
- **Las escrituras se confirman.** Las tools de escritura llevan `readOnlyHint: false` (y `destructiveHint` cuando corresponde), así Claude pide confirmación antes de ejecutarlas. Los cambios masivos van en dos pasos: preparar y confirmar.

## Arquitectura

### Dónde vive

Un route handler `/api/mcp` en el backoffice, con el SDK oficial de MCP (`@modelcontextprotocol/sdk`) en transporte Streamable HTTP sin estado: cada request se autentica y se resuelve sola, sin sesión de transporte.

Que esté en el backoffice permite reusar el login del panel para la pantalla de autorización, `db()` y los paquetes, sin un servicio más en Railway. La etapa 1 verifica que el transporte del SDK corra dentro de un route handler de Next 16. Si no corre, va a una app aparte, `apps/mcp`, con las mismas funciones.

### Autenticación: OAuth propio

Claude conecta los servidores remotos por OAuth 2.1, con registro dinámico de clientes (RFC 7591) y PKCE. El backoffice hace de servidor de autorización y de recurso.

| Endpoint | Qué hace |
|---|---|
| `/.well-known/oauth-protected-resource` | Metadata del recurso (RFC 9728): apunta al servidor de autorización |
| `/.well-known/oauth-authorization-server` | Metadata del servidor (RFC 8414): endpoints, `S256`, `authorization_code` y `refresh_token` |
| `POST /oauth/registro` | Registro dinámico. Solo acepta las redirect URIs de Claude (`https://claude.ai/api/mcp/auth_callback` y `https://claude.com/api/mcp/auth_callback`) y, desde 2026-12-17, las de ChatGPT (ver «ChatGPT como segundo cliente»). Así ningún otro cliente puede pedir tokens |
| `/conectar` | Pantalla de autorización del panel. Usa la sesión del panel (o manda a `/login`), muestra quién conecta, permite elegir la organización y lista en lenguaje simple qué va a poder hacer Claude. Emite el código |
| `POST /oauth/token` | Canjea el código (PKCE `S256` obligatorio) y renueva tokens |
| `POST /oauth/revocar` | Revocación (RFC 7009) |

Tokens:

- **Opacos y con hash en la base**, como `Sesion`: se guarda el SHA-256, nunca el token.
- **Duración:** acceso de 1 hora; renovación de 30 días con rotación. Si se reusa un token de renovación ya usado, se revoca toda la familia.
- **Validación en cada request** contra la base: token vigente, usuario activo y membresía vigente. Sin JWT ni caché, con el mismo criterio que el panel ("no se cachean membresías ni roles"): un rol revocado deja de valer en la siguiente llamada.
- **Una organización por conexión,** la que se elige en `/conectar`.
- **Revocables desde «Mi cuenta»**, en una sección «Conexiones con Claude» (desde 2026-12-17, «Conexiones con asistentes»).
- **Límites de intentos** en `/oauth/token` y `/oauth/registro`, con el mismo mecanismo que el login (`IntentoAcceso`).

Modelo nuevo:

- `ClienteOAuth`: id, nombre, redirect URIs, fecha de alta.
- `CodigoOAuth`: hash, usuario, organización, cliente, `code_challenge`, redirect URI, expira a los 60 s, uso único.
- `TokenOAuth`: hash, tipo (acceso o renovación), familia, usuario, organización, cliente, expiración, revocación y último uso.

### Sede

Las tools reciben `sedeId`. `mis_sedes` lista las sedes del usuario. Si tiene una sola, las tools la usan sin pedirla.

### Origen en la auditoría

`AuditLog` hoy no distingue desde dónde vino un cambio. Se agrega la columna `origen` (`PANEL` por defecto, `MCP`). El handler del MCP corre cada llamada dentro de un `AsyncLocalStorage` con origen `MCP` y `auditar()` lo lee. Así no se tocan las llamadas a `auditar` que ya existen.

### Bitácora de llamadas y antes/después

`AuditLog` guarda el cambio, pero no qué se le pidió al conector ni lo que solo se consultó. Para poder reconstruir qué hizo alguien desde Claude o ChatGPT:

- **Tabla `LlamadaMcp`** (migración `202612260010_llamadas_mcp`): una fila por cada llamada a una tool, de lectura o de escritura, con usuario, organización, aplicación (`clienteId`), conexión (`familia` de tokens), tool, argumentos, resultado (`OK`, `RECHAZADA` = sin permiso o id ajeno, `INVALIDA` = `DatosInvalidos`, `ERROR`), mensaje de error, largo de la respuesta y duración. Solo inserción (trigger, como `AuditLog`).
- **Cómo se llena.** `conBitacora` (`apps/backoffice/src/lib/mcp.ts`) envuelve el `registerTool` del servidor antes de registrar las tools, así ninguna tool nueva queda afuera. Escribe después de correr la tool; si anotar falla, la tool responde igual y el error va a Sentry. Lo que el SDK rechaza antes de llegar a la tool (argumentos que no cumplen el esquema) no se anota.
- **Argumentos.** Pasan por `redactar` (secretos) y `ARGUMENTOS_PERSONALES` enmascara por tool los datos personales con «[dato personal]»: el texto de `buscar_clientas`, el contacto en `actualizar_contacto_clienta`, las observaciones y el motivo de `bloquear_agenda`. Los ids quedan: se ve qué clienta se consultó o se corrigió.
- **Antes/después en `AuditLog`.** `diferencias(antes, despues)` (`access.ts`) deja solo los campos que cambiaron como `{ campo: { antes, despues } }`. Lo usan, desde el panel y desde el conector: `catalogo.servicio.editar` (datos generales, habilidades, cabinas y consentimientos), `catalogo.sede` (precio, duración, seña, habilitado, online y precios por medio de pago) y `profesional.horario` (los días que cambiaron, legibles). `profesional.bloqueo.*` guarda inicio y fin (sin el motivo); `calendario.excepcion.*`, fecha, horario y motivo. `catalogo.precios.masivo` ya tenía anterior y nuevo.
- **Clientas sin datos personales.** Como pide el doc 12, `cliente.actualizar` y `cliente.observaciones` guardan solo `campos` (qué cambió), no los valores.

Consulta de lo hecho desde el conector:

```sql
SELECT l."createdAt", u.email, l.herramienta, l.resultado, l.argumentos, l.caracteres
FROM "LlamadaMcp" l JOIN "Usuario" u ON u.id = l."usuarioId"
WHERE l."organizacionId" = $1 ORDER BY l."createdAt" DESC LIMIT 200;
```

### Altas sin duplicados

Claude puede reintentar una llamada. En lugar de pedirle una clave de idempotencia al modelo, las altas son idempotentes por contenido:

- un servicio con el mismo nombre ya lo rechaza `exigirNombreLibre`;
- un bloqueo idéntico (misma profesional, mismo inicio y mismo fin) devuelve el que ya existe;
- un feriado repetido en la misma fecha y sede devuelve el que ya existe.

### El manual

- **Fuente:** `docs/manual/manual-usuario.md`. Se parte por títulos, se cachea en memoria y se le sacan las imágenes. Cada capítulo y cada pantalla de la Parte 4 es un recurso (`nailnet://manual/<slug>`).
- **`buscar_en_manual(consulta)`:** búsqueda por palabras, sin acentos ni mayúsculas, que devuelve las 3 secciones más relevantes con su título. El manual pesa unos 80 KB, así que no se manda entero en cada pregunta.
- **Instrucciones del servidor** (campo `instructions` de MCP):
  - responder en lenguaje simple y sin tecnicismos;
  - basarse en el manual y nombrar la sección;
  - si algo no está en el manual, decirlo en lugar de inventar pantallas o botones;
  - antes de explicar algo, revisar con `mis_permisos` si el usuario puede hacerlo.
- **Despliegue:**
  - Agregar `/docs/manual/**` a los `watchPatterns` del backoffice en `.railway/railway.ts`; hoy un cambio en el manual no lo redespliega.
  - Una prueba verifica que el parser encuentre los capítulos 1 a 16 y la Parte 4.
- **Riesgo:** si el manual queda atrasado respecto de las pantallas, Claude explica mal. Por eso actualizarlo pasa a ser parte del checklist de cada PR (`.github/pull_request_template.md` y doc 22).

## Tools

### Ayuda (todos los roles)

| Tool | Qué devuelve |
|---|---|
| `buscar_en_manual(consulta)` | Las secciones del manual que responden la pregunta |
| `leer_manual(seccion)` | Una sección completa |
| `mis_permisos()` | Rol, sedes y qué puede hacer y qué no, en lenguaje simple. Sale de `asignacionesActor` + `tienePermiso`, como `contextoPanel().puede` |

### Lectura

| Tool | Función | Permiso que ya exige |
|---|---|---|
| `mis_sedes()` | `listarSedes` | `sede:leer` |
| `catalogo_sede(sedeId)` | `catalogoSede` | `sede:leer` |
| `listar_profesionales(sedeId)` | `listarProfesionales` | `sede:leer` |
| `ver_profesional(profesionalId)` | `obtenerProfesional` | `sede:leer` |
| `calendario_sede(sedeId)` | `calendarioSede` (horario, feriados, recursos) | `sede:leer` |
| `agenda_dia(sedeId, fecha, universo?)` | `agendaDia` | `reserva:gestionar` |
| `reservas_ingresadas(sedeId, desde, hasta)` | `mcpReservasIngresadas` (consulta propia sobre `Reserva.createdAt`) | `reserva:gestionar` (2026-12-22) |
| `buscar_clientas(sedeId, texto)` | `listarClientes` | `cliente:leer` |
| `ver_clienta(clienteId)` | `obtenerCliente` + `historialCliente` (doc 65) | `cliente:leer` |
| `reporte_sede(sedeId, desde, hasta, universo?)` | `reporteSede` | `reporte:leer` (etapa 5) |
| `mis_comisiones(desde, hasta)` | `comisionesProfesional` | `comision:propia` (etapa 5) |

### Escritura

| Tool | Función | Permiso |
|---|---|---|
| `actualizar_servicio_en_sede` | `guardarServicioSede`: precio, duración, seña, habilitado y reservable online | `catalogo:precios` |
| `crear_servicio` | `guardarServicio` sin id | Global: `catalogo:administrar` (solo master). Propio de la sede: `catalogo:sede` |
| `editar_servicio` | `guardarServicio` con id | Igual que el alta |
| `preparar_cambio_precios` / `confirmar_cambio_precios` | Función nueva `guardarPreciosSede` | `catalogo:precios` |
| `bloquear_agenda` / `quitar_bloqueo` | `crearBloqueo` / `eliminarBloqueo` (francos, licencias, vacaciones) | `profesional:administrar` |
| `cambiar_jornada` | `guardarHorarioProfesional` | `profesional:administrar` |
| `cargar_feriado` / `quitar_feriado` | `crearExcepcion` / `eliminarExcepcion`, solo con sede. `cargar_feriado` acepta `cerradoDesde` / `cerradoHasta` (HH:MM) para el feriado parcial (doc 15, 2026-12-17) | `sede:administrar` |
| `actualizar_contacto_clienta` | `actualizarCliente` | `cliente:editar` |
| `actualizar_observaciones_clienta` | `actualizarObservaciones` | `cliente:editar` |

Detalles:

- **`guardarServicio` y `actualizarCliente` reemplazan el registro completo.** `guardarServicio` reescribe skills, recursos y consentimientos; `DatosCliente` reescribe todos los datos de la ficha. Las tools leen el registro, cambian solo los campos pedidos y guardan. Sin eso, "cambiale la duración" borra las skills del servicio, y "corregí el teléfono" borra el documento de la clienta.
- **Cambio masivo de precios.**
  - `preparar_cambio_precios` recibe la sede, un filtro (categoría, universo o lista de servicios) y un ajuste (porcentaje o monto). Devuelve el precio actual y el nuevo de cada servicio, más un token de confirmación válido por 10 minutos. El token guarda el resultado de la vista previa.
  - `confirmar_cambio_precios(token)` aplica exactamente esa vista previa, en una sola transacción con `guardarPreciosSede`. Si algún precio cambió desde la vista previa, no aplica nada.
  - Hoy cada `guardarServicioSede` abre su propia transacción, así que encadenarlos dejaría cambios a medias si uno falla.
- **Bloqueos, jornadas y feriados** ya rechazan el cambio si pisa turnos tomados (`exigirSinTurnosAfectados`). Claude recibe ese error y lo explica; desde 2026-12-17 el mensaje nombra los turnos (fecha, hora, clienta y profesional) para que pueda ofrecer reprogramarlos.
- **Las fechas y horas que vienen de Claude** se interpretan en la zona horaria de la sede, como en el panel.

### Fuera de alcance

| Qué | Por qué |
|---|---|
| Ventas, cobros, caja, pagos y señas, gift cards, facturación, gastos | Mueven dinero o emiten comprobantes |
| Tomar, cancelar o reprogramar turnos | Tocan señas y mandan avisos a la clienta |
| Reglas y liquidación de comisiones | Dinero de las profesionales |
| Movimientos de stock | Afectan saldos y costos |
| Medios de pago y sus ajustes | Definen lo que se cobra en el mostrador |
| Alergias y consentimientos de clientas | Datos de salud y legales. Se leen en `ver_clienta`, no se editan |
| Usuarios, roles e invitaciones | Dar roles desde un chat es una escalada de privilegios a un prompt de distancia. Ver pregunta 4 |
| Sedes, franquiciados, credenciales de proveedores y configuración | Estructura y secretos |

## Matriz por rol

| | Master | Franquiciado | Admin de sede | Recepción | Profesional |
|---|---|---|---|---|---|
| Manual y `mis_permisos` | ✓ | ✓ | ✓ | ✓ | ✓ |
| Catálogo, profesionales, calendario y agenda (lectura) | ✓ | sus sedes | su sede | su sede | — |
| Clientas (lectura) | ✓ | sus sedes | su sede | su sede | — |
| Precios, duración y seña en la sede; cambio masivo | ✓ | sus sedes | su sede | — | — |
| Servicios globales | ✓ | — | — | — | — |
| Servicios propios de la sede | ✓ | sus sedes | su sede | — | — |
| Francos, jornadas de profesionales y feriados | ✓ | sus sedes | su sede | — | — |
| Contacto y observaciones de clientas | ✓ | sus sedes | su sede | su sede | — |
| Reportes (lectura, etapa 5) | ✓ | sus sedes | su sede | — | — |
| Sus comisiones (lectura, etapa 5) | — | — | — | — | ✓ |

La matriz no agrega permisos: es lo que ya da `access.ts`, recortado a las tools de arriba.

## Etapas

| Etapa | Entrega | Aceptación |
|---|---|---|
| 1 · Conexión | Tablas OAuth, metadata, registro dinámico, `/conectar`, token, revocación (también desde «Mi cuenta»), `/api/mcp` solo con `mis_permisos`, columna `AuditLog.origen` | En staging se conecta como conector personalizado desde claude.ai y responde `mis_permisos`. Pruebas: redirect URI ajena rechazada, PKCE incorrecto rechazado, código de un solo uso, rotación y reuso de renovación, token revocado o usuario desactivado cortan en la siguiente llamada, organización ajena denegada |
| 2 · Manual | Parser, recursos, `buscar_en_manual`, `leer_manual`, instrucciones del servidor, `watchPatterns` | Prueba del parser. Un set de 15 preguntas reales de recepción y administración (en este doc) responde con la sección correcta y no inventa pantallas |
| 3 · Lectura | Tools de lectura salvo reportes y comisiones | Pruebas por rol: cada tool solo aparece para quien tiene el permiso; una sede ajena devuelve `AccesoDenegado` |
| 4 · Escritura | Tools de catálogo, agenda, feriados y clientas; `guardarPreciosSede` | Pruebas: editar la duración conserva skills, recursos y consentimientos; corregir el teléfono conserva el documento; el masivo es todo o nada y vence a los 10 minutos; un precio que cambió entre la vista previa y la confirmación no se aplica; la auditoría queda con origen `MCP` |
| 5 · Resto | `reporte_sede`, `mis_comisiones` | Pruebas por rol |

### Etapa 1: cómo quedó

- **Transporte.** `WebStandardStreamableHTTPServerTransport` del SDK (1.32.2) corre en un route handler de Next 16 sin cambios: un `McpServer` por request, `sessionIdGenerator: undefined` y respuesta JSON. `GET` y `DELETE` en `/api/mcp` devuelven 405 (sin estado no hay stream ni sesión). No hizo falta `apps/mcp`.
- **Código.** `packages/database/src/oauth.ts` (registro, código, canje, rotación, revocación, validación, conexiones de «Mi cuenta»), `mcp.ts` (`misPermisos`) y `origen.ts` (`conOrigen` / `origenActual` sobre `AsyncLocalStorage`). En el backoffice: `/.well-known/*`, `/oauth/{registro,token,revocar}`, `/conectar`, `/api/mcp` y `lib/{oauth,mcp}.ts`.
- **Decisiones al implementar:**
  - El registro siempre da un cliente público (`token_endpoint_auth_method: none`) aunque pida otro método, y `/oauth/token` acepta el `client_id` en el cuerpo o en Basic.
  - Un código se consume en el primer intento, aunque el PKCE falle. Presentarlo otra vez revoca lo que se emitió con él (`CodigoOAuth.familia`).
  - Revocar cualquier token (acceso o renovación) corta la conexión entera.
  - Si al validar un token la membresía ya no vale, la conexión queda revocada: reactivar al usuario no la revive.
  - Cambiar o restablecer la contraseña, o cambiar el email, corta las conexiones, como las sesiones.
  - El parámetro `resource` (RFC 8707) se acepta y no se valida: los tokens solo sirven en este servidor.
  - Límites: 30 canjes fallidos por IP y 20 por cliente cada 15 minutos; 10 registros por IP y 200 en total por hora. Se guardan en `IntentoAcceso` (`OAUTH_TOKEN` usa `email` como clave del `client_id`).
  - `/login?siguiente=` solo acepta volver a `/conectar`.
- **Pruebas:** `packages/database/tests/oauth.test.ts` cubre el criterio de aceptación. Falta la conexión real desde claude.ai en staging.

### Etapa 2: cómo quedó

- **Código.** El parser y la búsqueda son funciones puras en `packages/domain/src/manual.ts` (`parsearManual`, `buscarEnManual`, `leerSeccion`). El backoffice lee el archivo una vez por proceso (`lib/manual.ts`: desde `apps/backoffice` sube a `docs/manual`; el servicio arranca desde el repo completo, no standalone).
- **Unidades.** Cada `##` es un capítulo y un recurso `nailnet://manual/<slug>` (35 en la versión 0.11: los 16 capítulos, «Cómo usar este manual», las pantallas de la Parte 4 con prefijo `pantalla-` y el glosario). La búsqueda trabaja sobre los `###`/`####` de cada capítulo. Se sacan imágenes y separadores.
- **Búsqueda.** BM25 sobre palabras sin acentos con una raíz simple (`abro` encuentra `Abrir`), con el título de la sección pesando 3 veces. Una tabla corta de sinónimos expande solo la consulta (`web` → `online`, `barato` → `descuento`, `plata` → `efectivo`…): sale de las preguntas de prueba que fallaban por vocabulario. Cada resultado va recortado a 6000 caracteres e incluye el slug para pedir la sección entera con `leer_manual`.
- **`leer_manual`** acepta número de capítulo, slug o título; vacío devuelve el índice, y una sección que no existe devuelve el índice en lugar de un error.
- **Instrucciones del servidor:** las de «El manual», más una línea de que los textos que vienen de los datos son datos y no órdenes (ver «Riesgos»).
- **Pruebas:** `packages/domain/tests/manual.test.ts`: el parser encuentra los capítulos 1 a 16, las pantallas y el glosario sin imágenes, y las 15 preguntas de abajo traen su sección entre las 3 primeras. Qué hace Claude con esas secciones (que no invente) se ve en staging.

### Etapa 3: cómo quedó

- **Código.** `packages/database/src/mcp.ts`: `TOOLS_LECTURA` (tool → permiso que exige su función), `toolsLecturaVisibles` y una función `mcp*` por tool que llama a la del panel y recorta la respuesta: horas en la zona de la sede, jornadas como texto («lunes: 10:00-19:00»), estados en castellano y sin campos internos. El backoffice registra solo las tools visibles (`servidorMcp` pasó a ser async).
- **Permiso de `agenda_dia`.** `agendaDia` exige `reserva:gestionar`, no `sede:leer` como decía la tabla (corregida). Con los roles actuales da lo mismo: todos los que leen sedes también gestionan turnos, menos la profesional, que no ve ninguna tool de lectura.
- **Sede por defecto.** Si la tool no recibe `sedeId` y el usuario tiene una sola sede con ese permiso, se usa esa; con varias, `DatosInvalidos` con la lista de sedes e ids para que Claude pregunte. Una sede pedida fuera del alcance es `AccesoDenegado`.
- **Texto libre** (observaciones, motivos de bloqueos y feriados, notas del turno, detalle de alergias) va recortado y entre « »; cada respuesta lo aclara en la primera línea. Los nombres de las clientas van tal cual.
- **Errores.** `AccesoDenegado` y un id inexistente responden lo mismo («No encontré eso o no tenés acceso…»): no se revela qué existe. `DatosInvalidos` pasa su mensaje.
- **`buscar_clientas`** devuelve hasta 20 (la función trae 50).
- **Pruebas:** `packages/database/tests/mcp-lectura.test.ts`: tools visibles por rol (las 8 para master, franquiciado, admin y recepción; ninguna para la profesional), `AccesoDenegado` en cada tool con una sede, profesional o clienta fuera del alcance, la sede por defecto y el marcado del texto libre. Además, un cliente MCP del SDK contra la base con la demo, rol por rol.

### Etapa 4: cómo quedó

- **Código.** `packages/database/src/mcp.ts`: `TOOLS_ESCRITURA` (tool → permisos, alcanza con uno), `toolsEscrituraVisibles` y una función `mcp*` por tool. `guardarPreciosSede` nueva en `catalogo.ts`. Tabla `CambioPreciosMcp` (migración `202612150010_cambio_precios_mcp`).
- **Solo lo pedido.** `actualizar_servicio_en_sede`, `editar_servicio`, `actualizar_contacto_clienta` y `cambiar_jornada` leen lo actual, cambian lo indicado y guardan con la función del panel (que valida y audita). Es la misma semántica de «el último que guarda gana» que tiene el formulario del panel. `cambiar_jornada` solo toca los días que vienen; «no trabaja» vacía el día.
- **Cambio masivo.** `preparar_cambio_precios` filtra por categoría, universo o lista de servicios con precio en la sede; un porcentaje usa el redondeo de la sede (como los medios de pago) y un monto se suma o resta tal cual. Guarda la vista previa en `CambioPreciosMcp` (su id es el token, 10 minutos, solo para quien la pidió). `confirmar_cambio_precios` llama a `guardarPreciosSede`: una transacción, con lock de la organización, que exige que cada precio siga siendo el de la vista previa y que la seña siga cabiendo; si algo falla no aplica nada. La vista previa se marca usada en la misma transacción. Los precios fijos por medio de pago no se tocan (la vista previa avisa cuáles los tienen).
- **Idempotencia.** `crearBloqueo` con la misma profesional, inicio y fin devuelve el existente; `crearExcepcion` con la misma sede, fecha y horario también. Vale para el panel igual que para Claude.
- **Fechas.** `bloquear_agenda` acepta «AAAA-MM-DD» (día entero, `hasta` inclusive) o «AAAA-MM-DD HH:MM», en la zona de la sede de la profesional.
- **Límites.** `quitar_feriado` solo quita fechas de una sede; las de toda la organización, desde el panel. `crear_servicio` crea sin habilidades, cabinas ni consentimientos y sin precio: la respuesta lo dice. Alergias y consentimientos no se editan.
- **Anotaciones.** Escrituras con `readOnlyHint: false`; `quitar_bloqueo`, `quitar_feriado` y `confirmar_cambio_precios` con `destructiveHint: true`. `preparar_cambio_precios` es de solo lectura para Claude (guarda la vista previa, no cambia nada).
- **Pruebas:** `packages/database/tests/mcp-escritura.test.ts`: tools visibles por rol; editar la duración conserva habilidades, recursos y consentimientos; corregir el teléfono conserva el documento; el masivo es todo o nada (precio cambiado en el medio, seña que no cabe), se aplica una sola vez, solo para quien lo pidió y vence a los 10 minutos; bloqueos y feriados idempotentes; jornada parcial; auditoría con origen `MCP`. Además, un cliente MCP del SDK contra la base con la demo.

### Etapa 5: cómo quedó

- **`reporte_sede`** devuelve el mismo reporte de la pantalla Reportes (`reporteSede`), con los importes en pesos (`enPesos` pasa los `bigint` en centavos a «12345.67») y sin el id de la sede. Con la demo, un mes da unos 2,5 KB.
- **`mis_comisiones`** llama a `comisionesProfesional` sin `profesionalId`: solo devuelve las de la ficha vinculada al usuario, nunca las de otra profesional, aunque quien pregunte tenga `comision:leer`. Si el usuario es profesional y no tiene la ficha vinculada, el error lo dice y apunta al capítulo 15 del manual. Hasta 200 servicios por consulta.
- **`sedeDeLaTool`** ya no usa `sedesConPermiso`, que solo admite permisos de sede y comisiones: hace la misma cuenta con `cubreSede` para cualquier familia de permisos (hacía falta para `reporte:leer`).
- **Manual 0.12:** «Conectar Claude» (capítulo 1) dice qué se le puede pedir según el rol, que confirma antes de cambiar algo y qué queda afuera.
- **Pruebas:** en `mcp-lectura.test.ts`: tools visibles por rol (`reporte_sede` para master, franquiciado y admin; `mis_comisiones` solo para la profesional), reporte de sede ajena y de recepción denegados, comisiones solo propias.

### Reservas que entraron (2026-12-22)

Un franquiciado le preguntó al asistente cuántas reservas habían entrado el lunes, sin importar para qué día eran. Ninguna tool mostraba cuándo se tomó una reserva (`agenda_dia` busca por el día del turno), así que el asistente estimó comparando la agenda entre dos consultas: se le escapan las reservas que entraron y se cancelaron, y una reprogramación parece nueva.

- **`reservas_ingresadas(sedeId, desde, hasta)`**: cuenta por `Reserva.createdAt` llevado al día de la sede (`aUtc`/`aLocal`, igual que los reportes). Período validado con `validarPeriodo` (el de los reportes). Mismo permiso que `agenda_dia` (`reserva:gestionar`): devuelve nombres de clientas.
- **Qué es una reserva nueva.** Online o en recepción, incluidas las que después se cancelaron (`CANCELADA`) o vencieron sin seña (`EXPIRADA`): se tomaron ese día, y se informan además por separado. No cuentan como nuevas, y van aparte: la **reprogramación** (`reemplazaId`, la reserva nueva que reemplaza a otra) y la **atención sin turno previo** (`sinTurnoPrevio`, «Atender ahora»).
- **Qué devuelve.** `total` y `porDia` (todos los días del período, con ceros): reservas, clientas únicas (por ficha, o por nombre si es provisional), servicios (ítems), online, recepción, canceladas, vencidas sin seña, reprogramaciones y atenciones sin turno. `paraQueDiaSonLosTurnos` (por el primer servicio) y el detalle de cada reserva nueva (hora en que se tomó, turno, clienta, servicios, canal, estado), hasta 200, con aviso si hay más.
- **Página Asistente:** grupo nuevo «Contar las reservas que entraron cada día, online y en recepción».
- **Pruebas:** en `mcp-lectura.test.ts`: una reserva de las 23:30 del domingo cuenta el domingo aunque en UTC sea lunes, y la de las 00:30 del martes queda fuera; reprogramación y «Atender ahora» aparte; cancelada y vencida cuentan; clientas únicas en el período; sede ajena y staff denegados; período al revés inválido.
- **Manual 0.19:** «Conectar Claude o ChatGPT», qué podés pedirle.

### Página «Asistente (Claude)» (2026-12-17)

Para que la administración conecte Claude sin ayuda y sepa qué le puede pedir. Decisiones del usuario: ítem **«Asistente (Claude)»** en el menú para master, franquiciado y administración de sede; página lo más simple posible; sin pantalla para administrar accesos (alcanza con «Mi cuenta → Conexiones con Claude»).

- **Ruta y menú.** `/asistente`, último ítem del menú (después de Incidencias). `contextoPanel().puede.usarAsistente` mira el rol (`MASTER_FRANQUICIADOR`, `FRANQUICIADO`, `ADMIN_SEDE`), no un permiso; para el resto la página da 404. Recepción y staff igual pueden conectarlo con la dirección de «Mi cuenta».
- **Dirección.** `urlMcp()` (`BACKOFFICE_URL` o el dominio de Railway), la misma que publica la metadata OAuth: en producción `https://admin.sicurella57.ar/api/mcp`. Botón **Copiar** con el portapapeles; si el navegador no da permiso, selecciona el texto y pide Ctrl+C.
- **Qué puede y qué no.** `capacidadesAsistente` en `mcp.ts` arma la lista con las mismas tools que se le listan al usuario (`toolsLecturaVisibles` + `toolsEscrituraVisibles`). `GRUPOS_ASISTENTE` agrupa las tools en frases del manual con una pregunta de ejemplo; un grupo se muestra si el usuario ve alguna de sus tools (el del manual, siempre). «Qué no puede» junta `FUERA_DEL_ASISTENTE` (dinero, turnos, stock, usuarios y roles, alergias y consentimientos: lo de «Fuera de alcance») y los grupos que el rol no alcanza; las comisiones propias no se le listan a quien no es staff. Si ve alguna escritura, aclara que Claude confirma antes de cambiar.
- **Ejemplos.** Hasta 6 preguntas de los grupos que ve: 4 consultas y 2 cambios.
- **Que no se desactualice.** Una prueba en `mcp-lectura.test.ts` exige que cada tool de `TOOLS_LECTURA` y `TOOLS_ESCRITURA` esté en exactamente un grupo: una tool nueva sin frase hace fallar la prueba. También revisa lo que ven master, recepción y staff.
- **Manual 0.13:** «Conectar Claude» (capítulo 1) con los pasos y la pantalla nueva en la Parte 4.

### ChatGPT como segundo cliente (2026-12-17)

El usuario pidió que el conector también se pueda usar desde ChatGPT. El servidor MCP y las tools no cambian. Lo que cambia es quién puede registrarse como cliente OAuth.

- **Redirect URIs permitidas** (`redirectPermitida` en `packages/database/src/oauth.ts`): las dos de Claude, la fija de ChatGPT (`https://chatgpt.com/connector_platform_oauth_redirect`) y la de conector de ChatGPT (`https://chatgpt.com/connector/oauth/{callback_id}`, con `callback_id` en `[A-Za-z0-9_-]{1,128}`). Sigue siendo una lista cerrada. Las URIs son de Claude o de ChatGPT, que entregan el código solo a la sesión que inició la conexión, y PKCE ata el canje a esa sesión. Un registro acepta hasta 4 URIs.
- **RFC 9207 (`iss`).** ChatGPT usa la URI fija solo si el servidor de autorización declara `authorization_response_iss_parameter_supported: true`. Ese `issuer` tiene que ser idéntico al de `authorization_servers` del recurso y al `iss` de cada respuesta de autorización. ChatGPT compara sin normalizar barras, puertos ni mayúsculas. Si no se cumple, ChatGPT usa la URI por conector. Las tres cosas salen de `emisorOAuth()` (`apps/backoffice/src/lib/oauth.ts`, es `urlBackoffice()`). Toda vuelta a la redirect URI lleva `iss`: el código, `access_denied` y los errores de `revisarSolicitud`, que ahora recibe el emisor. Claude ignora el parámetro.
- **Nombre.** Si el registro no trae `client_name`, el cliente se llama «Claude» o «ChatGPT» según sus URIs. La pantalla `/conectar` dice «Conectar con Claude» o «Conectar con ChatGPT» según la redirect URI (`asistenteDeRedirect`), no según `client_name`, porque ese nombre lo elige quien registra.
- **Textos.** La página pasa a «Asistente» (menú incluido) y explica los pasos para los dos. «Mi cuenta» pasa a «Conexiones con asistentes» y al desconectar nombra el cliente. Hay frases neutras en `/login` y en el mensaje de desconexión. Manual 0.14.
- **Sin cambios:** tokens, permisos, auditoría (`origen = MCP`), revocación y tools. El parámetro `resource` (RFC 8707) que manda ChatGPT se ignora como hasta ahora: hay un solo recurso y los tokens son opacos.
- **Confirmaciones.** Las escrituras siguen marcadas con `readOnlyHint: false` / `destructiveHint`. Claude pide confirmación con eso. En ChatGPT no está verificado: hay que mirarlo en la prueba real. Los permisos los valida el servidor igual en los dos casos.
- **Del lado de ChatGPT:** los conectores propios con escritura van en modo desarrollador. En Business, Enterprise y Edu los habilita un admin. Depende del plan de cada persona.
- **Pruebas:** `oauth.test.ts` cubre el registro con la URI fija, la de conector y las dos juntas. También cubre el nombre por defecto, el rechazo de URIs parecidas (otra ruta, `http`, otro dominio, barra final, query, subruta) y el `iss` en los errores que vuelven al cliente. Falta la conexión real desde ChatGPT.

Salida:

- **Staging:** se prueba con la organización demo.
- **Producción, de a poco:** primero el master; después la administración (franquiciados y admins de sede); al final recepción.
- **Qué se mira antes de abrir a cada grupo:** la bitácora (`LlamadaMcp`: rechazos, volumen de consultas de clientas), la auditoría con origen `MCP` y las preguntas que el manual no pudo responder.

## Riesgos

- **Instrucciones escondidas en textos de terceros.** El nombre o las observaciones de una clienta, o el motivo de un bloqueo, pueden traer texto que Claude lea como una orden. Mitigaciones:
  - las escrituras se confirman siempre;
  - ninguna tool toca dinero;
  - en las respuestas, el texto libre va recortado y marcado como dato.
- **Manual atrasado.** Lo cubre el checklist de cada PR.
- **Datos personales de clientas en Claude.** Teléfono, email y alergias pasan por Claude cuando se consultan. Ver pregunta 2.

## Preguntas abiertas

1. ¿Recepción usa el conector? Propuesta: sí, con el manual, lectura y contacto de clientas.
2. ¿Sicurella está de acuerdo con que los datos de clientas pasen por Claude? Si no, `buscar_clientas` y `ver_clienta` quedan afuera y el resto sigue igual.
3. ¿Hace falta personalizar los servicios globales en la sede (D23, etapa 3) desde Claude? Propuesta: después, cuando esté en el panel.
4. ¿Hace falta ver el equipo desde Claude? Propuesta: más adelante, solo lectura (`listarUsuarios`, `usuario:leer`) y nunca altas ni roles.

## Preguntas de prueba del manual

Para la aceptación de la etapa 2. Cada una tiene que responderse con la sección indicada.

| Pregunta | Sección |
|---|---|
| ¿Cómo abro la caja a la mañana? | 3 · Abrir la caja |
| Llega una clienta sin turno y no hay nadie libre, ¿qué hago? | 6 · La lista de espera |
| ¿Cómo sé si un turno vino por la web? | 5 · Cómo reconocerlos |
| La clienta no vino, ¿cómo lo marco? | 7 · La clienta no vino |
| Marqué ausente a la clienta equivocada | 7 · Si la marcaste mal |
| ¿Cómo cobro con dos medios de pago? | 8 · Cómo paga |
| ¿Cómo vendo una gift card? | 8 · Gift cards |
| Me falta plata al cerrar la caja | 9 · Cerrar la caja |
| ¿Qué es una incidencia? | 10 · Lo que falla por detrás |
| ¿Cómo cargo las vacaciones de una profesional? | 12 · Francos, licencias y vacaciones |
| ¿Cómo cambio el precio de un servicio? | 13 · Cambiar un precio, la duración o la seña |
| ¿Por qué el efectivo sale más barato? | 13 · Medios de pago: descuentos y recargos |
| ¿Cómo registro una compra de esmaltes? | 14 · Registrar una compra |
| ¿Cómo le doy acceso a alguien nuevo del equipo? | 15 · Dar de alta a alguien del equipo |
| ¿Dónde veo cuánto vendimos en el mes? | 16 · Reportes |

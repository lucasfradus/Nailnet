# Consentimiento del staff · 2026-12-18

El usuario lo pidió el 2026-12-18: que el staff firme un consentimiento la primera vez que entra al sistema, «como el de Clicnet para clientes». Decisión D29 en `04-decisiones.md`. Migración `202612250010_consentimiento_staff`.

## Lo que definió el usuario (2026-12-18)

| Tema | Respuesta |
|---|---|
| Quién firma | Solo el rol **Staff** (`PROFESIONAL`). Recepción, administración de sede, franquiciado y master entran sin firmar |
| Cómo | **Firma dibujada** con el dedo o el mouse, como en Clicnet |
| Texto nuevo | **Todos vuelven a firmar** en su próximo ingreso |
| Alcance | **Un texto por organización**; lo publica el master |

## Qué se tomó de Clicnet y qué no

En Clicnet la clienta firma un HTML por sede con el dedo al entrar a la app. El trazo, la fecha, la IP y la versión se guardan en columnas del `Alumno`. Acá no se copió:

- **El historial.** En Clicnet una firma nueva pisa la anterior; acá cada firma es una fila propia y quedan todas.
- **Lo firmado se puede editar.** En Clicnet el texto se edita en el lugar, así que cambia lo que «aceptó» quien ya firmó. Acá los textos y las firmas son de solo inserción, con el mismo trigger `solo_insercion` que los consentimientos de clientas (doc 12).
- **Volver a firmar.** En Clicnet el bloqueo mira un booleano y una versión nueva no obliga a firmar de nuevo; acá sí.
- **Dónde se bloquea.** En Clicnet el bloqueo está solo en el front; acá está en el servidor.

## Modelo

- **`ConsentimientoStaffVersion`**: `version` (1, 2, …), `titulo`, `texto`, `creadoPor`. La vigente es la de número más alto.
  - Va separado de `ConsentimientoVersion` (el de clientas) para que el texto del staff no aparezca en la ficha de la clienta, en el portal ni en los servicios que exigen consentimiento.
- **`ConsentimientoStaffFirma`**: una vigente por persona y versión (`UNIQUE (versionId, usuarioId, intento)`; una firma se puede anular para que la haga de nuevo, ver 58-anular-firma-staff.md). Guarda:
  - `firma`: el PNG del trazo en bytes;
  - `nombre` y `email`, copiados del usuario al firmar, así la constancia sigue diciendo quién firmó aunque después cambien;
  - `ip` y `userAgent`.
- **Reglas en la base:**
  - versión positiva;
  - largo del título (1 a 120) y del texto (20 a 20.000);
  - la firma tiene que empezar con la cabecera PNG y pesar hasta 200 KB;
  - triggers de solo inserción en las dos tablas.

## Reglas (`packages/database/src/consentimiento-staff.ts`)

- **Publicar** (`publicarConsentimientoStaff`): solo con `consentimiento:administrar`, es decir, el master.
  - Toma el lock de la organización, así dos publicaciones simultáneas no chocan por el número.
  - Audita `consentimiento.staff.publicar`.
- **Quién tiene que firmar** (`consentimientoStaffPendiente`): quien tiene una asignación `PROFESIONAL` válida en la organización, si hay versión publicada y todavía no la firmó.
  - **Sin texto publicado no se le exige a nadie.** Se puede deployar sin cortarle el acceso a nadie y el master lo publica cuando el texto esté revisado.
- **Firmar** (`firmarConsentimientoStaff`):
  - Valida el trazo (`validarFirmaDibujada`, dominio): PNG en data URL, de 1 KB a 200 KB.
  - Solo firma la versión vigente. Si se publicó otra mientras la persona leía, rechaza y la pantalla se recarga con el texto nuevo.
  - Un doble envío o dos firmas simultáneas de la misma versión dejan una sola firma, sin error.
  - Audita `consentimiento.staff.firmar`, sin datos personales: solo la versión.
- **Quién ve las firmas:**
  - la persona que firmó;
  - el master;
  - quien tiene `profesional:administrar` en alguna sede de la ficha vinculada a ese usuario (franquiciado y administración de sede).

  Recepción no las ve.

## Dónde se bloquea

- **El panel:** `contextoPanel` (`apps/backoffice/src/lib/contexto.ts`) redirige a `/firmar-consentimiento` si hay algo pendiente. Por ahí pasan el layout, las páginas y las Server Actions (`ejecutar` → `requerirOrganizacion`), así que un POST directo a una acción también queda frenado.
- **`/firmar-consentimiento`:** está fuera del grupo `(panel)`, sin lateral. Muestra el texto, el recuadro para firmar, la casilla «Leí el texto completo y lo acepto», **Firmar y entrar** y **Salir sin firmar**. Quien no tiene nada pendiente vuelve al inicio.
- **El asistente MCP:**
  - **`/conectar`:** no deja conectarlo y lleva a firmar. `decidirConexion` también rechaza (`access_denied`).
  - **`/api/mcp`:** con una conexión ya hecha, responde con un servidor que ofrece una sola tool (`consentimiento_pendiente`) que explica qué falta, en lugar de las tools de siempre.
- **Lo que no bloquea:**
  - `/cuenta` y `/api/referencias/[imagenId]` usan la sesión sin `contextoPanel`. Desde Mi cuenta no se ven datos de clientas. Una foto de referencia solo se pide desde «Mis turnos», que sí está bloqueado.
  - Si se publica una versión nueva con la persona adentro, el bloqueo aparece en la siguiente pantalla o acción que pase por el contexto.

## Pantallas

- **Configuración → Consentimientos** (master), sección **Del staff**:
  - el formulario para publicar el primero;
  - después, la versión vigente con «Firmaron esta versión X de Y personas del staff», la lista de quién firmó y quién no con **ver constancia**, las versiones anteriores con su cantidad de firmas y **Publicar nueva versión**.
- **Configuración → Staff → persona**, sección **Consentimiento**: si firmó la vigente y la constancia de cada firma. Se muestra solo si la ficha tiene usuario y quien mira administra a esa persona.
- **Mi cuenta → Consentimiento firmado**: las firmas propias.
- **`/firmas-staff/[firmaId]`**, la constancia: el texto firmado, el trazo, nombre, email, fecha y hora, IP, navegador e id. **Imprimir o guardar como PDF** usa la impresión del navegador; no se genera un PDF en el servidor.

## Datos de quien firma

Desde el 2026-12-21 el texto puede pedirle datos a quien firma (nombre, DNI, CUIT, domicilio…) con marcadores como `{{dni}}`. Ver 53-datos-firmante-staff.md.

## Fotos del DNI

Desde el 2026-12-22 el ingreso pide también el frente y el dorso del DNI, y el bloqueo pasa por `ingresoStaffPendiente`. Ver 56-ficha-personal-dni.md.

## Pendiente

- **El texto:** lo tiene que escribir y revisar el responsable legal de Sicurella antes de publicarlo. NailNet solo lo guarda, lo versiona y registra quién lo firmó.
- **La IP queda vacía si `TRUST_PROXY` no está en `true`** (ver doc 09). En producción tiene que estar activado para que la constancia la registre.

## Verificación

- `npm run test:domain`: firma dibujada (vacía, no PNG, enorme, base64 inválido) y normalización del texto.
- `npm run test:database` (`tests/consentimiento-staff.test.ts`), 9 escenarios en PostgreSQL:
  - sin texto no se exige nada;
  - solo el master publica;
  - solo el rol Staff firma;
  - firma inválida, versión ajena y doble envío;
  - dos firmas simultáneas dejan una;
  - una versión nueva obliga a firmar y no deja firmar la anterior;
  - los triggers impiden editar y borrar, y el `CHECK` de PNG rechaza lo que no lo es;
  - quién ve las firmas;
  - el resumen del master.
- **Prueba en el navegador** (`next dev` con la demo local), con viewport de celular:
  - el master publicó el texto;
  - el staff entró y lo mandó a firmar, también al abrir `/comisiones` directo;
  - el botón quedó deshabilitado hasta trazar y tildar;
  - firmó y entró al inicio;
  - quedaron la firma (PNG de 8,8 KB) y las dos líneas de auditoría;
  - la constancia se ve desde Mi cuenta.

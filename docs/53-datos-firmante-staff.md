# Datos de quien firma el consentimiento del staff · 2026-12-21

El usuario lo pidió el 2026-12-21: sumar al consentimiento del staff (doc 47) un formulario para que cada profesional complete sus datos. El texto real es el **acuerdo de uso oneroso de puesto de estética** de Sicurella, que deja en blanco nombre y apellido, DNI, CUIT, domicilio y la fecha de firma. Decisión D32 en `04-decisiones.md`. Migración `202612300010_datos_firmante_staff`.

## Cómo funciona

- **El master marca los huecos en el texto** con marcadores, al publicar en **Configuración → Consentimientos → Del staff**:

  | Marcador | Qué pide | Cómo se guarda |
  |---|---|---|
  | `{{nombre}}` | Nombre y apellido | Con al menos un espacio (nombre y apellido), hasta 120 caracteres |
  | `{{dni}}` | DNI | 7 u 8 números; se guarda con puntos (30.123.456) |
  | `{{cuit}}` | CUIT o CUIL | 11 números con el dígito verificador; se guarda con guiones (27-30123456-8) |
  | `{{domicilio}}` | Domicilio | 8 a 200 caracteres |
  | `{{condicion_fiscal}}` | Condición fiscal | Monotributista, Responsable inscripta o Exenta |
  | `{{cuenta}}` | CBU, CVU o alias | CBU/CVU de 22 números con los verificadores del BCRA, o alias de 6 a 20 caracteres |
  | `{{fecha}}` | Nada: se completa solo | El día de la firma, dd/mm/aaaa, hora de Buenos Aires |

- **Solo se piden los campos cuyos marcadores aparecen.** Un texto sin marcadores (la versión 1 de cualquier organización, por ejemplo) se firma como antes, sin formulario.
- **Un marcador mal escrito no se publica** (`{{dnni}}`): quedaría impreso tal cual en lo firmado.
- **Al firmar**, arriba del texto aparece **Tus datos**. El texto muestra los datos a medida que se escriben («……» donde falta) y la fecha de hoy.
  - El servidor valida otra vez lo que pide la versión vigente. Si el DNI y el CUIT de persona humana (20, 23, 24, 27) no coinciden, lo rechaza.
  - Si el servidor rechaza un dato, no se borra nada de lo escrito ni la firma.
  - **Con una versión nueva**, el formulario viene completo con lo que puso la vez anterior. La primera vez, el nombre arranca con el de su cuenta.
- **Los datos quedan con la firma**, en la columna `datos` (JSONB) de `ConsentimientoStaffFirma`. La tabla ya es de solo inserción (doc 47), así que no se pueden editar después. Si están mal o cambian (otro domicilio, otro CBU), la administración anula la firma y la persona firma otra vez (58-anular-firma-staff.md).
- **La constancia** (`/firmas-staff/[id]`) muestra el texto con los datos y la fecha puestos (como lo vio al firmar) y además cada dato en la lista de abajo. La ven los mismos que ya veían la constancia: la persona, el master y la administración de sus sedes. Recepción no.

## Qué no hace

- **No copia los datos a la ficha del staff.** La ficha (`Profesional`) no tiene DNI ni CUIT; los datos viven solo en la firma, que es la evidencia del acuerdo.
- **El Anexo I** (canon, frecuencia de rendición, canales de cobro) lo completan las partes aparte; no está en el formulario.
- **No audita los datos**: la auditoría de la firma sigue guardando solo la versión, sin datos personales.

## El texto de Sicurella

El acuerdo con los marcadores puestos en los blancos (`[nombre y apellido], DNI ….., CUIT ….. con domicilio en …..` y `____/____/________`) se le pasó al usuario para que el master lo publique. Los datos del Centro (nombre, DNI, CUIT y domicilio del titular) quedan fijos en el texto. El acuerdo original no deja blancos para condición fiscal ni cuenta. El usuario pidió el 2026-12-21 sumarlos, así que se agregaron dos frases, pendientes del visto bueno de quien revisa lo legal:

- **Quinta** (rendición): «…a la cuenta de titularidad de la Prestadora, identificada con el CBU, CVU o alias `{{cuenta}}`, dentro del plazo pactado».
- **Sexta** (obligaciones fiscales): «La Prestadora acreditará su CUIT y su condición fiscal, que declara como `{{condicion_fiscal}}`, al inicio…».

Con eso el formulario pide los seis datos.

## Verificación

- `npm run test:domain`: marcadores, armado del texto, CUIT, CBU, alias y cada error del formulario.
- `npm run test:database` (`tests/consentimiento-staff.test.ts`, escenario nuevo): no publica un marcador desconocido; pide los datos; rechaza un CUIT inválido; guarda los datos normalizados y descarta los que el texto no pide; no se pueden editar; prellenado con la última firma; las firmas sin marcadores quedan sin datos.
- **Prueba en el navegador** (`next dev` con la demo local), con viewport de celular:
  - el master publicó un texto con `{{nombre}}`, `{{dni}}`, `{{cuit}}`, `{{domicilio}}` y `{{fecha}}`;
  - el staff entró y le apareció **Tus datos** con esos cuatro campos, y el texto se fue completando mientras escribía;
  - con un CUIT mal escrito, el servidor lo rechazó y quedaron los datos, la firma y la casilla tildada;
  - con el CUIT corregido firmó y entró;
  - la constancia mostró el texto completo con sus datos y la fecha.

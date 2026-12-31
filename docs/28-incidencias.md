# Operación de incidencias · 2026-10-14

Implementa M04. Migración `202610150020_incidencias`. Reglas puras en `packages/domain/src/incidencias.ts`, repositorio en `packages/database/src/incidencias.ts`, pantallas en `apps/backoffice/src/app/(panel)/incidencias/` (acciones en `acciones.ts`).

**Estado:** bandeja, ficha, acciones y aviso funcionando con Postgres real. Desde el 2026-12-05 incluye los comprobantes fiscales de Facturante (ver «Comprobantes», migración `202612050010_incidencias_comprobantes`). Desde el 2026-12-17 la operan también recepción y los textos están en castellano claro (ver «Incidencias simples para la sede»).

## Qué es una incidencia

Una incidencia **no es una tabla propia**. Sale del estado de su fuente; lo único que se guarda es lo que hizo una persona (`AccionIncidencia`). Así no hay dos verdades que sincronizar:

- si la fuente se normaliza (el trabajo reintentado se completa, Mercado Pago informa el reembolso), la incidencia desaparece sola;
- si vuelve a fallar, reaparece como una ocurrencia nueva, sin revisar, con lo anterior en el historial.

| Fuente | Tipo | Cuándo |
|---|---|---|
| Cola (doc 21) | Trabajo fallido | `Job` en `FALLIDO`: agotó intentos o error permanente |
| | Trabajo atrasado | `PENDIENTE` con el próximo intento vencido hace más de 5 min (mismo umbral que `/ready`) |
| | Trabajo trabado | `EN_PROCESO` con el lease vencido hace más de 5 min |
| Pagos (doc 23) | Pago a devolver | `Pago` en `A_DEVOLVER`: horario ocupado, reserva cancelada, duplicado o monto/moneda/cuenta distintos |
| | Seña sin imputar | `APROBADO` de un turno `CANCELADA` o `EXPIRADA`. Incluye la reprogramación: el pago sigue contra la reserva original |
| | Pago en estado ambiguo | `EN_PROCESO` sin cambios hace 30 min (con `binary_mode` no debería pasar) |
| | Seña reembolsada con turno vigente | `REEMBOLSADO` sin motivo (era la seña de un turno), sin otro pago aprobado, y el turno sigue en pie |
| | Gift card devuelta y todavía vigente | `REEMBOLSADO` sin motivo del pago de una gift card online (doc 35) cuya tarjeta no está anulada. Su factura ya se anuló sola (doc 36). Se cierra al anular la venta de la tarjeta, que la anula |
| Emails (doc 24) | Email no enviado, rebotado, marcado como spam | `EnvioEmail` en `FALLIDO`, `REBOTADO` o `QUEJA` |
| Comprobantes (doc 36) | Comprobante no emitido | `ComprobanteFiscal` en `ERROR`: es seguro que no salió |
| | Comprobante rechazado por ARCA | `RECHAZADO` |
| | Comprobante a revisar | `INCIERTO`: no se sabe si salió |
| | Comprobante demorado en ARCA | `EN_PROCESO` sin cambios hace 2 h (la conciliación lo sigue consultando) |
| Staff (doc 63) | Nota del staff | `NotaStaff`: lo que alguien del staff le pide o le avisa a la administración. No es una falla y solo se cierra a mano |

- **Pagos de gift cards online** (desde el 2026-12-05): entran en las mismas reglas que las señas. Hay dos excepciones:
  - «Seña sin imputar» no aplica, porque no hay turno.
  - El reembolso del pago que la compró es «Gift card devuelta».
  
  Antes quedaban afuera, así que un pago duplicado de una compra («la compra ya estaba pagada») no avisaba.
- `OMITIDO` no es una falla: el sistema decidió no mandarlo y dejó el motivo.
- Un `REEMBOLSADO` que conserva motivo viene de un `A_DEVOLVER`: es la devolución esperada, no una incidencia.
- **Sin duplicados:** un email `FALLIDO` cuyo trabajo también está `FALLIDO` (o ya rearmado y en la cola) se muestra una sola vez, como trabajo, que es lo que se puede reintentar. La ficha del trabajo enlaza la evidencia del email.
- **Nunca se muestra el payload** de un trabajo: solo tipo, intentos, error resumido y la sede.

## Estados y acciones

Estado de la ocurrencia actual: **sin revisar** → **en seguimiento** → **resuelta**. Se calcula con las acciones posteriores al último cambio de la fuente (`marcaFuente`).

| Acción | Sobre | Efecto |
|---|---|---|
| Marcar revisada | Cualquiera sin revisar | En seguimiento |
| Marcar resuelta | Cualquiera no resuelta | Resuelta. La fuente no cambia: un `FALLIDO` sigue `FALLIDO` |
| Reabrir | Resuelta | Sin revisar |
| Reintentar trabajo | Trabajo `FALLIDO` de un tipo habilitado | El **mismo** trabajo (id y clave) vuelve a `PENDIENTE` con intentos en cero |
| Reintentar emisión | Comprobante no emitido, rechazado o a revisar | El comprobante vuelve a `PENDIENTE` y a la cola, con el **mismo** código externo. Un «a revisar» pide confirmar que no está en el panel de Facturante |
| Registrar devolución gestionada | Pago a devolver o seña sin imputar | En seguimiento. **No** da la devolución por completa ni toca el pago |

- **Nota** (5 a 1000 caracteres): **obligatoria solo donde se mueve plata**, es decir en cualquier acción sobre un pago y en la devolución gestionada (`notaObligatoria`). En las demás es opcional: vacía, se guarda una nota automática («Marcada como resuelta (sin nota)», `NOTA_AUTOMATICA`), así el historial sigue diciendo qué pasó y la base sigue exigiendo texto (`CHECK`, sin migración nueva). Una nota corta pero no vacía se rechaza igual.
- **Trazabilidad:** cada acción guarda quién, cuándo, la nota, el tipo de incidencia y el estado de la fuente en ese momento. También queda en `AuditLog` (`incidencia.revisada`, `incidencia.reintentada`…).
- **Nada se borra:** `AccionIncidencia` es solo inserción (trigger `solo_insercion`), las fuentes no se borran y la purga de la cola ya conservaba los fallidos.
- **Concurrencia:** la acción bloquea la fila de la fuente (`FOR UPDATE`). Dos reintentos simultáneos dejan pasar uno solo; el otro recibe «ya no está fallido» (probado).

### Reintento

Solo para tipos cuyo manejador es idempotente (lista en `reintentable`): `pagos.mercadopago`, `email.*`, `mantenimiento.limpieza`, `mercadopago.renovacion`.

- Un email con id de Resend no se reenvía, y Resend deduplica 24 h por la misma clave.
- Un pago se vuelve a consultar en la API y aplicarlo no duplica.
- Un tipo nuevo no se reintenta desde el panel hasta revisarlo y sumarlo a la lista. El trabajo de emisión de Facturante (`facturacion.emitir`) no está: los comprobantes se reintentan desde su propia incidencia, que respeta el estado del comprobante.
- Atrasados y trabados no se rearman a mano: la cola los retoma sola cuando vuelve el worker.

### Devoluciones

No hay reembolsos desde el sistema (M01); al cancelar, la seña queda a favor de la clienta (doc 68). Si se devuelve una seña cuyo saldo ya se usó, aparece `PAGO_DEVUELTO_SALDO_USADO`. «Devolución gestionada» deja constancia de que alguien la pidió o la hizo afuera (por ejemplo, desde el panel de Mercado Pago, con el número de operación). La incidencia se cierra:

- sola, cuando Mercado Pago notifica el reembolso y el pago pasa a `REEMBOLSADO`;
- o cuando una persona la marca resuelta con nota (por ejemplo, devolución por transferencia, o la seña se pasó al turno nuevo).

## Alcance

Permiso nuevo `incidencia:gestionar`, con el mismo mecanismo de alcance que el resto (`access.ts`, `cubreSede`). Está en una tabla aparte de la principal para no pisar cambios de otros módulos.

| Rol | Ve y opera |
|---|---|
| Master | Todo lo de la organización, incluidos trabajos sin sede y trabajos del sistema |
| Franquiciado | Incidencias de sus sedes |
| Administración de sede | Incidencias de su sede |
| Recepción | Incidencias de sus sedes (desde el 2026-12-17), con bandeja, ficha, acciones y contador del menú. **No** ve las notas del staff, que son para la administración (63-notas-staff.md) |
| Profesional | Nada (ni bandeja, ni ficha, ni aviso) |

- **La sede de una incidencia:**
  - pago: su sede;
  - email: la de su reserva;
  - trabajo: la del payload (`sedeId`, pagos) o la de su reserva (emails), siempre que sean de la organización.
- **Sin sede o sin organización** (limpieza, renovación de tokens, recuperación de contraseña, un payload que apunta a otra organización): solo el master.
- Un trabajo **sin organización** lo ve el master de cualquier organización. Hoy hay una sola (Sicurella). Con más organizaciones conviene restringirlo a un rol de plataforma (pendiente).
- Las acciones de un trabajo sin organización quedan auditadas en la organización del master que actuó.
- **Por ID:** leer o actuar sobre una incidencia fuera del alcance (otra sede, otra organización, fuente equivocada, id mal formado) es «acceso denegado», igual que si no existiera. Un filtro de sede ajena se rechaza; no amplía.

**Recepción (decisión de Lucas, 2026-12-17):** las incidencias las operan recepción y administración, cada una solo en su sede. Hasta entonces recepción no las veía («revisión de dinero y de la cola»); en la práctica el caso más común es un email rebotado, que resuelve quien atiende a la clienta. Lo que no tiene sede (trabajos de la organización o del sistema) sigue siendo solo del master. Recepción puede registrar la devolución gestionada de un pago, con nota obligatoria.

## Pantallas

- **Bandeja** (`/incidencias`): todas las sedes del alcance, de la más urgente a la más reciente. Cada fila: título corto («Email rebotado», «Seña sin turno»), la clienta (o el email si no tiene ficha), el aviso («Confirmación de turno»), la sede si hay más de una y cuándo («hoy 14:32»). Sin la línea técnica (tipo de trabajo, ids, error crudo). Filtros:
  - tipo: tareas automáticas, pagos, emails, facturas y, para quien administra, notas del staff;
  - sede (solo si el actor tiene más de una), o «sin sede» para el master;
  - estado: pendientes (por defecto), sin revisar, resueltas, todas.
- **Ficha** (`/incidencias/{trabajo|pago|email|comprobante|nota}/{id}`): una tarjeta con **Qué pasó** y **Qué hacer**, los datos que sirven para actuar (clienta con enlace a su ficha, email, aviso, turno, monto, factura, sede, cuándo) y **un botón principal** según el tipo (`accionPrincipal` en `formato.ts`):
  - rebote o email inválido con clienta conocida → **Corregir email**: `/clientes/{id}?editar=email` abre «Editar datos» con el foco en el email y un aviso. Si el email de la ficha ya no es el que falló, la tarjeta lo dice y el principal pasa a «Marcar resuelta»;
  - gift card devuelta → la venta de la tarjeta;
  - si no, en orden: reintentar, registrar devolución gestionada, marcar resuelta, reabrir.
  
  Las demás acciones quedan al lado como secundarias. Lo técnico (estado crudo, intentos, próximo intento, ids, código externo, el error original) va plegado en **Detalle técnico**, con los enlaces entre el trabajo y su email. Abajo, el historial. Si la fuente ya se normalizó, queda el historial sin acciones.
- **Aviso:** el lateral muestra el número de incidencias sin revisar junto a «Incidencias», y el inicio muestra un aviso con enlace. Las que están en seguimiento no cuentan.

## Incidencias simples para la sede · 2026-12-17

Pedido de Lucas: que recepción y administración entiendan y resuelvan las incidencias sin leer inglés ni datos técnicos. El disparador fue un «Email rebotado» en producción cuya ficha mostraba «Estado de la fuente: REBOTADO», «Email: email.reserva_confirmada» y el texto de Resend en inglés.

- **Traducción** en `packages/domain/src/incidencias-textos.ts` (puro, con tests). `explicarIncidencia({ tipo, detalle, tipoTrabajo })` devuelve `{ caso, quePaso, queHacer, corregirEmail }`. Reglas por proveedor, la primera que coincide gana:

  | Fuente del texto | Casos reconocidos |
  |---|---|
  | Rebotes (motivo del webhook de Resend/SES) | suprimido por rebotes anteriores, casilla llena, dominio inexistente, casilla inexistente, bloqueado por filtros/spam, rebote temporal, rebote duro sin motivo (el de producción) |
  | API de Resend y worker | email mal escrito (`validation_error` sobre `to`), remitente sin verificar, falta de clave o configuración, límite de envíos |
  | Mercado Pago | conexión vencida (401/403, `invalid_grant`), pago inexistente (404) |
  | Facturante/ARCA | credenciales de Facturante, documento/CUIT del receptor, punto de venta, fecha, importe |
  | Cualquiera | el proveedor no respondió (timeout, red) |
  | Pagos a devolver | los motivos que deja el sistema (duplicado, turno cancelado, pago tardío, compra ya pagada, monto distinto, otra cuenta) |

  Lo que no se reconoce usa el texto genérico del tipo, en castellano; el crudo **nunca** entra en «qué pasó / qué hacer» y solo se ve en «Detalle técnico». Un caso nuevo se agrega como regla con su test.
- **Etiquetas:** `etiquetaEmail` («Confirmación de turno», «Envío de recibo»…), `etiquetaTrabajo` («Consulta de un pago de Mercado Pago», «Tarea automática» si es desconocido), `etiquetaEstadoFuente` y `etiquetaEstadoTurno` («Rebotado», «A devolver», «Vencido sin pagar»…).
- **Títulos** más cortos y sin jerga: «Tarea automática fallida», «Seña sin turno», «Pago sin confirmar», «Factura rechazada por ARCA». Un trabajo de email fallido se titula «Email no enviado».
- **Repositorio:** cada incidencia trae `cliente` (`{ id, nombre, email }`) desde la reserva del email, del trabajo, del pago o del pago del comprobante.
- **Producción:** no se pudo revisar la base de producción desde la sesión (la consulta de solo lectura quedó bloqueada por permisos). Las reglas salen del código de cada integración y del caso real de la captura; conviene repasar los `ultimoError`/`motivo` reales y sumar los que falten.

## Comprobantes (M02) · 2026-12-05

- Fuente `COMPROBANTE`: clasificador `clasificarComprobante` en el dominio, cargador en el repositorio, con la sede del comprobante.
- `PENDIENTE` y `EMITIENDO` no son incidencias: están en la cola. Si el trabajo se traba o falla, aparece como trabajo.
- **Reintentar emisión** usa `rearmarComprobante`, el mismo de la pantalla de la venta: no reintenta la factura de una venta anulada ni la de una seña devuelta.
- **Un incierto nunca se reemite solo** (doc 02: «timeout ambiguo no reemite a ciegas»). La ficha muestra el código externo para buscarlo en Facturante y pide confirmación antes de reintentar. Si el comprobante existe, se marca resuelta.
- La base permite «reintentar» solo sobre trabajos y comprobantes (`CHECK AccionIncidencia_accion_fuente`).

## Pendiente
- **Reembolso desde el sistema** (M01): hoy la devolución se hace en Mercado Pago y se registra acá.
- **Alertas fuera del panel** (email o canal al master) para trabajos atrasados y pagos a devolver: hoy el aviso se ve al entrar al backoffice.
- **Paginación:** se leen hasta 200 registros por fuente (los más recientes) y la pantalla avisa si se cortó. Las notas del staff sin resolver vienen siempre. Alcanza para el piloto.
- **Trabajos sin organización** con varias organizaciones (ver «Alcance»).
- **Rebotes:** marcar al cliente para no volver a escribirle (doc 24) sigue pendiente; la incidencia avisa y lleva a corregir el email. Corregir el email no reenvía el aviso que rebotó (el envío tiene clave única); si hace falta, se avisa por WhatsApp.
- **Capturas del manual** (`img/80-incidencias.png`, `img/81-incidencia-sena.png`): son de la pantalla anterior; hay que rehacerlas con la nueva.
- **Revisar errores reales de producción** (solo lectura) y sumar reglas de traducción para los que caigan en el genérico.
- **Conciliación periódica** de pagos aprobados que nunca llegaron (doc 23, M01): un pago que no se registró no puede aparecer acá.

## Verificación

- `npm run test:domain` (8 casos nuevos):
  - clasificación de trabajos, pagos y emails;
  - estado derivado por ocurrencia;
  - acciones permitidas y tipos reintentables;
  - nota obligatoria;
  - alcance por rol, sede y organización;
  - referencias del payload.
- `npm run test:database`, `incidencias.test.ts` sobre Postgres real (165 tests en total, todos verdes):
  - alcance de la bandeja para los cinco roles y otra organización;
  - clasificación, sede y datos de cada fuente; contador;
  - filtros y rechazo de sedes ajenas;
  - acceso cruzado por ID en lectura y escritura (15 casos), sin dejar rastro;
  - revisar, gestionar la devolución, resolver y reabrir, con historial y auditoría, sin tocar el pago;
  - cierre automático al reembolsarse;
  - reintento: mismo trabajo, dos personas a la vez, reaparición si vuelve a fallar, tipos no habilitados;
  - inmutabilidad y `CHECK` de la tabla.
- `npm run check` y `node scripts/smoke.mjs`. No se probó en un navegador real.

**Incidencias simples (2026-12-17):**

- `npm run test:domain`: `incidencias-textos.test.ts` (6 casos: el rebote real de producción, rebotes conocidos, errores de Resend, Mercado Pago, Facturante/ARCA, motivos de pagos, desconocidos siempre en castellano sin el crudo, etiquetas) y en `incidencias.test.ts` la nota opcional y el alcance de recepción.
- `incidencias.test.ts` sobre Postgres: recepción ve las de Centro y Norte (y su contador), no las de Sur ni las sin sede; la clienta de cada incidencia; resolver un rebote sin nota guarda la automática; en pagos la nota sigue obligatoria. `facturacion.test.ts`: recepción ve el comprobante de su sede.
- En el navegador (base local con la demo y el texto real del rebote), como recepción: bandeja con filas simples y contador del menú; ficha del email rebotado con «qué pasó / qué hacer», «Corregir email» → ficha de la clienta con la edición abierta y el foco en el email; al volver, el aviso «el email ya cambió» y «Marcar resuelta» de un clic; pago a devolver con la nota obligatoria a la vista; trabajo de email fallido con el error de Resend traducido.


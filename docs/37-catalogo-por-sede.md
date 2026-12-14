# Catálogo por sede · propuesta · 2026-12-10

Propuesta (D23). Sale de una charla con el usuario el 2026-12-10. Cambia el reparto global/local de D12 que aplica el catálogo (13-catalogo.md). **Etapas 1 y 2 (servicios propios de sede, sin pantallas) implementadas el 2026-12-10.** Ver «Etapas 1 y 2: cómo quedó». **Imagen por sede (parte de las etapas 3 y 4) implementada el 2026-12-14.** Ver «Imagen por sede: cómo quedó».

## El problema

El usuario pidió que **cada franquiciado y cada admin de sede pueda editar el catálogo completo**: precio, imágenes, nombre y todo lo demás.

Hoy el catálogo tiene dos niveles (doc 13):

| Nivel | Qué define | Quién |
|---|---|---|
| Organización | Categorías, servicios (nombre, descripción, **imagen**), duración base, preparación, skills, recursos, consentimientos, seña por defecto | Solo el master (`catalogo:administrar`) |
| Sede (`ServicioSede`) | Habilitación, precio, duración propia, seña propia, reservable online | Franquiciado y admin de sede, en su alcance (`catalogo:precios`) |

Había tres caminos:

1. Darles `catalogo:administrar`. Con eso, cualquier franquiciado o admin cambiaría el nombre o la imagen que ven **todas** las sedes. **El usuario lo descartó.**
2. Un catálogo completamente separado por sede, con una copia de cada servicio. Rompe más de lo que resuelve: la profesional que trabaja en dos sedes tendría servicios distintos con el mismo nombre (`ProfesionalServicio`), los reportes de la organización ya no agrupan por servicio, se duplica la carga y se pierde el catálogo común de la marca.
3. **Global más local**, con el mismo patrón que las categorías de gasto (doc 25). Es lo que se propone acá.

## Propuesta

### 1. Servicios propios de la sede

`Servicio.sedeId` pasa a ser opcional: **null es un servicio global** (como todos los de hoy) y **con valor es un servicio propio de esa sede**.

- El franquiciado (en sus sedes), el admin de sede (en la suya) y el master editan **todo** en sus servicios propios: nombre, descripción, imagen, categoría, duración, tiempos de preparación, skills, recursos, seña y activo. El precio y la habilitación siguen en `ServicioSede`, como hoy.
- Un servicio propio solo existe en su sede. No aparece en otras sedes, ni en la web pública de otras sedes, ni en el catálogo de otras sedes.
- Habilitar profesionales en un servicio propio (`ProfesionalServicio`) exige que la profesional trabaje en esa sede (`ProfesionalSede` activo).
- **Nombres únicos dentro de lo que ve cada sede**: un servicio propio no puede llamarse igual que uno global ni que otro propio de la misma sede. El `@@unique([organizacionId, nombre])` actual se reemplaza por índices parciales más una validación en código. Si después el master crea un global con un nombre que ya usa una sede, lo bloquea la validación y se muestra en qué sede está ese nombre.

### 2. Personalizar los servicios globales en la sede

`ServicioSede` ya pisa la duración y la seña. Se le agregan **nombre, descripción e imagen opcionales**: null significa que hereda el del servicio global.

- Con esto la sede ajusta cómo se presenta un servicio común sin tocar el de las demás sedes ni los requisitos del servicio (skills, recursos, consentimientos), que siguen siendo del master.
- El reporte de la organización agrupa por servicio y muestra el nombre global. El de una sede muestra el nombre de esa sede.

### 3. Lo que sigue siendo del master

- **Categorías.** Definen el universo de recepción (doc 31). Los servicios propios eligen una categoría existente. Las categorías propias de sede quedan como una extensión posible, no entran en esta propuesta.
- **Skills y tipos de recurso.** El motor de disponibilidad depende de que sean comunes. Los servicios propios usan los que existen.
- **Consentimientos.** Son legales y los publica solo el master (doc 12). Un servicio propio puede exigir cualquier consentimiento de práctica vigente.
- **Servicios globales.** Solo el master crea, edita y desactiva los globales.

### 4. Permisos

Se agrega el permiso `catalogo:sede` para FRANQUICIADO y ADMIN_SEDE (el master ya tiene todo), y siempre se valida con `cubreSede`:

| Acción | Master | Franquiciado | Admin de sede | Recepción |
|---|---|---|---|---|
| Servicios globales: crear o editar | ✓ | — | — | — |
| Servicios propios de la sede: crear, editar, imagen, desactivar | ✓ | sus sedes | su sede | — |
| Personalizar un global en la sede (nombre, descripción, imagen) | ✓ | sus sedes | su sede | — |
| Precio, habilitación, duración y seña en la sede (hoy `catalogo:precios`) | ✓ | sus sedes | su sede | — |
| Categorías, skills, tipos de recurso, consentimientos | ✓ | — | — | — |

### 5. Un solo resolvedor de «cómo se ve el servicio en esta sede»

Hoy cada consulta lee `servicio.nombre` e `imagenId` por su cuenta: publico, reservas, disponibilidad, emails, pagos, ventas, agenda-dia, tablero, reportes y las pantallas del backoffice y de booking. Para no olvidarse de ninguna:

- `servicioEfectivo` (domain, `catalogo.ts`) suma `nombre`, `descripcion` e `imagenId` efectivos: el de la sede si lo hay y, si no, el del servicio.
- Las consultas se cambian para pasar por el resolvedor. Las que filtran servicios de una sede agregan `sedeId IS NULL OR sedeId = :sede`.
- `VentaItem.descripcion` ya es un snapshot: se toma el nombre efectivo al momento de cobrar. `ReservaItem` no guarda el nombre y no hace falta, porque la sede de la reserva es fija.
- `borrarImagenHuerfana` también tiene que mirar `ServicioSede.imagenId`. La ruta pública de imágenes acepta una imagen si la usa un servicio, una personalización de sede o un profesional.

## Etapas

1. **Esquema y dominio.** Migración aditiva: `Servicio.sedeId`, índices de nombre y FK compuesta a la sede. Permiso `catalogo:sede` y tests de dominio. No cambia ningún dato: todos los servicios de hoy quedan globales.
2. **Servicios propios.** `guardarServicio` y `guardarImagenServicio` aceptan `sedeId` y validan con `catalogo:sede` más `cubreSede`. Se filtra por sede en disponibilidad, publico, recepción, ventas y profesionales, y se agregan tests de aislamiento (una sede no ve ni toca los propios de otra).
3. **Personalización de globales.** Columnas `ServicioSede.nombre/descripcion/imagenId`, `guardarServicioSede` las acepta y todas las lecturas pasan por el resolvedor.
4. **Backoffice.** El catálogo de la sede lista globales y propios con su origen, tiene «Nuevo servicio de esta sede», edición completa de los propios y personalización de los globales, y la acción «Copiar a otra sede» para franquiciados con varias sedes. Se actualizan doc 13 y doc 20.

Cada etapa sale en su propio PR. La 1 y la 2 juntas ya cubren lo principal del pedido: el franquiciado y el admin cargan y editan servicios con su imagen sin pasar por el master.

## Etapas 1 y 2: cómo quedó

Migración `202612100010_catalogo_por_sede`, aditiva: los servicios que ya existían quedan globales.

- **Esquema.** `Servicio.sedeId` es opcional y tiene FK compuesta a la sede. El nombre único se reparte en dos índices parciales: uno para los globales en la organización y otro para los propios dentro de su sede. El trigger `servicio_alcance` impide que un propio repita el nombre de un global (y al revés) y que un servicio cambie de alcance. El trigger `servicio_sede_coherente` impide crear un `ServicioSede` de un propio en otra sede.
- **Permiso.** `catalogo:sede` para master, franquiciado y admin de sede, siempre junto con `cubreSede`.
- **Repositorio de catálogo.** `guardarServicio` acepta `sedeId` en el alta: sin `sedeId` exige `catalogo:administrar` y con `sedeId` exige `catalogo:sede` sobre esa sede, que tiene que estar activa. En la edición, la imagen y los simultáneos, el permiso sale del alcance del servicio. Un propio solo se combina en simultáneo con globales o con propios de su sede. `listarCatalogo` devuelve los globales y los propios de las sedes que el actor ve, con `editable` por servicio y `alcances` (si crea globales y en qué sedes crea propios). `catalogoSede` lista los globales y los propios de esa sede, con la marca `propio`.
- **Profesionales.** `guardarHabilidades` solo habilita propios de sedes del profesional que el actor administra. Los propios de sedes fuera de su alcance se conservan: el admin de Centro no ve los de Norte y por eso no los borra.
- **Operación.** Disponibilidad, web pública, recepción, cobro y gift cards ya exigen un `ServicioSede` habilitado en la sede. Como el trigger impide que un propio tenga fila en otra sede, esas consultas quedan aisladas sin cambios.
- **Fuera de estas etapas.** La personalización de nombre, descripción e imagen de los globales (`ServicioSede`) pasó entera a la etapa 3, junto con el resolvedor de nombre efectivo, porque solo hace falta cuando existe esa personalización. Las pantallas son la etapa 4: hasta entonces el backoffice no ofrece crear un servicio propio.
- **Tests.** `packages/database/tests/catalogo-sede.test.ts` (alcances, nombres, visibilidad, aislamiento por sede, triggers, simultáneos y profesionales) y un test de dominio del permiso.

## Imagen por sede: cómo quedó

Pedido del 2026-12-14: que la admin de una sede pueda subir imágenes de los servicios. Se descartó de nuevo darle `catalogo:administrar` o un permiso que cambie la imagen global, por lo dicho en «El problema», y se adelantó la parte de imagen de las etapas 3 y 4.

- **Esquema.** Migración `202612160010_imagen_servicio_sede`, aditiva: `ServicioSede.imagenId` con FK compuesta a `Imagen`. Null = la del servicio.
- **Repositorio.** `guardarImagenServicioSede` (catalogo.ts) exige `catalogo:sede` con `cubreSede`, solo para globales: un propio cambia su imagen con `guardarImagenServicio`. Si la sede no tenía fila, la crea no habilitada. Audita `catalogo.sede.imagen` y `.quitar`. `borrarImagenHuerfana` e `imagenPublica` cuentan también las imágenes de sede.
- **Lecturas.** Portal, estado de la reserva, «Mis turnos» y el catálogo de la sede muestran la de la sede o, si no hay, la general. `catalogoSede` devuelve `imagenId` (la efectiva), `imagenSedeId`, `imagenServicioId` y `puedeEditarImagen`.
- **Backoffice.** En Servicios y precios, con una sede elegida, «Editar» en la fila suma el bloque «Imagen en {sede}».
- **Sigue pendiente de la etapa 3:** nombre y descripción por sede y el resolvedor `servicioEfectivo` para ellos. Los emails, ventas y reportes no muestran imágenes, así que no cambian.
- **Tests.** `packages/database/tests/imagenes.test.ts`, «imagen propia de la sede».

## Preguntas abiertas

1. ~~¿Servicio propio de la sede o del franquiciado?~~ **Resuelta el 2026-12-10: de cada sede.** El admin de una sede nunca toca lo que ve otra. Para cargar un servicio en varias sedes del mismo franquiciado está «Copiar a otra sede» (etapa 4), que crea un servicio independiente en la otra sede.
2. **¿El admin de sede crea y desactiva servicios propios, o solo los edita?** La propuesta le da todo dentro de su sede.
3. **¿Hace falta que una sede pueda ocultar un servicio global?** Hoy ya puede no habilitarlo (`ServicioSede.habilitado`), y alcanza para que no se ofrezca.
4. **¿Se pasan a propios los servicios que hoy tiene cargados Sicurella?** Con un solo franquiciado da lo mismo. La propuesta los deja globales y los personaliza la sede si hace falta.

# Carrito de reservas: motor y backend · 2026-12-17

Pedido de Lucas del 2026-12-17. El 16/12 se abrieron las reservas web al público y en producción aparecieron clientas que hacían varias reservas para el mismo día: una hizo 7 para el 23/12, otra reservó 4 servicios a la misma hora con 4 profesionales, dos de ellas de manos a la vez.

Es el **PR 3** de la batería de ese día: motor y API. El **PR 4** hace la interfaz del portal (buscador de servicios, cancelar la reserva entera) y agrupa Reservas web por clienta y día. Sin migraciones.

## Decisiones (Lucas, 2026-12-17)

1. **Hasta 5 servicios por reserva**, en una sola reserva con varios ítems. (Es el tope del portal; recepción carga hasta 12, doc 64.)
2. **Uno detrás del otro**, con profesionales distintas si hace falta. Lo que se puede hacer en paralelo se hace en paralelo, con las reglas de simultáneos que ya existían: pares del catálogo (doc 34).
3. **Una sola seña** por el total de la reserva.
4. **Se mantiene el límite** de 2 reservas pendientes de pago por email. Una reserva de 5 servicios cuenta como una.
5. **Bloqueo de superposición** («si, bloquea»): una clienta no puede tener turnos superpuestos si esos servicios no se pueden hacer a la vez. Vale contra sus otras reservas vigentes y dentro de la misma reserva.
6. **«Cualquier profesional»**: sigue el criterio de menor carga (D16), y cada ítem guarda su `eligioCualquiera` (doc 43).

## Qué había y qué faltaba

El motor (doc 16) ya admitía reservas con varios ítems, y la mayor parte del carrito ya funcionaba:

| Tema | Antes de este PR | En este PR |
|---|---|---|
| Servicios en fila | Sí: cada ítem empieza cuando termina todo lo anterior. | Sin cambios. |
| Servicios a la vez | Sí, pero solo con `conAnterior` explícito en el pedido. Desde el portal, solo pares del catálogo. | El motor **arma solo** qué va a la vez. |
| Tope | 4 ítems. | **5** (`MAXIMO_SERVICIOS_RESERVA`). |
| Seña | Ya era una por reserva: la suma de la seña de cada ítem, con un solo pago de Mercado Pago. | Sin cambios; se agregaron tests. |
| Límite de pendientes | 2 por email (`POLITICA_PUBLICA.pendientesPorContacto`). | Sin cambios; se agregaron tests. |
| Locks | Todas las profesionales candidatas de todos los ítems y los recursos, en orden de ID (`bloquearAgenda`), con `conReintento`. | Sin cambios: el carrito usa el mismo camino. |
| Superposición de la clienta | No se controlaba. | **Se bloquea** en el portal. |

## Armado automático

`armadosCarrito(servicioIds, esPar)` en `packages/domain/src/disponibilidad.ts` devuelve las formas de encadenar los servicios, de la preferida a la última:

- Los servicios van **en el orden en que los pidió la clienta**.
- Cada servicio se junta con el **primer servicio posterior que esté suelto y forme par simultáneo** con él. Ese servicio pasa a ir enseguida del primero, con `conAnterior`.
- **Nunca hay tres a la vez:** los pares son de a dos (doc 34: arrancan juntos y el turno dura lo que el más largo).
- Primero se prueba el armado con **todos los pares a la vez**. Después, los que van soltando pares, primero los últimos. Al final, **todo en fila**.

En cada inicio de la grilla, el motor (`buscarTurnos` y `asignarEn`, a través de `Consulta.armados`) **se queda con el primer armado que entra**. Por ejemplo, si manos y pies son par pero a esa hora hay una sola profesional libre que hace los dos, se hacen uno detrás del otro.

**Ejemplo:** carrito `[Manos, Cejas, Pies]`, con manos y pies como par. A las 10:00 queda:

- Manos de 10:00 a 11:00.
- Pies de 10:00 a 10:45, con otra profesional.
- Cejas de 11:00 a 11:30.

**Posiciones:** el turno devuelve los ítems en el orden pedido, aunque el par se haga junto, y la reserva los guarda con esas posiciones. Por eso las respuestas a las preguntas (doc 40), la foto de referencia por posición y `eligioCualquiera` siguen alineados con lo que mandó el portal.

**Cuándo se arma solo:** cuando el pedido viene del portal (`canal: "ONLINE"`), tiene más de un ítem y **ninguno** trae `conAnterior`. Si alguno lo trae, se respeta tal cual, como antes; así el portal actual (un servicio y su par explícito) no cambia de comportamiento. Recepción no se toca: sigue eligiendo a mano qué va a la vez.

## Bloqueo de superposición

`exigirSinSuperposicion` en `packages/database/src/superposicion.ts`. La regla pura es `superposicionesCliente`, en el dominio.

- **Cuándo corre:** dentro de la transacción de `crearReservaPublica`, después de escribir la reserva. Si encuentra un choque, lanza `DatosInvalidos` y la transacción se deshace: la reserva no queda.
- **Contra qué compara:** los servicios nuevos contra los demás de la misma reserva y contra los de sus otras reservas vigentes (`reservaActiva`: confirmadas, atendidas, ausentes y pendientes no vencidas). Las canceladas y las vencidas no cuentan.
- **Cuándo se cruzan dos servicios:** se mira el tiempo del servicio, sin la preparación. Dos servicios pegados (uno termina cuando empieza el otro) no se cruzan.
- **Qué está permitido:** cruzarse con **un solo** servicio, y solo si forman par simultáneo. Nunca tres a la vez.
- **Cómo se identifica a la clienta:** por su ficha. En el portal la ficha sale del email, que es único por organización, así que cliente y email son lo mismo. Las reservas del mismo email se serializan con el lock de contacto (`contacto:<org>:<email>`) que el portal ya tomaba.
- **Respuesta:** 422 `INVALIDO`, recordada por la Idempotency-Key. El mensaje dice con qué turno choca, por ejemplo: «Ya tenés un turno de Manos el 13/10 a las 12:00 en Centro, y se superpone con Cejas. Esos servicios no se pueden hacer a la vez: elegí otro horario.»
- **Alcance:** solo el portal. Recepción puede dar turnos superpuestos a propósito (conoce a la clienta y el local), igual que ya podía combinar cualquier servicio a la vez.

La disponibilidad pública no filtra los horarios que chocarían, porque no sabe quién consulta. El rechazo llega al reservar.

## API pública para el PR 4

No hay rutas nuevas. Las dos que ya había aceptan el carrito.

**`GET /api/public/v1/sedes/{sedeId}/disponibilidad`**

- Parámetros: `?fecha=AAAA-MM-DD&servicio=<id>&profesional=<id|vacío>`. `servicio` y `profesional` son repetibles y van en orden, hasta 5.
- **Sin ningún `aLaVez`**, el servidor arma solo qué va a la vez. Con `aLaVez`, se comporta como antes.
- Cada `TurnoPublico` trae los `items` en el orden pedido, cada uno con su `inicio` y su `fin` (los del par comparten el `inicio`), y el `fin` total del turno.
- Con 6 o más servicios responde 422 «Indicá fecha y entre 1 y 5 servicios».

**`POST /api/public/v1/reservas`**

- `items`: hasta 5 `{ servicioId, profesionalId?, respuestas? }`, **sin `conAnterior`** y en el mismo orden que en la consulta de disponibilidad.
- `inicio`: el del `TurnoPublico` elegido. El servidor revalida bajo lock con los mismos armados. Si el par ya no entra a la vez pero en fila sí, reserva en fila; los horarios finales quedan en la reserva.
- La respuesta trae `sena`, que es **el total** de la reserva, y hay un solo pago.
- Errores nuevos:
  - 422 `INVALIDO` con el mensaje de superposición;
  - 422 `INVALIDO` «Elegí entre 1 y 5 servicios» con más de 5.
- 429 `LIMITE` sigue igual: con 2 reservas pendientes de pago por email, no se puede reservar otra.

**Contrato:** `MAXIMO_SERVICIOS_RESERVA` (5) en `@nailnet/contracts/publico`, con el mismo valor que en el motor. Un test controla que coincidan.

**Sugerencia para el PR 4:** si la clienta ya tiene servicios ese día, ofrecerle sumarlos al carrito, para que no tenga que hacer otra reserva. Con eso, el bloqueo debería saltar muy pocas veces.

## Tests

- **Dominio** (`packages/domain/tests/disponibilidad.test.ts`):
  - armados, con el par no vecino y con dos pares;
  - fila con profesionales distintas y ítems en el orden pedido;
  - el par que no entra a la vez pasa a fila;
  - menor carga en cada ítem;
  - superposición: con par, sin par, pegados, dentro de la misma reserva y nunca tres a la vez.
- **Base** (`packages/database/tests/carrito.test.ts`):
  - tope de 5 en el contrato y en el servidor;
  - armado en fila y a la vez;
  - reserva de 5 servicios con seña total y `eligioCualquiera` por ítem;
  - límite de pendientes;
  - superposición rechazada con otra reserva de la misma clienta, y permitida con el par, con otra clienta o con una reserva cancelada;
  - compatibilidad con un servicio y con el par explícito.

## Manual

En este PR no cambia nada visible para recepción: el portal sigue mandando un servicio, o un servicio y su par. El PR 4 (doc 45) lleva el carrito al portal, agrupa Reservas web y actualiza el capítulo 5 del manual («Turnos que llegan por la web»).

# Sumar o cambiar un servicio en un turno reservado · 2026-12-21

Pedido de Lucas del 2026-12-21: desde el backoffice, agregarle a una reserva otro servicio, a continuación o a la vez (simultáneo). Hasta ahora solo se podía sumar a una atención en curso («+ servicio» en Recepción, doc 31). Para un turno futuro había que cancelarlo y volver a reservar, o sacar un turno aparte que quedaba en otra comanda. Sin migración.

## Decisiones

- **Es la misma reserva.** El servicio se agrega como un ítem más. Una sola comanda al cobrar, y el pago, el aviso de Reservas web y el link de la clienta no cambian.
- **Sin seña extra** (Lucas, 2026-12-21). El ítem sumado se guarda con `sena = null`. La seña pagada sigue siendo la del turno y no se pide un complemento. El precio es el de lista de la sede.
- **No se avisa a la clienta.** Igual que «Cambiar profesional» (doc 43): el evento no encola email.
- **Recepción combina cualquier par a la vez**, como en «Atender ahora». Los pares simultáneos del catálogo (doc 34) siguen siendo solo para el portal.

## `sumarAReserva`

`sumarAReserva({ reservaId, servicioId, profesionalId?, aLaVezDe? })` en `packages/database/src/reservas.ts`:

- **Qué turnos:** confirmados y sin empezar. Una atención empezada sigue con `sumarServicio` (doc 31). Un turno con seña pendiente no se toca, porque cambiaría lo que se está cobrando.
- **Cuándo empieza:**
  - sin `aLaVezDe`, a continuación: cuando termina el último servicio del turno;
  - con `aLaVezDe` (un ítem del turno), junto con ese servicio.

  No puede empezar antes que ahora. Si la clienta ya está, se sienta y se suma desde Recepción.
- **Quién:** la elegida o «cualquiera», con el mismo motor y los mismos locks que una toma de turno (doc 16): jornada, ausencias, otros turnos, apertura de la sede y recursos. Las del turno ya ocupan su horario, así que el motor no le da dos servicios a la vez a la misma persona.
- **«A la vez» no corre lo que sigue.** Si el servicio sumado terminaría después de que empieza el siguiente del turno, se rechaza: correrlo sería reprogramar sin avisar. El mensaje propone sumarlo a continuación o reprogramar.
- **Posición:** el servicio «a la vez» se inserta enseguida de su par (y de los que ya empiezan con él), y los que siguen corren una posición. `reprogramarReserva` reconstruye los «a la vez» por posición e inicio igual al anterior, así que al mover el turno el servicio sumado sigue junto a su par. La corrida va en dos `updateMany` (+1000 y −999) para no chocar con la clave única `(reservaId, posicion)`.
- **Concurrencia:** relee el turno bajo lock y verifica que el inicio calculado no cambió. Escribe con una transición condicional (`CONFIRMADA`, `iniciadaEn` nulo).
- **Historial:** evento `SERVICIO_SUMADO` con `reservado: true`, el inicio y `aLaVezDe`. Distingue lo sumado antes de empezar de lo sumado en atención.
- **Consentimientos:** un servicio que exige consentimiento no se suma a un turno sin ficha (la misma regla que `sumarServicio`).
- **Permisos:** `reserva:gestionar` en la sede del turno.

`resumenReserva` ahora devuelve también `itemId`, `fin` e `iniciadaEn` por turno, para armar el selector.

## `cambiarServicio`

Pedido de Lucas el mismo día: muchas veces la clienta se equivoca al reservar y pide el cambio por WhatsApp. `cambiarServicio({ itemId, servicioId, profesionalId? })` reemplaza el servicio de un ítem, en el mismo horario. Migración `202612270010_servicio_cambiado`, que agrega el evento `SERVICIO_CAMBIADO`.

- **Qué turnos:** confirmados y sin empezar. También uno demorado: su hora pasó y no empezó, porque el motor usa como «ahora» el inicio del turno. Con la atención empezada, el cambio se hace en la comanda al cobrar.
- **Mismo ítem y misma reserva.** El id del ítem no cambia, y tampoco el link de la clienta, el pago ni el aviso de Reservas web. No se manda email.
- **Precio y seña:** precio de lista del servicio nuevo. La seña del ítem no cambia, porque lo pagado es lo pagado.
- **Respuestas de la clienta (doc 40):** se conservan las que el servicio nuevo también pregunta (presión, ocasión). La foto de referencia queda y la limpieza periódica la borra igual.
- **Quién:** la elegida. Sin elegir, la misma persona si hace el servicio nuevo y está libre; si no, cualquiera libre, con el criterio del motor.
- **Horario:** empieza igual.
  - Si el servicio nuevo dura más, no puede terminar después de que empieza el servicio siguiente del turno; para eso está «Reprogramar».
  - Si dura menos, lo que sigue no se adelanta.
  - Tiene que entrar antes del cierre de la sede.
- **Cómo valida sin liberar el ítem:** la base no admite intervalos vacíos (CHECK en `ReservaItem`), así que no se puede «soltar» el ítem dentro de la transacción. En su lugar, la consulta del motor ignora toda la reserva (`ignorarReservaId`) y se le vuelve a sumar a mano lo que ocupan los otros servicios del turno, profesionales y recursos (como `evaluarCambio`, doc 43). Así una profesional no queda con dos servicios a la vez del mismo turno, ni dos servicios a la vez en la misma cabina.
- **Concurrencia:** mismos locks que una toma de turno (doc 16). Relee el ítem bajo lock y actualiza de forma condicional.
- **Historial:** `SERVICIO_CAMBIADO` con el ítem, el servicio y la profesional de antes y después, y los dos precios.

## En el panel

- **Agenda (lista):** «+ Sumar servicio» junto a «Reprogramar», en turnos confirmados sin empezar. Al abrirse carga el catálogo de la sede, el staff y los servicios del turno (`accionOpcionesSumar`). Se elige el servicio, «A continuación (hora)» o «A la vez que X (hora)», y quién lo hace.
- **Reservas web:** el mismo desplegable en reservas confirmadas.
- **«Cambiar servicio»:** en la Agenda, por servicio, junto a «Cambiar profesional»; también en Reservas web. Reusa las opciones de «Sumar servicio».
- **Nuevo turno:** desde el segundo servicio aparece «A la vez que el anterior» (parámetro `j` en la URL, junto a `s` y `p`). Lo respetan los horarios ofrecidos, la duración del resumen y `accionReservar`. Antes la reserva manual de la agenda siempre encadenaba los servicios.
- **Reprogramar:** la vista previa de horarios ahora respeta los servicios a la vez del turno. Antes los consultaba en fila aunque `reprogramarReserva` después los movía juntos.

## Pruebas

`packages/database/tests/sumar-a-reserva.test.ts`:

- a la vez con otra persona y con la misma;
- uno largo que pisaría el siguiente;
- quien no hace el servicio;
- posiciones corridas;
- precio de lista y seña nula;
- evento sin email;
- a continuación con «cualquiera»;
- reprogramar conserva la forma del turno;
- turno cancelado, empezado o ya pasado;
- cierre de la sede;
- permisos.

`packages/database/tests/cambiar-servicio.test.ts`:

- uno más largo que pisaría el siguiente;
- el mismo servicio;
- quien no lo hace;
- se queda la misma persona;
- mismo ítem, precio nuevo y seña igual;
- lo que sigue no se mueve;
- evento sin email;
- a la vez: la del par no puede y elige a otra;
- demorada sí se cambia;
- empezada, cancelada, cierre y permisos.

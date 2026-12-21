# Pasar de a un servicio · 2026-12-21

Caso real del 2026-12-21 en Distrito 57. Candelaria reservó Esmaltado Semi Permanente Manos y Pies seguidos con Agustina. En el salón decidieron que las manos las hiciera Martina, a la vez que Agustina hacía los pies. «Pasar» (doc 31) solo pasaba **todos** los servicios sin terminar de esa profesional, así que recepción usó «+ servicio» en la tarjeta de Agustina y eligió a Martina. Eso **sumó** un tercer servicio (manos con Martina) y no le sacó nada a Agustina:

- la tarjeta de Agustina seguía mostrando manos y pies, terminando 94 minutos después;
- la comanda quedó con las manos dos veces ($48.750 de más) y la comisión de las manos, partida entre las dos.

Sin migración.

## Decisiones

- **«Pasar» elige qué servicios pasan.** Con más de un servicio sin terminar, la tarjeta lista cada uno y recepción destilda los que se quedan. Por defecto pasan todos, como antes.
- **Lo que no empezó, empieza ahora.** Un servicio que ya empezó conserva su horario: lo ya hecho por la primera queda dentro del de la segunda, como antes. Lo que todavía no empezó se adelanta a este minuto, corrido en bloque. Esto vale para lo que recibe la segunda y para lo que le queda a la primera, que acaba de quedar libre. En el caso de Candelaria, los pies de Agustina pasan de las 11:00 a ahora.
- **Si no se puede adelantar, conserva su horario y se dice por qué.** El adelanto exige que los recursos estén libres desde ahora (sillón en uso, ocupado o bloqueado). Para lo que le queda a la primera, también exige que no pise otro turno suyo ni una ausencia. El aviso de la pantalla dice, por ejemplo, «Agustina sigue con Pies a su hora: Sillón 1 está en uso».
- **«+ servicio» no duplica.** Un servicio que ya está en el turno sin terminar no se suma otra vez. El mensaje dice con quién está y manda a «Pasar». Vale también cuando `sentarEspera` suma a una atención en curso.

## `pasarAtencion`

`pasarAtencion({ reservaId, deProfesionalId, aProfesionalId, itemIds?, pisar? })` en `packages/database/src/reservas.ts`:

- `itemIds` vacío o ausente: pasan todos los servicios sin terminar de `deProfesionalId` en ese turno (como antes). Si alguno no es de ella o ya terminó, se rechaza.
- Lock de las dos profesionales y de los recursos del turno (doc 16), y actualización condicional de cada ítem (profesional, inicio y `terminadoEn` nulo).
- La validación de la que recibe (jornada, ausencias, otros turnos, `pisar`) usa el fin ya adelantado.
- Al adelantar se corren `inicio`, `fin`, `ocupaDesde` y `ocupaHasta` del ítem y la ocupación de sus recursos.
- Devuelve `{ adelantadas, sinAdelantar }`: qué profesionales arrancan ahora y, si algo conservó su horario, por qué.
- Auditoría `reserva.atencion_pasada`: suma `quedan`, `adelantadas` + `inicio` y `sinAdelantar` cuando corresponden. Un «Pasar» de todo sin adelanto deja los mismos datos que antes.

`tableroSede` agrega `atencion.items` (id, servicio, inicio y fin de cada uno) para la pantalla.

## Pantalla

- En modo «Pasar», con dos o más servicios, se ve un botón por servicio (tildado = pasa). El último que queda tildado no se puede destildar.
- Las candidatas se evalúan solo con los servicios tildados, con el fin estimado ya adelantado.
- El aviso final dice qué pasó y con qué sigue la primera: «desde ahora», o «a su hora: motivo».

## Pruebas

- `tests/flexibilidad.test.ts`, «doc 50»: el caso de Candelaria (manos pasan, pies se adelantan con su sillón, tablero por profesional, auditoría); «+ servicio» con un servicio repetido; `itemIds` ajeno; sillón en uso que impide el adelanto; «Pasar» sin `itemIds` que adelanta lo no empezado.
- En el navegador, contra una copia local de la demo: manos y pies con Ana, pasar solo el esmaltado a Bea. Bea queda con el esmaltado y Ana con los pies desde ahora, sin errores en la consola.

## Pendiente

- La reserva de Candelaria del 2026-12-21 en producción ya tiene las manos dos veces: se corrige quitando el ítem repetido de la comanda al cobrar.

# Agenda y turnos · 2026-12-28

Cinco cambios pedidos después de la reunión del 2026-12-28. Decisión D38. Continúa los docs 15, 17, 27, 29, 44 y 51. Migración `202701090010_agenda_turnos`.

## 1. Turnos seguidos, sin hueco

Con la grilla de 30 minutos, un turno que terminaba 12:15 dejaba libre recién las 12:30. Ahora también se ofrece **el momento exacto en que la profesional termina otro turno**.

- Vale en el portal, en Nuevo turno, al reprogramar y en la grilla de Tratamientos, para todos los servicios.
- La grilla (`pasoGrillaMinutos`) no cambia: los pegados se suman a sus horarios.
- **Inicio:** fin de la ocupación del turno anterior (incluye su preparación posterior) más la preparación previa del servicio nuevo, redondeado hacia arriba a 5 minutos.
- **De quién es:** fuera de la grilla, algún servicio que arranca en ese momento lo tiene que hacer la profesional que termina ahí. Con «cualquiera» se le asigna a ella, aunque otra tenga menos turnos.
- **Solo turnos de la misma sede:** si termina en otra, hay que contar el traslado, y se ofrece la grilla de siempre.
- El final de una ausencia o de una pausa no genera horarios nuevos: solo el final de un turno.
- Anticipación mínima, horizonte, jornada, apertura y cabinas se validan igual que siempre.

Código: `inicioPegado`, `pegadas`, `buscarTurnos` y `asignarEn` en `packages/domain/src/disponibilidad.ts`; `finesTurno` se carga en `packages/database/src/disponibilidad.ts`. La grilla de Tratamientos repite la cuenta para dibujar (`pegadosDe` en `tratamientos-modelo.ts`), y el servidor vuelve a validar al reservar.

## 2. Más de tres servicios en recepción

| Canal | Antes | Ahora |
|---|---|---|
| Nuevo turno y Atender ahora | 3 | **12** |
| Lista de espera | 2 en la pantalla, 3 en la base | **12**, sin repetir |
| Portal | 5 | 5 (sin cambios, doc 44) |
| Cobrar | 12 | 12 (sin cambios) |

- El máximo de recepción (`MAXIMO_SERVICIOS_RECEPCION`) es el de la comanda (`MAX_SERVICIOS_COMANDA`): todo lo que se reserva junto se puede cobrar junto. Por eso sumar un servicio a un turno que ya tiene 12 se rechaza.
- Las pantallas muestran un renglón vacío a medida que se completan los anteriores.
- En la espera, los servicios que se sientan juntos empiezan a la vez, cada uno con otra persona. Se pueden sentar algunos y dejar el resto esperando.
- **Rendimiento:** la búsqueda de horarios descarta antes las combinaciones que no tienen salida. Un test compara 600 casos al azar contra la búsqueda anterior y dan lo mismo.

## 3. Lo agregado al cobrar se ve en la agenda

Un servicio que se sumaba en la comanda quedaba en la venta, pero no en el día. Ahora aparece con **quién lo hizo** y la marca «Agregado al cobrar».

- **Sin horario y sin ocupar lugar:** nadie registró a qué hora se hizo, así que no se inventa. No cambia la disponibilidad.
- **Línea de tiempo:** debajo del nombre de la profesional («+ Kapping al cobrar»), con enlace al turno. No hay bloque en la pista.
- **Lista de la Agenda:** dentro de la fila de la reserva. Al filtrar por una profesional también vienen los turnos donde solo figura por un agregado.
- **Tratamientos:** en el panel del turno elegido.
- Si la administración corrigió quién lo hizo (doc 57), se muestra la corrección. Las ventas anuladas no cuentan. No se muestran precios.

Código: `packages/database/src/agregados-cobro.ts`. `agendaSede` y `agendaDia` devuelven `agregados`.

## 4. El nombre de quien no tiene ficha

La línea de tiempo y la grilla de Tratamientos decían «Sin ficha» aunque recepción hubiera anotado el nombre. Ahora muestran ese nombre.

## 5. «Viene con otra persona»

Una marca en el turno (`Reserva.vieneConOtra`), sin nombre, edad ni ficha de quien viene.

- Se tilda en Nuevo turno, en Atender ahora y en el panel de Tratamientos. Después se cambia desde **⋯** en la Agenda o desde el panel de Tratamientos.
- Se ve en la Agenda, en las tarjetas de Manos y pies (por llegar, llegaron, atendiendo y por cobrar) y en el panel de Tratamientos.
- Se conserva al reprogramar y al sentar a la clienta. No se puede cambiar en un turno cancelado o vencido.
- Es un aviso: no cambia horario, servicios ni cobro. Cada cambio queda en la auditoría (`reserva.viene_con_otra`).
- El portal no la pregunta ni la muestra.

Código: `marcarVieneConOtra` en `packages/database/src/reservas.ts` y `components/marcar-con-otra.tsx`.

## Verificación

- `packages/domain/tests/disponibilidad.test.ts`: pegados, preparación y redondeo, ausencias, «cualquiera», varios servicios, topes por canal y la comparación al azar.
- `packages/database/tests/agenda-turnos.test.ts`: 12:15 pegado a 12:15 en recepción y en el portal, seis servicios desde recepción, rechazo de seis en el portal, espera con cinco servicios, la marca al reprogramar y lo agregado al cobrar en el día.

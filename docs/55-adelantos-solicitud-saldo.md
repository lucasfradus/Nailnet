# Adelantos con pedido y aprobación, y saldo a cobrar · 2026-12-22

Pedido del usuario: el staff pide el adelanto con su acceso, lo aprueba el franquiciado y lo paga la administración, que ve los que esperan aprobación. Cada persona del staff ve en su pantalla su saldo a cobrar, con el detalle de los adelantos. Decisión **D33** (04-decisiones.md).

Reemplaza el registro directo de la etapa 4 del doc 42. La entrega, la confirmación del staff, el descuento y la anulación siguen como estaban.

## Circuito

| Paso | Quién | Permiso | Estado |
|---|---|---|---|
| Pedir | La persona, desde **Mis comisiones**. Por quien no tiene acceso, la administración desde **Comisiones › Adelantos** (o desde la persona) | ficha propia, o `liquidacion:cargar` en la sede | `PENDIENTE` |
| Aprobar | El franquiciado en sus sedes, o el master | `liquidacion:aprobar` | `APROBADA` |
| Rechazar, con motivo | El mismo. También uno aprobado que no se pagó | `liquidacion:aprobar` | `RECHAZADA` |
| Cancelar | Quien lo pidió, mientras no se haya pagado | propio, o cargado por ese usuario | `CANCELADA` |
| Pagar | La administración (o el dueño) | `liquidacion:cargar` | `PAGADA` |

- **Uno abierto por persona y sede.** Un índice único parcial frena el doble clic.
- **Pagar** crea el `Adelanto` y su gasto en la misma transacción (`registrarAdelantoEn`). Si la caja está cerrada y sale en efectivo, no queda nada a medias: el pedido sigue aprobado.
- **Quien no tiene usuario** no puede confirmar que lo recibió: su adelanto queda `CONFIRMADO` al pagarlo. Sin eso nunca se descontaría.
- **Pedir más que el saldo** se puede: el dueño ve el saldo de la persona junto al pedido, con el aviso «Pide más que su saldo», y decide.
- La administración no puede entregar un adelanto sin aprobación.

## Dónde se ve

- **Comisiones › Adelantos** (`/comisiones/adelantos`): esperan aprobación, aprobados para pagar y los últimos 20 resueltos, de todas las sedes del usuario.
- **Inicio:** el dueño, los que tiene que aprobar; la administración, los que esperan al dueño y los que faltan pagar; el staff, su saldo.
- **Mis comisiones:** saldo, pedir, pedidos propios y adelantos.

## Saldo a cobrar

`miSaldo` y `saldoEnSede` (`packages/database/src/liquidaciones.ts`) usan el mismo cálculo que la liquidación, sin guardar nada.

- **Tramo:** desde el día siguiente a la última liquidación no rechazada de esa sede hasta hoy. Si nunca se liquidó, desde el 1.º del mes. Como mucho, los 93 días de una liquidación.
- **Suma:** comisiones de servicios cobrados, descuentos por ventas anuladas, sueldo de los días del tramo y horas con salida marcada.
- **Resta:** los adelantos confirmados que faltan descontar, hasta dejarlo en 0.
- **Aparte, sin sumar ni restar:** lo que está en liquidaciones sin pagar, los servicios que la clienta no terminó de pagar, los adelantos sin confirmar y los días sin salida marcada.
- **«Tus comisiones del período»** (antes «Vas a cobrar») sigue siendo el total de servicios de las fechas elegidas.

## Datos

Migración `202701020010_solicitud_adelanto`: tabla `SolicitudAdelanto` y enum `EstadoSolicitudAdelanto`.

- Un `CHECK` ata cada estado a sus datos: aprobada con quién y cuándo, rechazada con motivo, pagada con su adelanto.
- Un trigger impide borrar un pedido, cambiar sus datos o volver atrás.
- **Auditoría:** `comision.adelanto.solicitar`, `.aprobar`, `.rechazar`, `.cancelar` y `.pagar`, además de las de siempre.
- **Pruebas:** `tests/solicitudes-adelanto.test.ts` y `validarPedidoAdelanto` en dominio.

## Límites

- No hay aviso por mail ni WhatsApp: los pendientes se ven al entrar.
- El monto pedido no se edita: el dueño lo rechaza con motivo y se vuelve a pedir.

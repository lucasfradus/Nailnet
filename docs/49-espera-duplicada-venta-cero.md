# Espera duplicada y servicios en $0 · 2026-12-18

Origen: un caso real en Distrito 57 el 2026-12-18. Un cliente sin turno quedó "en el limbo" en la lista de espera. Con la base de producción (solo lectura) se reconstruyó qué pasó (horas del local):

1. 17:52, recepción lo anota en la espera como «nicolas» (masaje, pide a Mariana). Mariana estaba atendiendo.
2. 18:02, Mariana se libera. En vez de sentar a «nicolas», recepción lo **anota de nuevo** como «nicolas alfaro» y lo sienta a los 6 segundos.
3. 19:03 termina y 19:15 se cobra el turno con el masaje en **$0 y sin cobros** (lista $75.000).

Quedaron dos huecos: la primera espera sigue abierta en el tablero (y sólo se podía cerrar como «Se fue», que ensucia el reporte de quienes se van sin atenderse), y el $0 no dice por qué. Esa tarde hubo otra venta cerrada en $0 (Belleza de Manos + Masaje, $111.250 de lista).

Código: `packages/database/src/tablero.ts` (`agregarEspera`, `pareceLaMisma`, `EsperaRepetida`, `esperaDuplicada`), `packages/database/src/ventas.ts` (`lineasDeComanda`), `packages/database/src/reportes.ts`, `apps/backoffice/src/app/(panel)/recepcion/` (`salon-alta.tsx`, `salon.tsx`, `tratamientos.tsx`, `acciones.ts`). Migración `202612270010_espera_duplicada`.

## 1. Aviso al anotar a alguien que ya está esperando

`agregarEspera` busca las esperas abiertas (`ESPERANDO`) de la sede de las últimas 12 horas (`VENTANA_DUPLICADA_MS`). Si alguna **parece la misma persona** lanza `EsperaRepetida` (un `DatosInvalidos` con la espera encontrada) y no anota nada.

`pareceLaMisma(a, b)`:

| Caso | ¿Misma? |
|---|---|
| Las dos con ficha | Sólo si es la misma ficha. Fichas distintas nunca son la misma persona. |
| Mismo teléfono (últimos 8 dígitos, al menos 6) | Sí, aunque el nombre o el servicio cambien. |
| Mismo primer nombre, sin acentos ni mayúsculas, y algún servicio en común | Sí («nicolas» y «Nicolás Alfaro» por masaje). |
| Otro caso | No. |

Es un aviso, no una traba (como «Sentar igual»). En «Llegó sin turno» aparecen dos botones:

- **Es la misma: elegir a …** deja elegida la espera que ya estaba, para sentarla. No se anota nada nuevo.
- **Es otra persona: anotarla igual** reenvía con `igual=1` y se anota sin chequear.

Dos recepcionistas anotando a la vez a la misma clienta no se frenan entre sí (no hay lock): el caso que se ataca es el de una sola persona que se olvida de la primera tarjeta. Para lo que se escape queda el punto 2.

## 2. Cerrar una espera como duplicada

Nuevo estado `DUPLICADA` en `EstadoEspera` (migración aditiva, `ALTER TYPE … ADD VALUE`). Cada tarjeta de la lista de espera (Manos y pies y Tratamientos) suma **Anotada dos veces**, con confirmación. `esperaDuplicada` cierra con las mismas reglas que `esperaSeFue` (permiso `reserva:gestionar` en la sede, sólo si sigue esperando, `cerradaEn`/`cerradaPorId`).

En Reportes (doc 30) una espera duplicada **no cuenta**: no suma a anotadas, atendidas, «se fueron» ni sin cerrar.

## 3. Un servicio con precio no se cobra $0 a mano

En `lineasDeComanda` (cobro de un turno y cambio de precio de una venta): si un servicio termina en $0 sin ser bonificado (doc 33) ni canje de gift card (doc 35), y su precio para el medio es mayor que cero, se rechaza:

> «Masaje Descontracturante» quedó en $0: si no se le cobra, usá «Bonificar» y poné el motivo

Así todo servicio regalado queda con motivo (y sin comisión, como ya hace la bonificación). Un servicio **sin precio** en la sede (lista 0 o vacía) puede seguir yendo en $0. Las ventas viejas no se tocan.

No se pudo ver en producción si la línea de $0 del 18/12 era un precio escrito a mano o una bonificación con motivo: si era lo segundo, la regla nueva no la habría frenado y el problema fue sólo de criterio.

## Pendiente

- Avisar al cerrar la caja de esperas abiertas, turnos empezados sin «Terminó» y atendidos sin cobrar (hoy la lista «por cobrar» se corta a los 7 días).
- Cobrar directo desde la tarjeta de la espera (armar el turno atendido y pasar a la comanda) para el walk-in que se atiende y se cobra en el momento.

# Dashboard de la sede · 2026-12-18

Pedido del usuario el 2026-12-18: ver de un vistazo la información clave del local. Es para la **administración de sede** (confirmado por el usuario el 2026-12-18) y se muestra en **Inicio**, arriba de los avisos y los accesos directos. El consolidado entre sedes para el dueño sigue siendo L04.

Código: `packages/domain/src/reportes.ts` (`mismoTramoMesAnterior`, `variacion`, `diferenciaPuntos`), `packages/database/src/dashboard.ts` (`dashboardSede`), `apps/backoffice/src/app/(panel)/dashboard.tsx` y `page.tsx` (Inicio).

## Quién lo ve

Quien tiene `reporte:leer` sobre la sede elegida arriba: master, franquiciado y administración de sede, como Reportes. Recepción y el staff ven el Inicio de siempre. `dashboardSede` vuelve a autorizar con `reporteSede`: una sede fuera del alcance es `AccesoDenegado`, y la pantalla entonces no muestra el dashboard. La banda **Ahora** sale del tablero de recepción, que pide `reserva:gestionar`: quien ve reportes sin ese permiso ve el resto sin esa banda.

## Qué muestra

No hay definiciones nuevas: cada número es el de Reportes (doc 30) o el del tablero (doc 29) para su período.

| Banda | Indicador | De dónde sale |
|---|---|---|
| Ahora | En el local, atendiendo, libres | Tablero: staff con la entrada marcada en la sede o atendiendo en ella. |
| Ahora | Esperando y la espera más larga | Tablero: lista de espera de hoy más las clientas con turno que llegaron y esperan. La espera más larga se marca en rojo desde 15 minutos. |
| Ahora | Por cobrar | Tablero: turnos atendidos sin venta. |
| Ahora | Caja | Si hay caja abierta y su efectivo esperado (apertura más movimientos). Es de toda la sede. |
| Hoy | Turnos, vendido, cobros por medio, ocupación | `reporteSede` del día. «Por atender» = confirmados más pendientes de pago. |
| Hoy | Reservas web sin ver | El contador de Reservas web (doc 45). Sin permiso de turnos, no aparece. |
| Mes | Ventas netas, ticket promedio, atendidos, ocupación, ausentismo, clientas nuevas | `reporteSede` del 1 del mes a hoy contra el **mismo tramo del mes anterior** (del 1 al mismo número de día, sin pasarse del último día de ese mes: el 31 de marzo contra todo febrero). Variación en % para importes y cantidades, en puntos para porcentajes. Sin base en el mes anterior: «Sin dato del mes anterior». |
| Mes | Ventas por día | Nuevo en `reporteSede`: `ventas.porDia`, vendido neto de las ventas vigentes por fecha de la venta (con universo, solo sus líneas). El dashboard completa con cero los días sin ventas y alinea los dos meses por número de día. |
| Para resolver | Cajas con diferencia | Cierres de los últimos `CAJAS_CON_DIFERENCIA_DIAS` (7) con faltante o sobrante. |
| Para resolver | Gift cards por vencer | No anuladas, con algún servicio sin canjear, que vencen en los próximos `GIFT_CARDS_POR_VENCER_DIAS` (15). |

Siguen en Inicio, como antes, los avisos de incidencias, adelantos y liquidaciones (doc 42).

## Por universo

Si la sede tiene servicios de los dos universos, arriba aparecen «Toda la sede / Manos y pies / Tratamientos», con el mismo slug en la URL que Recepción y Reportes (`/?universo=manos`). Se aplica la regla de Reportes (doc 30, «Por universo»): ticket promedio y cobros por medio no se calculan, y el vendido es el de los servicios del universo. La banda Ahora usa el tablero de ese universo. La caja y «Para resolver» son de toda la sede.

## Fuera de esta etapa

- **Stock bajo**: los productos no tienen un mínimo cargado. Hace falta agregarlo para poder avisar.
- **Consolidado del dueño** (varias sedes juntas): L04.
- El dashboard pide tres reportes (mes, mes anterior y hoy). Si con más datos se vuelve lento, el paso siguiente es un `reporteSede` con solo las secciones que usa.

## Verificación

- Dominio (`packages/domain/tests/reportes.test.ts`): mismo tramo del mes anterior (fin de mes, enero contra diciembre, bisiesto), variación con base cero y diferencia en puntos.
- Integración (`packages/database/tests/dashboard.test.ts`): turno atendido y cobrado en efectivo hoy, presencia y espera en el tablero, caja abierta con su efectivo esperado, serie del mes con un valor por día, caja cerrada con faltante en «Para resolver», recepción y sede ajena rechazadas.
- Backoffice local con la demo: Inicio con la administración de sede y con recepción.

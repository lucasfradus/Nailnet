# Reportes financieros · 2026-12-31

Pedido de la reunión del 2026-12-28 (decisión D46). Migración `202701160010_finanzas`, aditiva. Usa las cajas del doc 66.

## Quién

Permiso `reporte:financiero`: master y franquiciado, siempre con alcance sobre la sede. Para los demás, las pantallas y los CSV responden 404. **[SUPUESTO]** Reportes (doc 30) y el tablero de Inicio (doc 48) siguen visibles para la administración.

## Qué fecha usa cada uno

| Pantalla | Fecha | Fuente |
|---|---|---|
| Resultado | Venta; gasto; cobro, para la comisión del medio | Ventas, gastos y movimientos de cuentas |
| Cashflow | Día en que la plata está disponible | Movimientos de todas las cajas |
| Posición de cajas | Saldo al terminar un día | Movimientos y cierres de recepción |
| Ingresos | Cobro | Cobros, señas online y cashback de salidas |
| Egresos | Gasto; cobro, para la comisión del medio | Gastos sin anular y comisiones |

## Resultado

- **Ingresos:** servicios, productos, packs y gift cards vendidos, señas de clientas que faltaron y cashback.
- **Egresos:** comisiones de medios de pago y gastos por rubro. Los sueldos son gastos y cuentan el día en que se pagan.
- **Margen operativo:** resultado sobre ingresos. Sin ingresos no se informa.
- **No suman ni restan:** aportes, pases y ajustes de saldo.
- **Se informan aparte:** aportes, compras de stock, sueldos aprobados sin pagar y sesiones de packs que se deben, con la parte del precio que les toca.
- Una gift card o un pack cuentan cuando se venden. Usarlos no vuelve a contar.
- **[SUPUESTO] Compras de stock:** no generan un gasto (doc 26), así que no restan. Si restaran, se contarían dos veces las que también están en Gastos.
- **[SUPUESTO] Seña de quien faltó:** es del local y cuenta el día del turno. La que quedó a favor de la clienta no cuenta.

## Cashflow

- Suma todas las cajas, así que un pase no lo cambia.
- **Ajustes y arqueo** es la diferencia entre el saldo real del día y los conceptos conocidos: ajustes, entradas y salidas sueltas, arqueo y fondo de apertura. El cuadro siempre cierra contra el saldo de las cajas.
- **Proyección desde hoy:** cobros por acreditar con su comisión, sueldos aprobados sin pagar y gastos previstos. No estima ventas futuras.
- **[SUPUESTO]** Los sueldos aprobados y los previstos vencidos se proyectan para hoy.
- Lo cobrado o gastado sin caja no entra en el cuadro y se avisa.

## Posición de cajas

- Disponible: movimientos con `disponibleDesde` hasta esa fecha. A acreditar: cobrados hasta esa fecha que se acreditan después.
- Recepción: lo contado en el último cierre o, con la caja abierta, lo inicial más sus movimientos.
- La de hoy coincide con la pantalla Cajas.

## Rubros

`CategoriaGasto.rubro`: personal, alquiler, insumos, servicios, impuestos, regalías u otros. Se asigna en **Gastos → Categorías**, con el mismo permiso que editar la categoría. Las existentes quedan sin rubro y el Resultado las nombra. La categoría «Comisiones», que crea el sistema para los sueldos, cuenta como personal si no tiene otro.

Cambiar el rubro reagrupa también los períodos anteriores: no modifica ningún gasto.

## Gastos previstos

`GastoPrevisto`: fecha, monto, categoría y descripción; se puede repetir hasta 12 meses. No es un gasto.

- **Pagar** registra el gasto real con fecha de hoy, desde la caja elegida y con el importe que se pagó, en una sola transacción.
- Si ese gasto se anula, el previsto vuelve a estar pendiente.
- **Quitar** lo deja de proyectar, sin borrarlo.
- Alta, pago y baja quedan en auditoría.

## Límites

- Una sede por vez.
- Períodos de hasta un año y 5.000 movimientos por detalle.
- Los sueldos se cuentan cuando se pagan, no por la semana trabajada.
- El Resultado no es un informe contable ni impositivo.

## Verificación

- `packages/domain/tests/finanzas.test.ts`: permisos por rol, margen, armado del cashflow y previstos.
- `packages/database/tests/finanzas.test.ts`: la posición es la suma de los movimientos de cada caja y coincide con Cajas; aportes, pases y ajustes no cambian el resultado; el detalle de egresos da lo mismo que el Resultado; sueldos en partes, previstos pagados a la vez y anulados, señas de ausentes, cierre con diferencia y accesos rechazados.
- Navegador con base local: las seis pantallas, los CSV, el pago de un previsto, la asignación de un rubro y administración con 404.

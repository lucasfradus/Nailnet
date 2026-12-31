# Cajas de la sede · 2026-12-29

Segundo cambio de la reunión del 2026-12-28 (PR 2 del listado). Decisión D42. Continúa los docs 25 (gastos), 27 (caja), 32 (medios de pago), 36 (facturación), 55 (adelantos) y 62 (sueldos). Migración `202701130010_cajas`, solo aditiva. Reglas puras en `packages/domain/src/cuentas.ts`; repositorio en `packages/database/src/cuentas.ts`.

Hasta ahora el sistema solo sabía cuánto efectivo había en recepción. Lo cobrado por posnet o transferencia no tenía dónde quedar, y un sueldo pagado por transferencia no salía de ningún lado.

## Qué cajas hay

| Tipo | Ejemplo | Cómo nace |
|---|---|---|
| Efectivo de recepción | Recepción | Una por sede, con ella. **No cambia nada**: apertura, arqueo y cierre siguen en `Caja` y `MovimientoCaja` (doc 27) |
| Efectivo | Oficina | Con la sede. Recibe los alivios |
| Aportes de socios | Aportes | Con la sede. Cada aporte guarda quién lo hizo. No es venta ni ingreso del resultado |
| Posnet o cuenta digital | Recaudadora, Posnet Mercado Pago | A mano, una por cada posnet o cuenta |

En la base, la caja es `CuentaSede`: el nombre `Caja` ya lo usa la sesión de efectivo de recepción. Se renombra y se desactiva, no se borra. No se puede desactivar con saldo ni mientras un medio de pago entre en ella.

El saldo de Recepción se lee de su caja abierta o, cerrada, de lo contado en el último cierre. No se duplica en otra tabla.

## Qué se configura

Nada está fijo en el código. Cada condición vale **desde una fecha** (hoy o más adelante) y no se edita: se carga otra. Lo ya cobrado conserva sus valores.

- **Por medio de pago** (`CondicionMedioPago`): a qué caja entra, comisión del proveedor (%) y en cuántos días acredita. El descuento o recargo a la clienta sigue en Medios de pago de la sede (doc 32).
- **Por caja digital** (`CondicionCuenta`): cashback (%) y sobre qué: lo que **sale** de la caja o lo que se **cobra**.

Un medio sin caja configurada se cobra igual que antes y no suma en ninguna. Por eso el cambio no modifica nada hasta que el dueño lo configura. No se rellena lo cobrado antes: el saldo que la cuenta ya tenía se carga con un ajuste.

## Movimientos

`MovimientoCuenta` es de solo inserción, como la caja y los gastos. Se corrige con un reverso.

| Movimiento | Cuándo |
|---|---|
| Cobro | Al cobrar una venta con un medio que tiene caja, por el importe **bruto** |
| Comisión del proveedor | Con el cobro, aparte, con el porcentaje congelado |
| Cashback | Con cada cobro o con cada salida, según la caja |
| Gasto o pago | Un gasto, un sueldo o un adelanto que sale de esa caja |
| Pase | Las dos puntas de un pase entre cajas |
| Aporte | Dinero de un socio |
| Ajuste de saldo | El saldo al empezar, o una diferencia con la cuenta real. Con motivo |

**Disponible** es la suma de lo que ya se acreditó; **a acreditar**, lo que falta. Ejemplo del pedido: $100.000 por Transferencias CC, con 3,5 % y 3 días, dejan $96.500 a acreditar, y a los tres días pasan a disponible. La venta sigue diciendo $100.000.

**Seña online:** la cobra Mercado Pago sin pasar por una venta. Entra a la caja del medio de tipo Mercado Pago, también si queda a devolver (el dinero está en la cuenta), y sale cuando Mercado Pago informa la devolución. Un pago que figura en otra cuenta no entra. Las gift cards online ya pasan por una venta.

**Anular un cobro** revierte también su comisión y su cashback. Si no se había acreditado, la anulación lleva la misma fecha de acreditación. Un cobro anulado puede dejar el saldo en negativo: la pantalla lo avisa.

## Pases y alivio

- Un pase tiene su salida y su entrada en la misma transacción, con motivo y sin aprobación. El total de la sede no cambia (salvo el cashback, si la caja de origen lo da sobre las salidas).
- Se anula **entero**, con otro pase al revés. Por eso la punta que toca la caja de recepción no se puede revertir sola desde ahí.
- Desde recepción es una **Salida** de su caja, que tiene que estar abierta: el arqueo la descuenta como siempre.
- No se puede sacar más de lo disponible. La base lo controla además del repositorio, con la caja bloqueada.

## Pagar desde una caja

Gastos, sueldos y adelantos preguntan **¿De qué caja sale?** El medio depende de la caja: de una de efectivo sale efectivo; de una digital, cualquier otro. «Ninguna» deja solo el gasto, como antes. Anular el gasto devuelve el dinero a su caja.

**Sueldos en partes:** una liquidación aprobada se paga con uno o varios pagos (`PagoLiquidacion`), cada uno con su gasto y su caja.

- Queda **Pagada** al completar el total, y ahí se genera el recibo, que dice cuánto se pagó con cada medio.
- Los pagos nunca superan el total: lo controla la base.
- Si se anula el gasto de una parte antes de completarla, ese importe vuelve a figurar como pendiente.
- Con pagos hechos no se puede rechazar: primero se anulan sus gastos.

## Posnet Mercado Pago

Un medio de tipo **Mercado Pago** pide factura automática por cada cobro, si la sede la tiene encendida (doc 36). Vale también para un posnet. Se elige al crear el medio:

- tipo **Mercado Pago**: cada cobro del posnet se factura solo;
- tipo **Tarjeta de débito** o **Tarjeta de crédito**: no se factura solo; se puede facturar a mano desde la venta.

El tipo no se cambia después. No se creó ningún medio en producción: lo hace el dueño, con el tipo que corresponda.

Si se crea más de un medio de tipo Mercado Pago, la seña online entra a la caja del primero de la lista que esté activo.

## Permisos

| Permiso | Quién |
|---|---|
| `cuenta:leer`, `cuenta:operar` | Franquiciado (sus sedes) y master |
| `cuenta:alivio` | Además, administración y recepción: solo de Recepción a una caja de efectivo |

La administración elige la caja al pagar, pero no ve saldos: si no alcanza, el mensaje no dice cuánto hay.

## Supuestos a confirmar

1. **Transferencias CC** es la cuenta «Recaudadora»: 3,5 %, 3 días y 1 % de cashback sobre lo que sale. Hay que cargarla.
2. El plazo de acreditación se cuenta en **días corridos**.
3. «Transferencia saliente» incluye gastos, pagos y pases que salen de esa caja.
4. Al anular un cobro, el proveedor **devuelve la comisión**. Si no fuera así, se corrige con un ajuste.
5. Recepción y administración pueden hacer el alivio, y no lo pueden anular.
6. La administración no ve los saldos.

## Pantallas

- **Cajas** en el menú del dueño (reemplaza a «Caja»): saldos, pases, aportes, a qué caja entra cada medio y alta de cajas. La caja de recepción es la segunda pestaña.
- **Cajas › una caja**: movimientos, ajuste, cashback, nombre y estado.
- **Caja** (recepción y administración): igual que antes, con **Alivio**.

El cashflow y la posición de cajas a una fecha están en Finanzas (doc 70).

## Verificación

- `packages/domain/tests/cuentas.test.ts`: porcentajes exactos, el caso de $100.000, cashback, vigencias y validaciones.
- `packages/database/tests/cuentas.test.ts`: permisos por rol y sede, cobro y anulación, pase de $50.000 sin cambio del total, alivio y arqueo, saldo insuficiente, gastos simultáneos, sueldo en partes desde dos cajas y reglas de la base.
- `packages/database/tests/pagos.test.ts`: seña online, notificación repetida, a devolver y reembolso.

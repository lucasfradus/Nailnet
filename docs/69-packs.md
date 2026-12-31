# Packs de sesiones · 2026-12-31

Pedido de la reunión del 2026-12-28 (decisión D45). Migración `202701150010_packs`.

Un pack es personal y vale solo en la sede donde se compró. Por eso tiene modelo propio y no es una gift card (doc 35), cuyo código usa quien lo tenga.

## Qué se carga

**Catálogo → Packs**, por sede, con permiso `catalogo:precios`: servicio, sesiones que paga, sesiones de regalo, precio de lista, días para usarlo, comisión por sesión, comisión por la venta, si se empieza desde el portal y si se vende. No hay ningún valor fijo en el código.

- El precio lleva el ajuste de cada medio de pago, como cualquier servicio (doc 32). Confirmado el 2026-12-31.
- Al venderlo se copian todas las condiciones a `PackCliente`: editar el pack no cambia los vendidos.

## Sesiones

`SesionPack` es una sesión puesta en un turno.

| Estado | Cuándo | Cuenta para el total |
|---|---|---|
| `RESERVADA` | Tiene turno | Sí |
| `USADA` | El turno se atendió | Sí |
| `PERDIDA` | Faltó sin cancelar | Sí |
| `LIBERADA` | Se canceló, o la administración la devolvió | No |

- **Vigencia:** corre desde el día del primer turno, no desde la compra. Todas las sesiones tienen que caer adentro. Una sesión perdida cuenta como primer turno. **[SUPUESTO]**
- **No se pasa del total ni se usa vencido.** Lo controlan el repositorio, con el pack bloqueado, y la base.
- **Reprogramar** pasa la sesión al turno nuevo.
- **Devolver una sesión perdida:** solo la administración, con motivo y auditoría. **[SUPUESTO]**
- Hasta que no esté pagado por completo, solo se puede usar en el mismo cobro en que se compra.

## Vender y usar

- **Al cobrar un turno:** «¿Compra un pack?» lo suma al cobro. El servicio de hoy pasa a ser la primera sesión y no se cobra aparte.
- **Sin turno:** Ventas → Packs → Vender pack, cobrado en el acto.
- **Usar una sesión:** al dar el turno desde la agenda («¿Usa su pack?») o al cobrar («Con pack»). El turno no pide seña y la línea queda en $0.
- Exige ficha: un turno sin ficha no puede comprar ni usar un pack.
- Una venta con pack no permite «Cambiar el precio»: se anula y se hace de nuevo.
- **Anular la venta** da de baja el pack. Si ya se usó en otra visita, no se puede anular. Anular el cobro de una sesión la deja otra vez disponible para cobrar.

## Portal

La clienta reserva **solo el primer turno**, sin seña, y ve que ese día paga el pack completo en el local. El resto lo agenda la sede.

| Endpoint | Qué hace |
|---|---|
| `GET /api/public/v1/sedes/{sedeId}/packs` | Packs que se pueden empezar online |
| `POST /api/public/v1/reservas` con `packId` | Reserva el primer turno; exige un solo servicio, el del pack |

- Queda «Sin pagar» hasta que se cobra. Al cobrar ese turno viene elegido.
- Uno sin pagar por clienta. **[SUPUESTO]** Si cancela, falta o no lo compra, se da de baja solo.
- Con la API anterior todavía viva durante el deploy, el portal no muestra packs y se reserva igual que siempre.

## Comisiones

Se liquidan junto con las demás (docs 33 y 62), con los porcentajes de cada pack.

- **Por sesión:** a quien la hace, también en las de regalo, sobre el precio en efectivo del servicio. Reemplaza a su porcentaje habitual para ese servicio.
- **Por la venta:** una sola vez, cuando el pack queda pagado por completo, sobre el precio en efectivo del pack. Confirmado el 2026-12-31.
- **A quién le toca la venta:** la última persona que le hizo a la clienta un servicio de la misma categoría que el del pack, en esa sede. Si lo compra al cobrar un turno, cuenta esa misma visita, aunque sea la primera. Confirmado el 2026-12-31. Si lo reservó en el portal, solo lo anterior a esa reserva. **[SUPUESTO]** Si nadie la había atendido, no se paga.
- **Cambiar a quién le toca:** la administración, desde la venta, con motivo y auditoría, mientras no esté en una liquidación.
- **Si se anula la venta** ya liquidada, se descuenta en la próxima, como con cualquier servicio.

## Dónde se ve

Ficha de la clienta (usadas, con turno, perdidas, vencidas y disponibles, con cada turno), Ventas → Packs, detalle de la venta, recibo, historial y Reportes, separado de los servicios.

## Límites

- Un pack es de un solo servicio.
- No se transfiere, no pasa de sede y no se devuelve en parte.
- La clienta no ve sus sesiones disponibles en «Mis turnos».
- Los packs vendidos antes de este cambio no se cargan solos.
- Un masaje que además tiene regla de comisión propia paga el porcentaje del pack, no los dos.

## Verificación

- `packages/database/tests/packs.test.ts`: un 4 + 1 genera cinco comisiones por sesión y una sola por la venta; rechaza la sexta sesión y un turno posterior al vencimiento; sin visita previa no paga la venta; dos cobros simultáneos no usan la misma sesión; portal, reprogramación, falta, cancelación y anulaciones.
- `packages/domain/tests/packs.test.ts`: vigencia, cupos y validación.

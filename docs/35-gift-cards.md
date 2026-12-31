# Gift cards · 2026-12-03

Pedidas por Sicurella en la reunión del 2026-12-02 y definidas con el usuario el 2026-12-03. La etapa 1 cubre la **venta en caja y el canje en el cobro**; la etapa 2, la **compra online desde el portal** con Mercado Pago.

## Lo que se decidió

| Tema | Decisión |
|---|---|
| Qué regala | **Uno o varios servicios**, no un monto. Cubre el servicio aunque después suba de precio: no se cobra diferencia. |
| Quién la usa | **Código al portador**: la canjea quien lo tenga. |
| Dónde se vende | En caja (etapa 1) y online desde el portal (etapa 2). |
| Vencimiento | **6 meses** desde la emisión (`VIGENCIA_GIFT_CARD_MESES`). |
| Dónde se canjea | **Solo en la sede que la vendió**. |
| Cómo se canjea | **De a un servicio**, en distintas visitas, hasta agotarla. |

## Modelo

Migración `202612030030_gift_cards`.

- **`GiftCard`:**
  - código único en la organización, con formato `SIC-XXXX-XXXX` (CHECK) y un alfabeto sin I, L, O, 0 ni 1, porque se dicta y se tipea;
  - sede, venta que la emitió (una por venta), quién la compra, para quién, email, mensaje, emisión, vencimiento y anulación.
- **`GiftCardItem`:**
  - un servicio por fila, con su nombre y su precio al venderla;
  - `canjeadoEn` y `ventaItemId` (la línea del cobro que lo usó) van juntos (CHECK).
- **`TipoItemVenta.GIFT_CARD`:** la venta de la tarjeta es un ítem de venta, sin turno, servicio ni producto. El CHECK `VentaItem_forma` suma esa rama. Así el dinero entra a la caja, a los cobros y a los reportes como cualquier venta.

## Venta en caja

Ventas › Gift cards › «Vender gift card»:

1. Se eligen los servicios con el buscador. Se pueden regalar los que están habilitados en la sede y tienen precio, hasta 6.
2. Se cargan quién la compra (obligatorio), para quién, el email para mandarle el código y un mensaje.
3. Se elige el medio de pago: cada botón muestra el total con el precio de ese medio.

En el servidor:

- `registrarVenta` recibe `giftCard`. La venta cuesta lo que suman los servicios con el precio del medio (ajuste, precio fijo y redondeo, igual que el resto de las ventas, doc 32).
- `cobroTotal` cobra todo con ese medio sin que la pantalla mande el monto: lo calcula el repositorio.
- La tarjeta se emite **en la misma transacción** que la venta (`emitirGiftCard`).
- Con email se encola el envío (`email.gift_card`). El mail lleva el código, los servicios, la sede con su dirección y el vencimiento, y avisa que el código lo puede usar quien lo tenga.
- Sin email, la ficha de la tarjeta tiene «Imprimir» (la hoja de impresión deja solo la tarjeta).

## Canje en el cobro

En el cobro de un turno, «¿Trae gift card?» busca por código. Acepta mayúsculas o minúsculas, espacios y el código con o sin «SIC». Si la tarjeta no se puede usar, dice por qué: otra sede, anulada, vencida o ya usada.

Si se puede, cada línea cuyo servicio está disponible en la tarjeta ofrece «Con gift card»:

- **La línea se cobra $0, pero la profesional cobra su comisión**, con la base de siempre (precio en efectivo, doc 33). A diferencia de un bonificado, el local ya cobró el servicio al vender la tarjeta. No se combina con bonificado.
- El repositorio vuelve a validar todo al cobrar:
  - la tarjeta es de esta sede;
  - está vigente y su venta está cobrada por completo;
  - el servicio no se canjeó;
  - el servicio coincide con el de la línea.
- El canje se confirma con una escritura condicional: **dos cobros simultáneos no usan el mismo servicio**.
- El detalle de la venta marca la línea «Gift card · canjeado con SIC-…», y la ficha de la tarjeta muestra cada servicio con su canje y el link al cobro.

## Anulaciones y cambios

- **Anular el cobro de un canje** libera el servicio: vuelve a estar disponible en la tarjeta.
- **Anular la venta de una tarjeta** la anula. Si ya tiene servicios canjeados, no se puede.
- **Cambiar el precio aplicado** (doc 32) no se permite en una venta con gift card, porque volver a registrarla emitiría otra tarjeta o perdería el canje. Se anula y se registra de nuevo.

## Compra online (etapa 2)

En el portal, el botón **Regalar** abre el formulario: sede (si hay más de una), de 1 a 6 servicios, nombre y email de quien compra y, opcional, nombre y email de quien la recibe y un mensaje. Se paga con Mercado Pago (Checkout Pro, la misma cuenta de la sede que cobra las señas).

- **Precio**: el de lista del momento, congelado en la compra (`CompraGiftCard.servicios`). El link de pago vence a los 30 minutos.
- **Sin cuenta de Mercado Pago** en la sede, el portal responde «Esta sede todavía no vende gift cards online».
- **Límite**: 10 compras iniciadas por IP y por hora.
- **Acreditación**: el webhook y el worker son los de las señas. `aplicarPago` reconoce el checkout por `compraGiftCardId` y llama a `aplicarPagoCompra`. Con el pago aprobado, la venta se registra igual que en caja:
  - la registra el actor sistema (`ACTOR_SISTEMA`; la ficha de la venta dice «compra online»);
  - el cobro va por Mercado Pago, sin caja;
  - la tarjeta se emite y el mail con el código va a quien la recibe o, si no hay su email, a quien la compra.
- **Idempotencia**: un solo pago aprobado por compra (índice único). Un segundo pago aprobado, o uno con montos que no cierran, queda `A_DEVOLVER` en Incidencias de pago.
- **Pago tardío**: si se acredita después de vencido el link, la tarjeta se emite igual, porque el dinero ya entró.
- **Vuelta al portal** (`?giftcard=retorno`): el portal guarda el token de la compra en `sessionStorage` y pide al backend que consulte el pago. Después consulta cada 3 segundos, hasta 2 minutos. Cuando se acredita, muestra el código; si no, avisa que llega por email. El estado sale siempre del backend, nunca de los parámetros de la URL.
- **API pública**:
  - `POST /sedes/{sedeId}/gift-cards` devuelve el token y la URL de pago;
  - `GET /gift-cards/compras/actual` (token en `Authorization`) devuelve el estado de la compra;
  - `POST /gift-cards/compras/actual/verificar` encola la consulta del pago.

## Reportes

La venta de gift cards va en su propio rubro (`giftCards`), aparte de servicios y productos: es dinero cobrado por servicios que todavía no se hicieron. Cuando se canjea, el servicio cuenta como realizado, con $0 de venta y su comisión.

## Pendiente

- Vigencia configurable por organización (hoy, una constante de 6 meses).
- Reenviar el mail del código desde la ficha de la tarjeta.

## Verificación

- `tests/gift-cards-online.test.ts` (etapa 2) cubre estos casos:
  - sede sin Mercado Pago;
  - precio de lista, link de pago y retorno al portal;
  - pago aprobado: venta de sistema, tarjeta emitida y código en el portal;
  - pago repetido sin duplicar y segundo pago `A_DEVOLVER`;
  - monto distinto `A_DEVOLVER` y pago tardío que se emite igual;
  - retorno del portal y token inválido.

- `npm run test:domain` (127): código, normalización, vencimiento, estado, validación y plantilla del mail.
- `npm run test:database`: `tests/gift-cards.test.ts` cubre estos casos:
  - venta con precio de lista y con el precio del medio;
  - código y vencimiento;
  - mail encolado, o no encolado sin email;
  - validaciones;
  - búsqueda tolerante y aviso de otra sede;
  - canje a $0 con comisión;
  - servicio que no coincide;
  - canje repetido;
  - anulación del cobro y de la tarjeta;
  - tarjeta sin cobrar;
  - `cobroTotal`;
  - bloqueo del cambio de precio;
  - dos canjes simultáneos;
  - tarjeta vencida.
- En el navegador, con base local: venta de una gift card con débito, ficha con el código, canje en el cobro de un turno (el esmaltado a $0 y el resto cobrado), detalle de la venta y tarjeta en estado «Usada».

## Packs · 2026-12-31

Los packs de sesiones son personales y tienen modelo propio (doc 69).

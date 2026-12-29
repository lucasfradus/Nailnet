# Facturación electrónica y recibos · 2026-12-04

Cierra D9 y F05/M02 en lo que hace falta para operar: Factura C a consumidor final con Facturante, emitida sola por cada cobro que entra por Mercado Pago (se puede apagar por sede), a mano para cualquier venta, con nota de crédito al anular, y recibos sin validez fiscal para cualquier venta.

**Decisiones del usuario (2026-12-03):**
- Factura C (Sicurella es monotributo).
- Facturas automáticas **solo** para lo cobrado por Mercado Pago, con la posibilidad de apagarlas.
- Facturar a mano cualquier venta.
- Recibos parecidos a una factura, sin validez fiscal.
- Usar las credenciales de Facturante Testing que usa Clicnet.

Migración `202612040020_facturacion`. Código:
- cliente de la API en `packages/integrations/src/facturante.ts`;
- comprobantes, recibos y emisión en `packages/database/src/facturacion.ts`;
- enganches en `ventas.ts` (cobros y anulación) y `pagos.ts` (seña aprobada);
- trabajos `facturacion.emitir` y `facturacion.conciliacion` en el worker;
- pantallas en la venta (comprobantes, facturar, recibo) y en la sede (*Cobros y facturación*).

## Qué se factura

| Origen | Cuándo | Importe | Condición de venta |
|---|---|---|---|
| Seña online (Mercado Pago) | Al aprobarse el pago, en la misma transacción. Todavía no hay venta: la factura queda contra el `Pago` | El de la seña | Pago electrónico (6) |
| Cobro con medio Mercado Pago (gift card online, QR o link en el mostrador) | Al registrar el cobro, en la misma transacción | El del cobro | Pago electrónico (6) |
| Manual, desde la venta | Cuando recepción toca «Facturar» en una venta **cobrada por completo** | Lo que falta: total − facturas vigentes de la venta − la factura de su seña | La del medio con el que más se cobró |
| Nota de crédito | Al anular una venta con facturas emitidas | La de cada factura | La de la factura |

- **Automática apagada** (`ConfiguracionSede.facturaAutomaticaMp = false`): no se factura sola ninguna de las dos primeras filas. La manual sigue disponible. Por defecto está encendida, pero solo actúa si la sede tiene la facturación configurada para el ambiente.
- **Sin doble factura:** la manual descuenta lo ya facturado (también la seña), así que una venta con seña facturada por Mercado Pago se factura solo por el saldo. Una factura descartada, o revertida por una nota de crédito vigente, deja de contar.
- **Gift cards:** se factura la venta de la tarjeta, ya sea automática por Mercado Pago o a mano. El canje va a $0 en la venta, así que no se vuelve a facturar.
- **Receptor:** si la ficha de la clienta tiene DNI, CUIT, CUIL o pasaporte, la factura sale a su nombre. Si no, a consumidor final anónimo («Otro», número 0). En la manual se puede indicar otro receptor; el CUIT y el CUIL se validan con el dígito verificador.
- **Descripción:** lo vendido (sin lo bonificado ni lo canjeado). La seña dice «Seña · servicios del turno». Va un solo ítem por el importe a facturar.

## Configuración de la sede

En *Cobros y facturación*, con el permiso `sede:credenciales` (franquiciado dueño o master):
1. **Datos fiscales** del ambiente: CUIT, razón social y punto de venta de ARCA. Ya existía (doc 11).
2. **Cuenta de Facturante:** Company ID, Subsidiary ID, **ID del punto de venta en Facturante** (campo nuevo, `posId`: el ID interno, por ejemplo 9493, distinto del número de ARCA), usuario y contraseña (cifrados).
3. **Probar conexión:** autentica y lee el punto de venta. Avisa si no puede emitir Factura C (la letra depende de la condición registrada en Facturante, no de NailNet).
4. **Factura automática:** encender o apagar.

Con los datos fiscales y la cuenta completos, la sede queda «Lista para facturar». El ambiente sale de `NAILNET_AMBIENTE`, igual que los pagos: producción solo con `produccion`. `FACTURANTE_URL_PRUEBA` y `FACTURANTE_URL_PRODUCCION` permiten cambiar las URLs (por defecto `synctest.facturante.com` y `sync.facturante.com`).

**Posnet de Mercado Pago (2026-12-29):** un medio de tipo Mercado Pago se factura solo también si es un posnet. Para que no, se crea con tipo tarjeta. Ver [66-cajas.md](66-cajas.md).

## Emisión

1. El comprobante (`ComprobanteFiscal`) se crea **antes** de enviar, en la transacción del cobro o del pedido:
   - con el CUIT, la razón social y el punto de venta congelados;
   - con un código externo único (`NN-F-<id>` o `NN-NC-<id>`);
   - con el trabajo `facturacion.emitir` encolado.
2. El worker lo toma pasándolo de `PENDIENTE` a `EMITIENDO` con una actualización condicional: dos entregas del trabajo no envían dos veces.
3. Facturante responde casi siempre en el acto (13 a 20 s). Según la respuesta:

| Resultado | Estado | Qué pasa después |
|---|---|---|
| Autorizada | `AUTORIZADO` | Se guardan número, CAE, vencimiento y PDF |
| En proceso en ARCA | `EN_PROCESO` | La conciliación (cada 10 minutos) lo consulta por su ID interno. Solo lee, nunca reemite |
| Rechazada por ARCA | `RECHAZADO` | Se ve el motivo en la venta y se puede reintentar |
| Error seguro (datos, credenciales) | `ERROR` | No se emitió. Se reintenta a mano |
| Error pasajero (sin créditos, Facturante caído al autenticar) | `PENDIENTE` | La cola reintenta, hasta 5 intentos; después queda `ERROR` |
| Timeout, red o 5xx sin detalle | `INCIERTO` | **No se reintenta solo.** Facturante no rechaza un código externo repetido y su búsqueda no está disponible, así que reenviar a ciegas puede duplicar la factura. En la venta, «No existe en Facturante: reintentar» pide confirmar que se revisó su panel |
| El worker se cortó a mitad del envío (15 minutos en `EMITIENDO`) | `INCIERTO` | Lo marca la conciliación |

**Nota de crédito:** espera a que su factura esté autorizada (la cola reintenta con espera creciente). Si la factura terminó rechazada, en error o descartada, la nota se descarta.

## Anulación de una venta

En la misma transacción de la anulación:
- las facturas que no se llegaron a emitir (`PENDIENTE`, `ERROR`, `RECHAZADO`) pasan a `DESCARTADO`;
- las demás reciben su nota de crédito C, asociada a la factura (prefijo, número, CUIT y fecha).

La factura de la seña no se toca: la seña sigue cobrada en Mercado Pago y queda libre para otra venta del mismo turno (doc 27).

## Devolución de la seña · 2026-12-05

Cuando Mercado Pago informa que la seña se reembolsó o tuvo un contracargo (el pago pasa a `REEMBOLSADO`), en la misma transacción su factura recibe el mismo trato que al anular una venta:
- si no se llegó a emitir, pasa a `DESCARTADO` («Seña devuelta antes de emitirse»);
- si se emitió, recibe su nota de crédito C, asociada a la factura y con el mismo pago.

Es idempotente: una factura tiene como mucho una nota de crédito, y otra notificación del mismo reembolso no cambia nada. La factura de una seña devuelta tampoco se puede reintentar.

## Gift card online devuelta · 2026-12-05

Cuando Mercado Pago reembolsa (o contracarga) el pago que compró una gift card online, en la misma transacción las facturas de su venta reciben el mismo trato que al anularla:
- no emitida: `DESCARTADO` («Gift card devuelta antes de emitirse»);
- emitida: nota de crédito C asociada.

Además:
- la venta ya no se puede facturar a mano, y la factura no se puede reintentar;
- la pantalla de la venta lo explica.

Solo cuenta el pago que la pagó. Un pago que ya estaba «a devolver» (duplicado, monto distinto) no tenía venta: su reembolso es la devolución esperada.

**La tarjeta no se anula sola:** puede haberse canjeado ya, y lo resuelve una persona (doc 35). Para eso aparece en Incidencias como «Gift card devuelta y todavía vigente» (doc 28). Anular la venta anula la tarjeta, sin crear otra nota de crédito, y la incidencia se cierra sola.

## Envío por email · 2026-12-05

- **Automático:** cuando una factura o una nota de crédito pasa a `AUTORIZADO` y tiene email del receptor, se encola `email.comprobante` en la misma transacción. Va una sola vez, aunque la cola repita la emisión. El email del receptor sale de:
  - la ficha de la clienta;
  - en una gift card online, el email de quien la compró.
- **A pedido, desde la venta** (permiso `venta:registrar`):
  - «Enviar el comprobante por email» en cada comprobante autorizado;
  - «Enviar el recibo por email» con el recibo ya emitido.

  El email viene prellenado con el de la clienta y se puede cambiar. Un doble clic al mismo email en el mismo minuto manda uno solo. Cada envío queda en la auditoría.
- **Qué lleva:**
  - comprobante: número, fecha, detalle, importe, emisor, CAE y el enlace al PDF de Facturante (el documento con validez fiscal);
  - recibo: lo vendido, los totales y los cobros, con «Documento no válido como factura».
- **Reintento:** si falla, aparece en Incidencias como trabajo fallido y se reintenta desde ahí (`email.comprobante` y `email.recibo` son idempotentes).

## Incidencias · 2026-12-05

Los comprobantes que necesitan a una persona aparecen en la bandeja de incidencias (doc 28): no emitidos (`ERROR`), rechazados por ARCA, a revisar (`INCIERTO`) y demorados (más de 2 h `EN_PROCESO`). Desde la ficha se reintenta la emisión con el mismo código externo; con un incierto, pide confirmar que no está en el panel de Facturante.

## Recibos sin validez fiscal

- «Emitir recibo» en cualquier venta no anulada (`venta:registrar`).
- Uno por venta (`ReciboVenta`), con numeración correlativa por sede: 8 dígitos, sin huecos. Un lock por sede serializa los pedidos simultáneos.
- La hoja tiene el formato de una factura:
  - letra **X**;
  - razón social, CUIT y dirección de la sede;
  - número y fecha;
  - cliente, ítems, descuento, seña y cobros por medio;
  - la leyenda «Documento no válido como factura».
- Se imprime o se guarda como PDF desde el navegador. Si la venta se anula después, el recibo muestra «VENTA ANULADA».

## Calibración (heredada de Clicnet)

El cliente se portó del de Clicnet, que ya emite en producción. Lo que costó rechazos allá:
- éxito por `communicationStatus` del cuerpo, no por el HTTP;
- `/Token` en PascalCase y el resto en camelCase;
- fechas `yyyy-MM-ddT00:00:00` (con dd/mm/yyyy, ARCA rechaza con 10016);
- `good`, `sellCondition` y `dates` dentro de `header.detail`;
- en Factura C, `vat` 3 (si no, 10035) y `priceType` 2, precio bruto;
- consumidor final con `taxTreatment` 4 (3 es Exento) y anónimo con «Otro»/0 (DNI 0 da 100045);
- los códigos de documento son los de Facturante, no los de ARCA (DNI es 5);
- el usuario sin «mailto:».

## Prueba real · 2026-12-04

- La cuenta Monotributo de Testing que usa Clicnet entrega token, pero Facturante rechaza con 401 toda llamada autenticada. Es un problema de esa cuenta, no del cliente: el pedido es idéntico al de Clicnet.
- Con autorización del usuario se probó en **producción**, con una cuenta Monotributo real, usando el cliente de `@nailnet/integrations`:
  - una Factura C de $ 1 a consumidor final;
  - su nota de crédito asociada.
  - Ambas salieron autorizadas en el acto, y se leyeron bien el número, el prefijo, el CAE, el vencimiento y el PDF.
  - Facturante observa: «Se setea Address = Dirección de la Sucursal del POS por no estar informado».
- `GET /Pos/{id}` responde `response.pos[].books[].type`, no `response.books`. Corregido en `probarConexion`.

## Pendiente

- **Cargar la credencial en la sede de staging** y probar el circuito completo con un cobro de Mercado Pago.
- **Webhook de Facturante:** no hace falta mientras la conciliación consulte cada 10 minutos.
- **Adjuntar el PDF** en el email, en lugar del enlace a Facturante.

## Verificación

- `npm run test -w @nailnet/integrations`, cliente de Facturante (9 pruebas):
  - forma calibrada del pedido;
  - receptor y nota de crédito;
  - lectura de la respuesta;
  - éxito por `communicationStatus`;
  - errores seguros, reintentables e inciertos;
  - renovación del token ante un 401;
  - token inválido sin enviar el comprobante;
  - consulta, prueba de conexión y fechas.
- `npm run test:database`:
  - `facturacion.test.ts`:
    - sin configurar no factura;
    - automática por Mercado Pago, emitida una sola vez;
    - manual con receptor y sin doble factura;
    - automática apagada;
    - `ERROR`, reintento, error pasajero e `INCIERTO`;
    - conciliación de `EN_PROCESO` y de envíos colgados;
    - nota de crédito, descarte y nota que espera a su factura;
    - recibos correlativos y simultáneos;
    - permisos.
  - `pagos.test.ts`: la seña aprobada se factura una sola vez.
  - `facturacion.test.ts`, «email»: envío automático al autorizarse (una vez, solo con email), contenido del email, envío a pedido (validación, permiso, solo autorizados, doble clic) y recibo.
  - `gift-cards-online.test.ts`: la factura de la gift card le llega a quien la compró; la devolución genera una sola nota de crédito, bloquea facturar y no anula la tarjeta; devuelta antes de emitirse, se descarta.
- `npm run test:domain`: plantillas de factura, nota de crédito y recibo (escape, enlace solo https).
- A mano en el backoffice local (con datos simulados):
  - la sección de la sede;
  - la venta con la factura automática autorizada (número, CAE y PDF);
  - «Facturar» en una venta con débito, que la deja en cola;
  - la hoja del recibo.

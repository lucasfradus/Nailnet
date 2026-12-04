# Integraciones de servidor

Clientes de proveedores externos. No importar desde booking (lo impide el lint): solo el backoffice y el worker.

- `mercadopago`: Checkout Pro (crear preferencia, consultar pago). Ver docs/23-pagos-mercadopago.md.
- `resend`: emails transaccionales (envío con idempotencia y transporte falso para desarrollo). Ver docs/24-emails.md.
- `facturante`: Factura C y nota de crédito con la API REST de Facturante (token, emisión, consulta, prueba de conexión). Ver docs/36-facturacion.md. `npm run facturante:prueba` emite una factura de $1 en Testing con credenciales de variables de entorno.

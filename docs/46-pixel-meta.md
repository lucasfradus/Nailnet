# Pixel de Meta en el portal · 2026-12-17

Pedido de Lucas del 2026-12-17: conectar el pixel de Meta al portal de reservas (`turnos.sicurella57.ar`) para medir las campañas de Facebook e Instagram. No hay migraciones, rutas nuevas ni cambios en el backoffice.

## Cómo se activa

- El id del pixel va en la variable **`VITE_META_PIXEL_ID`** del servicio `booking` en Railway. Ver doc 22.
- Es una variable `VITE_`, así que se incrusta en el build: después de cargarla o cambiarla hay que **redesplegar el portal**.
- Sin la variable, o con un valor que no sea solo dígitos, el portal no carga nada de Meta. Así queda en desarrollo y en la demo.
- El id no es un secreto. Meta lo muestra en el HTML de cualquier sitio que tenga el pixel.

## Qué se mide

Se usan solo eventos estándar, que Ads Manager reconoce sin configuración extra:

| Evento | Cuándo | Valor |
|---|---|---|
| `PageView` | Se abre el portal (una vez por carga; los pasos no recargan la página) | — |
| `AddToCart` | Se suma un servicio a la reserva, desde Servicio o con «Sumar otro servicio» | Precio de lista del servicio |
| `InitiateCheckout` | Se elige día y horario | Precio de lista del total |
| `Schedule` | La reserva se crea (la clienta mandó sus datos) | Precio de lista del total |
| `Purchase` (`content_category: Seña`) | Mercado Pago aprueba la seña (`pago = APROBADO`) | La seña pagada |
| `Purchase` (`content_category: Gift card`) | Se acredita una gift card comprada online (doc 35) | El total de la gift card |

- Todos los eventos van en ARS. Se mandan los ids y nombres de los servicios (`content_ids`, `content_name`) y la cantidad (`num_items`).
- Una reserva sin seña llega hasta `Schedule` y no genera `Purchase`.
- Tanto `Schedule` como los dos `Purchase` se miden **una sola vez por reserva o compra en ese navegador**, con una marca en `localStorage` (`nailnet.pixel.*`). Por eso no se repiten al recargar la pantalla de la reserva ni al volver de Mercado Pago.

## Privacidad

- **No se manda ningún dato personal:** nada de nombre, email, teléfono ni alergias. Tampoco va el token de la reserva, que da acceso a ella.
- No se usa Advanced Matching.
- Si un bloqueador corta el script de Meta, la reserva sigue igual: cada llamada está protegida y no hace nada.

## Código

- **`apps/booking/src/pixel.ts`:**
  - `iniciarPixel()` carga el script oficial y manda el `PageView`. Se llama desde `main.tsx`.
  - `pixel.*` agrupa un método por evento.
  - `primeraVez()` evita repetir un evento.
- **Llamadas:**
  - `App.tsx`: sumar un servicio, elegir el horario y crear la reserva.
  - `reserva.tsx`: la seña aprobada.
  - `regalar.tsx`: la gift card pagada.
- **Tests:** `apps/booking/tests/pixel.test.ts`.

## Pendiente

- **API de Conversiones (servidor):** el pixel del navegador pierde parte de los eventos por bloqueadores y por iOS. Mandar el `Purchase` también desde el backoffice, al aprobarse el pago en el webhook de Mercado Pago, con un `event_id` compartido para que Meta deduplique, recuperaría esas conversiones. Para eso hace falta un token de acceso de Meta, que es secreto y va solo en el backoffice.
- **Verificar el dominio** `sicurella57.ar` en el Business Manager y priorizar `Purchase` en la configuración de eventos.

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
| `Contact` | Se toca WhatsApp: el botón flotante o el de la reserva | — |
| `AddToCart` | Se suma un servicio a la reserva, desde Servicio o con «Sumar otro servicio» | Precio de lista del servicio |
| `InitiateCheckout` (`Reserva`) | Se elige día y horario | Precio de lista del total |
| `InitiateCheckout` (`Gift card`) | Se toca «Pagar» en una gift card | El total de la gift card |
| `Schedule` | La reserva se crea (la clienta mandó sus datos) | Precio de lista del total |
| `AddPaymentInfo` (`Seña`) | Se toca «Pagar seña» | La seña |
| `Purchase` (`content_category: Seña`) | Mercado Pago aprueba la seña (`pago = APROBADO`) | La seña pagada |
| `Purchase` (`content_category: Gift card`) | Se acredita una gift card comprada online (doc 35) | El total de la gift card |

- Todos los eventos van en ARS. Se mandan los ids y nombres de los servicios (`content_ids`, `content_name`) y la cantidad (`num_items`).
- Una reserva sin seña llega hasta `Schedule` y no genera `Purchase`.
- Tanto `Schedule` como los dos `Purchase` se miden **una sola vez por reserva o compra en ese navegador**, con una marca en `localStorage` (`nailnet.pixel.*`). Por eso no se repiten al recargar la pantalla de la reserva ni al volver de Mercado Pago.

### Parámetros (2026-12-29)

- `content_category`: de qué es el evento (`Reserva`, `Seña`, `Gift card` o `WhatsApp`). Separa, por ejemplo, el `InitiateCheckout` de un turno del de una gift card.
- `sede`: nombre de la sede. Con más de una sede, permite una conversión por local.
- `categoria_servicio`: categorías del catálogo («Nails, Masajes»). No va en `AddPaymentInfo` ni en `Purchase`, que solo conocen los nombres de los servicios.
- `contents`: id, cantidad y precio de cada servicio, en los mismos eventos que `content_ids`.
- `Schedule` lleva `eventID = reserva-<id de la reserva>`, para que Meta descarte el repetido el día que también lo mande el servidor. El id no da acceso a la reserva.

### Con qué evento optimizar

**`Schedule`**, no `Purchase`. Casi todo lo que se reserva online no lleva seña (el 2026-12-29, 66 de 79 servicios), así que esas reservas nunca generan un `Purchase`: entre el 4 y el 29 de diciembre entraron 148 `Schedule` y ningún `Purchase`. Del 22 al 28, el pixel midió 96 `Schedule` contra 103 reservas online del sistema.

### PageView duplicado (corregido el 2026-12-29)

El script de Meta suma solo un `PageView` cuando la página cambia de dirección. El portal la cambia al fijar la sede (`/` pasa a `/verdi`), así que esas visitas contaban doble. `fbq.disablePushState = true` lo apaga. Al publicarlo, los `PageView` bajan sin que haya menos visitas.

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
  - `App.tsx`: sumar un servicio, elegir el horario, crear la reserva y el WhatsApp flotante.
  - `reserva.tsx`: ir a pagar la seña, la seña aprobada y el WhatsApp de la reserva.
  - `regalar.tsx`: ir a pagar la gift card y la gift card pagada.
- **Tests:** `apps/booking/tests/pixel.test.ts`.

## Pendiente

- **API de Conversiones (servidor):** el pixel del navegador pierde parte de los eventos por bloqueadores y por iOS. Mandar el `Purchase` también desde el backoffice, al aprobarse el pago en el webhook de Mercado Pago, con un `event_id` compartido para que Meta deduplique, recuperaría esas conversiones. Para eso hace falta un token de acceso de Meta, que es secreto y va solo en el backoffice.
- **Verificar el dominio** `sicurella57.ar` en el Business Manager.
- **Asistencia y venta real:** de las 159 reservas tomadas del 22 al 28 de diciembre (online y en recepción), 40 se cancelaron y 22 quedaron ausentes. Avisarle a Meta desde el servidor cuándo la clienta vino y cuánto pagó permitiría medir ventas y no solo turnos.

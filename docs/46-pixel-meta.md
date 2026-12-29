# Pixel de Meta en el portal · 2026-12-17

Pedido de Lucas del 2026-12-17: conectar el pixel de Meta al portal de reservas (`turnos.sicurella57.ar`) para medir las campañas de Facebook e Instagram. Desde el 2026-12-29 también avisa el servidor (ver «Eventos desde el servidor»).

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
- `Schedule` lleva `eventID = reserva-<id de la reserva>`, para que Meta descarte el repetido que manda el servidor. El id no da acceso a la reserva.
- `Schedule` lleva `tipo_cliente` (`nuevo` o `habitual`), que calcula el servidor (doc 67). Va solo en el evento del navegador: el del servidor no lo lleva. Falta si no se pudo calcular.

### Con qué evento optimizar

**`Schedule`**, no `Purchase`. Casi todo lo que se reserva online no lleva seña (el 2026-12-29, 66 de 79 servicios), así que esas reservas nunca generan un `Purchase`: entre el 4 y el 29 de diciembre entraron 148 `Schedule` y ningún `Purchase`. Del 22 al 28, el pixel midió 96 `Schedule` contra 103 reservas online del sistema.

### PageView duplicado (corregido el 2026-12-29)

El script de Meta suma solo un `PageView` cuando la página cambia de dirección. El portal la cambia al fijar la sede (`/` pasa a `/verdi`), así que esas visitas contaban doble. `fbq.disablePushState = true` lo apaga. Al publicarlo, los `PageView` bajan sin que haya menos visitas.

## Eventos desde el servidor (2026-12-29, D41)

Lucas aprobó el 2026-12-29 mandar reservas, asistencia y ventas con email y teléfono en hash, y sumar el aviso en los términos. Los manda el **worker** por la API de Conversiones.

| Evento | Qué pasó | Valor | `event_id` |
|---|---|---|---|
| `Schedule` (`website`) | Reservó en el portal. Es el mismo que manda el pixel: Meta cuenta uno | Precio de lista del total | `reserva-<id>` |
| `TurnoAtendido` (`physical_store`, evento propio) | El turno se marcó atendido | — | `atendido-<id>` |
| `Purchase` (`physical_store`, `content_category: Venta en el local`) | Se cobró la venta del turno | Lo cobrado en el local, **sin la seña** | `venta-<id>` |

- **De qué reservas:** solo las hechas en el portal con el pixel activo, después de publicar esto y con el aviso aceptado. No se manda nada de clientas anteriores ni de turnos tomados en recepción.
- **Reprogramadas:** la asistencia y la venta se atribuyen a la primera reserva de la cadena.
- **Demora:** el worker busca cada 10 minutos. La asistencia y la venta esperan una hora, para dar tiempo a corregirlas. Una venta anulada después de esa hora ya fue avisada y Meta no permite retirarla.
- **La seña** la sigue midiendo solo el pixel, por eso se descuenta de la venta.
- **Si Meta falla o el token vence**, cada evento se reintenta durante casi un día. Meta no acepta eventos de más de 7 días. La reserva y el cobro nunca dependen de esto.

### Cómo se activa

1. En Meta, **Administrador de eventos → Crece Local → Configuración → API de conversiones**, generar el token de acceso.
2. En Railway, servicio `worker` de producción: `META_PIXEL_ID` (el mismo id del portal) y `META_ACCESS_TOKEN`. El token es secreto: nunca en el repo ni en un chat.
3. Para probar, `META_TEST_EVENT_CODE` con el código de **Probar eventos**. Sacarlo al terminar.

Sin las dos primeras variables no se busca ni se encola nada. Si están mal, el worker lo dice en el log y sigue con lo demás.

### El aviso

- Es un término más, con la clave `publicidad-meta` («Medición de nuestra publicidad»). La migración lo publica en las organizaciones que ya tienen términos; en una nueva hay que publicarlo con esa clave. Se acepta junto con los demás al reservar.
- **En el portal no tiene recuadro propio** (pedido del 2026-12-29): se lee como último párrafo de los términos de la reserva, en una versión más corta. Se acepta y se revoca por separado. Si se saca el aviso, el envío se corta: no se manda nada de quien no lo aceptó.
- El texto se cambia en **Configuración → Consentimientos**, con la misma clave. Conviene que lo revise quien se ocupa de lo legal.
- **Si una clienta pide que no se compartan sus datos**, en su ficha se registra la revocación. Se deja de mandar desde ese momento, incluso lo que ya estaba en la cola, y volver a reservar no lo reactiva. El pixel de su navegador sigue midiendo sin email ni teléfono.

## Privacidad

- **Desde el navegador no se manda ningún dato personal:** nada de nombre, email, teléfono ni alergias. Tampoco va el token de la reserva, que da acceso a ella.
- **Desde el servidor** van el email y el teléfono en SHA-256, las cookies del pixel (`_fbp`, `_fbc`) y, en `Schedule`, el navegador y la página. Nunca el nombre, las alergias, los servicios ni la IP. El hash no es anónimo: Meta reconoce a la persona si ya tiene su email o su teléfono.
- El trabajo en la cola guarda solo ids. El origen (`OrigenMeta`) se borra a los 90 días.
- No se usa Advanced Matching.
- De dónde vino cada reserva se guarda en NailNet y no se manda a Meta (doc 67).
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
  - `pasos.tsx`: al reservar manda `medicion` (las cookies del pixel).
- **Servidor:**
  - `packages/database/src/publico.ts`: guarda `OrigenMeta` en la transacción de la reserva.
  - `packages/database/src/meta.ts`: busca qué avisar y arma cada evento.
  - `packages/integrations/src/meta.ts`: normaliza, aplica el hash y llama a Meta.
  - `apps/worker/src/manejadores.ts`: los trabajos `meta.busqueda` y `meta.evento`.
- **Tests:** `apps/booking/tests/pixel.test.ts`, `packages/integrations/tests/meta.test.ts` y `packages/database/tests/meta.test.ts`.

## Pendiente

- **Activar el envío del servidor:** cargar el token (ver «Cómo se activa») y confirmar en **Probar eventos** que llegan los tres. Falta comprobar con Meta que acepta `TurnoAtendido` como evento del local.
- **Seña y gift card desde el servidor:** esos `Purchase` salen solo del navegador y se pierden si la clienta no vuelve de Mercado Pago.
- **Verificar el dominio** `sicurella57.ar` en el Business Manager.
- **Por qué importa la asistencia:** de las 159 reservas tomadas del 22 al 28 de diciembre (online y en recepción), 40 se cancelaron y 22 quedaron ausentes.

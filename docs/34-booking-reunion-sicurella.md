# Booking: ajustes de la reunión con Sicurella · 2026-12-03

Reunión con Sicurella del 2026-12-02. Los pedidos de booking se dividieron en tres PRs. Este doc registra lo decidido con el usuario y lo que implementa cada uno. Complementa al doc 33 (cuenta de cliente).

## Decisiones

| Tema | Decisión |
|---|---|
| Servicios en el portal | Desplegable por categoría. Arranca abierta la del servicio elegido antes, o la primera. |
| «Cualquier profesional» | Sin cambios: fue una confusión en la reunión. El motor ya ofrece un horario solo si hay una profesional habilitada libre (D16). |
| Botón «Actualizar estado» | Se saca: la pantalla consulta el estado sola. |
| Confirmación | Muestra la dirección del local y el WhatsApp de la sede, en el portal y en el email. |
| Validar el email | Con un **código de 6 dígitos** y perfil **sin contraseña**. Se reutiliza la cuenta de cliente (doc 33). |
| Cuándo se valida | En «Tus datos», **antes** de retener el horario. La reunión pidió hacerlo al final, pero así nadie pierde el turno por tardar con el email. |
| Alergias y sensibilidades | Van en la **ficha**: una lista de las comunes y un campo «otra». |
| Hablar o no | Se elige **en cada turno**: charlar, tranquila o sin preferencia. |
| Servicios en simultáneo | Parametrizado **por par de servicios**. La clienta elige profesional por servicio o «cualquiera». Los servicios **arrancan juntos** y el turno dura lo que el más largo. Es el PR 3. |

## PR 1 · Desplegable, estado automático y contacto de la sede

- Columnas `Sede.direccion` y `Sede.whatsapp` (migración `202612030001_contacto_sede`). Se editan en Configuración de sede › Resumen › «Contacto para clientas».
- El WhatsApp se guarda en dígitos, como lo pide wa.me (`normalizarWhatsapp`). Acepta `+54 9 11…`, `54911…` o los 10 dígitos locales, que se completan a `549…`. Rechaza el 0 y el 15.
- `ReservaPublicaEstado` suma `direccion` y `whatsapp: { texto, url }`. El formateo lo hace el backend.
- Mientras el turno espera la seña, el estado se consulta cada 10 s si la pestaña está a la vista, y también al volver a ella.

## PR 2 · Email validado, perfil y preferencias

**Validación.** Si el portal ofrece la cuenta (`cuentaClientePorEmail()`: siempre en desarrollo y con `CUENTA_CLIENTE_POR_EMAIL=true` en producción), «Tus datos» pide primero el código y después muestra el formulario. El backend lo exige igual:

- `POST /reservas` sin una sesión con el mismo email responde **422 `EMAIL_NO_VERIFICADO`** y no toma el turno.
- Esa respuesta sale antes de la idempotencia, así que no consume la clave: después de validar, el mismo intento sigue sirviendo.
- Si la cuenta no está disponible (no hay envío de emails), se reserva como invitada, igual que antes.

La sesión queda guardada (60 días, doc 33). La ficha se crea con el primer turno, y con la sesión el email ya es suyo: el «perfil» del pedido de la reunión sale de ahí.

**Preferencias.**

- `Cliente.alergias` (claves de `ALERGIAS` en `@nailnet/contracts/publico`) y `Cliente.alergiasDetalle`, migración `202612030010_preferencias_turno`.
- Al reservar, las alergias van a la ficha si el email está verificado o si la ficha es nueva. Una ficha existente sin verificar no se pisa (D13).
- También se editan desde «Mis datos» en el portal y desde la ficha en el backoffice (`actualizarAlergias`, permiso `cliente:editar`, auditado como `cliente.alergias`).
- `Reserva.conversacion` (`CONVERSAR` / `TRANQUILA` / null) se pregunta en cada turno y se conserva al reprogramar.

**Quién las ve.** `avisosTurno()` arma «Alergias: …» y la preferencia de conversación. Se muestran resaltadas en:

- la agenda;
- la grilla de Tratamientos;
- el salón de Manos y pies (turnos por llegar y clientas que ya llegaron);
- la ficha de la clienta.

La ficha decía «No registrar datos de salud» para las observaciones por sede. Las alergias son otra cosa: las pidió Sicurella explícitamente, las declara la propia clienta y van en un campo propio, no en las observaciones.

## Verificación

- `npm run test:domain` (123) y `npm run test:database` (298). `cuenta-cliente.test.ts` suma estos casos:
  - reserva rechazada sin email verificado y con el de otra persona;
  - la misma clave sirve después de validar;
  - la ficha nueva nace con sus alergias y el turno guarda la conversación;
  - una ficha existente no se pisa sin sesión;
  - la agenda muestra los avisos;
  - edición y permisos de las alergias;
  - las alergias en «Mis datos».
- Recorrido en el navegador con base local: validación por código antes del formulario, reserva con preferencias, avisos en la agenda y edición en la ficha.

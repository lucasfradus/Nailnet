# Bandeja de Reservas web, segunda vuelta · 2026-12-18

Implementa D30. Sale de una charla con el usuario del 2026-12-18 para mejorar `/reservas-web` (doc 41, agrupada en el doc 45). El usuario pidió hacer todas las mejoras propuestas. No hay migración: todo sale de datos que ya existían.

## Qué cambió

| Mejora | Cómo funciona |
|---|---|
| **Lo urgente arriba** | Los grupos cuyo turno es hoy o mañana (en la hora de la sede) van primero, bajo «Para hoy y mañana» y ordenados por horario. Llevan una etiqueta **Hoy** (roja) o **Mañana** (ámbar). El resto va debajo, en «Más adelante», en el orden de siempre (lo más nuevo primero). |
| **WhatsApp con el mensaje armado** | Un botón en cada grupo abre `wa.me` con un saludo y el turno: día, hora y servicios. Si todas las reservas del grupo se cancelaron, el mensaje ofrece buscarle otro horario. El teléfono se interpreta con `whatsappDeTelefono` (ver abajo); si no se entiende, no hay botón. |
| **Ver en agenda, al turno** | Cada fila lleva a `/agenda?fecha=…#t-<itemId>`, que ya resaltaba la fila con `:target`. Las canceladas suman `cerrados=1`, porque la agenda las oculta por defecto. |
| **Ficha de la clienta** | El nombre es un enlace a `/clientes/<id>` si la reserva tiene ficha y quien mira tiene `cliente:leer`. |
| **Primera vez** | Etiqueta en el grupo si la ficha no tiene **ningún turno atendido** en la organización, en cualquier sede. Una reserva sin ficha no la lleva, porque no se puede saber. |
| **Alergias, preferencias y nota** | Se reusa `avisosTurno`, el mismo texto que la agenda: alergias de la ficha, conversación y respuestas a las preguntas del servicio. Se suma la nota del turno. Las canceladas no lo muestran. |
| **Montos** | «Total $X», que es el precio pactado al reservar (el medio de pago puede ajustarlo en caja, doc 32). Con seña pagada suma «seña $Y pagada · resta $Z». Una seña en 0 se toma como «sin seña». |
| **Atender = ver** | Tocar WhatsApp o cambiar la profesional marca como vistos los avisos pendientes de esa fila o de ese grupo, con la acción `marcarVistosAlAtender`, ligada a sede e ids. |
| **Filtros** | Botones bajo las pestañas: **Para hoy y mañana** (grupos enteros), **Entraron hoy** (ver abajo), **Canceladas** y **Asignar profesional** (reservas con «cualquiera» que siguen vigentes). Se combinan con «Sin ver» y «Todas». |
| **Horario liberado** | Si la clienta canceló un turno que todavía no pasó, la fila muestra «Se liberó 15:00–16:00 con Ana» y un enlace a **Nuevo turno**, con los mismos servicios, profesionales, día y horario ya elegidos. Solo falta poner la clienta. |
| **Señas sin pagar** | Pestaña nueva con los turnos ONLINE en `PENDIENTE_PAGO` (sin vencer) o `PAGO_EN_REVISION`. Muestra cuándo vence, el monto y la seña, y un WhatsApp que ofrece ayuda con el pago. No suena, no cuenta en el lateral y no tiene «visto»: sigue valiendo el doc 41, donde lo que no se paga vence solo. |
| **Ayuda plegada** | El párrafo de introducción pasó a «¿Cómo funciona esta pantalla?». |
| **El refresco no molesta** | `Refresco` no refresca mientras haya abierto un desplegable con `data-pausa-refresco`. «Cambiar profesional» lo tiene. Probado: 34 s con el desplegable abierto sin refrescos, y al cerrarlo vuelve. |
| **Otras sedes** | Si quien mira gestiona turnos en otras sedes con reservas sin ver, un cartel las lista con su número. Tocar una cambia la sede elegida con `elegirContexto`, como el selector de arriba. |

## Entraron hoy · 2026-12-18

Pedido del usuario el mismo día: ver lo que entró hoy por la web, además de lo que ya mostraba la bandeja. La bandeja ordena por el día del **turno**; el filtro **Entraron hoy**, en cambio, mira cuándo llegó la **última novedad** de la reserva (`ReservaWeb.ultimo`), en la hora de la sede. Entra:

- la reserva que se sacó hoy (o cuya seña se acreditó hoy), sea para cuando sea el turno;
- la reserva de otro día que la clienta **canceló hoy**. El usuario pidió incluirlas: para recepción también son novedad del día.

No entra la reserva de ayer con turno para hoy: eso es «Para hoy y mañana». El chip muestra cuántas reservas cumplen en la pestaña actual, por ejemplo «Entraron hoy (7)». En «Sin ver» cuenta las de los grupos con algo pendiente; en «Todas», todas. `filtrarReservasWeb` recibe ahora el `timezone` de la sede.

La clienta **no** puede reprogramar desde el portal: `reprogramarReserva` exige un actor con `reserva:gestionar`. Por eso no hace falta un aviso nuevo para eso.

## WhatsApp de la clienta

`whatsappDeTelefono` (en `@nailnet/domain/sedes`) es más tolerante que `normalizarWhatsapp`, que usa la sede. El teléfono de la clienta es texto libre y no se le puede pedir que lo corrija, así que entiende estos casos:

- `+54 9 11 …`, `54 11 …` (le agrega el 9) y `0054 …`;
- el 0 de larga distancia;
- el 15 del celular después de la característica: `11` (2 dígitos), o 3 o 4 dígitos (`0351 15 …`, `02966 15 …`);
- 10 dígitos sueltos (característica + número).

Ante la duda devuelve `null`, por ejemplo con 8 dígitos sin característica: es mejor no mostrar el botón que abrir el chat de otra persona.

## Código

- `packages/database/src/avisos-web.ts`:
  - `listarAvisosWeb` y los grupos suman, por servicio, el servicio y la profesional, y por reserva el total, la seña, los avisos y la nota;
  - `listarReservasWeb` calcula `primeraVez`;
  - funciones nuevas: `filtrarReservasWeb`, `separarProximas` (las dos puras), `listarSenasPendientesWeb` y `pendientesOtrasSedes`.
- `apps/backoffice/src/app/(panel)/reservas-web/`:
  - `page.tsx`, la bandeja;
  - `whatsapp.tsx`, el botón;
  - `acciones.ts`, con `marcarVistosAlAtender`.
- `apps/backoffice/src/components/cambiar-profesional.tsx`: prop `alCambiar` y `data-pausa-refresco`.
- `apps/backoffice/src/components/refresco.tsx`: la pausa.

## Pruebas

- `packages/domain/tests/sedes.test.ts`: `whatsappDeTelefono` con los formatos de arriba, y `enlaceWhatsapp` con texto.
- `packages/database/tests/reservas-web-agrupadas.test.ts`:
  - filtros, lo urgente primero y que el filtro no acepte claves heredadas;
  - «Entraron hoy»: lo de hoy aunque el turno sea otro día, la cancelación de hoy de una reserva vieja y el corte de medianoche en la hora de la sede;
  - montos, alergias, nota e ids de cada ítem;
  - «primera vez» antes y después de un turno atendido;
  - pendientes de otras sedes, con permiso y sin él;
  - señas sin pagar: la que vence deja de listarse, no es aviso, y otra sede se rechaza.

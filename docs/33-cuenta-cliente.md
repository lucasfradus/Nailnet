# Cuenta de cliente en el portal · 2026-12-01

Completa D2 («invitado con enlace seguro por email; cuenta posterior opcional»). La clienta puede entrar con su email para tener los datos cargados, ver sus turnos de todas las sedes, repetir un turno, editar sus datos y cancelar dentro de un plazo. Reservar como invitada sigue igual. Migración `202612010010_cuenta_cliente`. Lógica en `packages/database/src/cuenta-cliente.ts`, contrato en `packages/contracts/src/publico.ts` y pantallas en `apps/booking/src/cuenta.tsx`.

Decidido con el usuario el 2026-12-01: acceso con código por email, historial de todas las sedes, y cancelación hasta 24 h antes, configurable por organización y sin devolución automática de la seña.

## Acceso con código

- La clienta escribe su email y recibe un **código de 6 dígitos** (Resend, por la misma cola de emails del doc 24). No hay contraseñas. Se eligió código y no enlace porque en el celular el enlace suele abrirse en otro navegador y la sesión queda en el lugar equivocado.
- El código vence a los **10 minutos** y admite **5 intentos**; al agotarlos queda anulado. Solo vale el último pedido: pedir uno nuevo anula los anteriores. Es de un solo uso, con consumo condicional (dos canjes simultáneos no obtienen dos sesiones).
- Límites durables (`EventoPublico`): **3 códigos por email** y **10 por IP** por hora. Pasado el límite responde 429.
- Pedir un código responde 202 exista o no una ficha con ese email, así no revela quién es clienta. Si el email no tiene ficha, la sesión se crea igual y la ficha nace con el primer turno o al guardar «Mis datos».
- En la base, código y sesión solo existen como hash (SHA-256). El código viaja **cifrado** con el llavero del servidor hasta el worker, igual que el enlace de recuperación. El worker omite el email si el código ya se usó, venció o fue reemplazado.
- **Sesión:** dura **60 días** y queda atada al **email verificado**, no a la ficha: la ficha se busca por (organización, email) en cada operación. Va en `Authorization: Bearer`, igual que el token de invitado. Es revocable («Salir de la cuenta») y deja de servir si la organización se desactiva. En el portal se guarda en `localStorage`, a diferencia del token de invitado (`sessionStorage`): la idea es no tener que entrar en cada visita.

## Qué cambia al reservar

- Con sesión, el paso «Tus datos» viene precargado y el email queda fijo.
- Hoy el portal usa la ficha existente **sin modificarla** (doc 18, D13). Con sesión y el mismo email, la reserva actualiza nombre, apellido y teléfono: el email está verificado y la ficha es suya. Sin sesión, nada cambia.
- Una sesión vencida no impide reservar: el backend la ignora y la reserva sale como invitada.
- Sin sesión, el paso de datos ofrece «Entrá con tu email»; al entrar se vuelve al mismo paso con lo elegido.

## Mis turnos

- Muestra los **próximos** (en orden cronológico) y hasta 50 **anteriores** (del más reciente al más viejo), de **todas las sedes** de la organización. Son turnos propios: D13 limita lo que ve el personal, no lo que ve la clienta.
- Se omiten las retenciones vencidas sin pagar, que nunca llegaron a ser un turno (salvo con el pago `A_DEVOLVER`), y los originales reprogramados, porque el turno vigente es la reserva nueva.
- Cada turno muestra estado, servicio, fecha y hora en la zona de su sede, profesional, sede y seña.
- **Reservar de nuevo** (en los anteriores) arma el recorrido con la misma sede, servicio y profesional y salta a elegir horario. Si el servicio ya no se ofrece online, avisa; si la profesional ya no lo hace, va al paso de profesional.
- **Mis datos:** nombre, apellido y teléfono. El email no se cambia porque es la identidad de la cuenta. Nunca se exponen documento ni las observaciones que cada sede guarda.

## Cancelar desde el portal

- Plazo: un turno **confirmado** se cancela hasta **24 h antes** de su primer servicio. Lo configura el master por organización en Sedes → Configuración → «Cancelación desde el portal» (`ConfiguracionOrganizacion.cancelacionOnlineHoras`, de 0 a 168; vacío = 24). Pasado el plazo, el portal pide comunicarse con la sede.
- Una retención sin pagar se puede soltar hasta que vence.
- Si el turno ya empezó o la clienta ya figura como llegada, no se cancela.
- Usa la misma transición que la cancelación de recepción (R03): libera el horario en el acto, registra el evento `CANCELADA` sin actor, con `canal: "PORTAL"`, y encola el email de cancelación que ya existía.
- **Sin devolución automática (D5 sigue abierta):** si había seña, el pago queda como está y la devolución es manual (M01), igual que cuando cancela recepción. El portal lo advierte antes de confirmar.

## API (`/api/public/v1`)

| Ruta | Uso | Respuestas |
|---|---|---|
| `GET /organizaciones/{slug}/acceso` | Si el portal ofrece «Entrar» | 200 `{ disponible }`, 404 |
| `POST /organizaciones/{slug}/acceso/codigo` | `{ email }` → envía el código | 202, 422, 429 |
| `POST /organizaciones/{slug}/acceso/sesion` | `{ email, codigo }` → sesión | 201 `{ token, expiraEn }`, 422 |
| `GET /cuenta` · `POST /cuenta` | Ver o guardar los datos | 200, 404 sin sesión, 422 |
| `GET /cuenta/turnos` | Próximos, anteriores y plazo vigente | 200, 404 |
| `POST /cuenta/turnos/{id}/cancelar` | Cancela un turno propio | 200, 404 si no es suyo, 422 fuera de plazo |
| `POST /cuenta/salir` | Revoca la sesión | 200 |
| `POST /reservas` | Igual que antes; acepta la sesión opcional | Igual que antes |

## Configuración

| Variable | Dónde | Uso |
|---|---|---|
| `CUENTA_CLIENTE_POR_EMAIL` | backoffice | En producción y staging el portal ofrece «Entrar» solo con `true`. Activarla cuando el worker ya manda emails (Resend con dominio verificado, doc 24); si no, nadie recibe el código. En desarrollo siempre está activa. |

Sin `NAILNET_CLAVES_CIFRADO`, en desarrollo fuera de Docker, el código se muestra en la consola del backoffice; en producción falla cerrado.

La limpieza del worker (`mantenimiento.limpieza`) borra los códigos vencidos hace más de un día y las sesiones vencidas o cerradas hace más de 30 días.

## Pendiente

- **Pagar una seña pendiente desde Mis turnos:** no se pidió en esta etapa; hoy se paga desde la pantalla de la reserva recién hecha.
- **Reprogramar desde el portal:** depende de D5 (P04).
- **Enlace a la cuenta en los emails** de confirmación y cancelación: hoy solo dicen «comunicate con la sede».
- **Captcha** en el pedido de código, si aparece abuso (doc 18).

## Verificación

- `npm run test:database`: 282 tests. `tests/cuenta-cliente.test.ts` suma estos escenarios:
  - código cifrado en la cola y enviado;
  - mismo trato con o sin ficha;
  - intentos y anulación;
  - canje concurrente;
  - límites por email y por IP;
  - sesión vencida, cerrada y en una organización inactiva;
  - perfil sin documento;
  - reserva con y sin sesión;
  - Mis turnos con dos sedes, sin turnos ajenos, sin reprogramados y sin retenciones vencidas;
  - cancelación ajena, fuera de plazo, con plazo configurado y con email encolado;
  - permisos del plazo.
- `npm run test:domain`: plantilla del código.
- `npm run lint` y `npm run typecheck`.

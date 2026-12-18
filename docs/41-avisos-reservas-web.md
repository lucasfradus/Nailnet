# Avisos de reservas web · 2026-12-15

Implementa D26. Sale de un pedido del usuario del 2026-12-15: que los operadores vean rápido cuando entra una reserva nueva por la web. Migración `202612190010_avisos_reservas_web`.

## Qué es un aviso

No hay una tabla de avisos que sincronizar. El aviso es el propio `ReservaEvento` que hizo la clienta en el portal: el evento no tiene operador (`actorId` null) y la reserva tiene canal `ONLINE`. Cuentan tres casos:

| Evento | Cuándo | Se muestra como |
|---|---|---|
| `CREADA` con estado nuevo `CONFIRMADA` | Turno sin seña, confirmado al reservar | Nueva reserva · Sin seña |
| `CONFIRMADA` | Mercado Pago acreditó la seña | Nueva reserva · Seña pagada |
| `CANCELADA` desde `CONFIRMADA` | La clienta canceló desde su cuenta | Turno cancelado por la clienta |

- **No avisan:** una reserva con seña mientras está pendiente de pago (si nunca se paga, vence sola), los vencimientos y todo lo que hace el equipo (turnos de recepción, reprogramaciones, MCP), porque tiene actor.
- **Ventana de 7 días** (`VENTANA_AVISOS_DIAS`). Lo más viejo ya no es "nuevo" para recepción, y así el contador no arranca con todo el historial.
- Un índice parcial sobre `ReservaEvento` (solo los eventos sin actor de esos tres tipos) mantiene la consulta barata aunque la tabla crezca.

## "Visto" compartido por sede

Lo eligió el usuario el 2026-12-15 en lugar de un visto por usuario (como Incidencias). Lo marca una persona de la sede y deja de estar pendiente para todo el equipo. `AvisoReservaVisto` guarda una fila por evento con quién lo vio y cuándo. Sin fila, el aviso está pendiente. Nada se borra, y marcarlo de nuevo no cambia quién lo vio primero.

Ve y marca quien gestiona turnos en la sede (`reserva:gestionar`): master, franquiciado, administración de sede y recepción. La profesional no.

## En el panel

- **Ítem "Reservas web" en el lateral**, con el contador de pendientes de la sede elegida. Solo aparece si el usuario gestiona turnos ahí.
- **Aviso en vivo.** El panel consulta `GET /api/avisos-web` cada 20 s, también con la pestaña en segundo plano. Cuando aparece un aviso que no conocía:
  - Muestra un cartel abajo a la derecha, con clienta, servicios y horario.
  - Suena con dos tonos cortos, si está activado en esa computadora.
  - Actualiza el contador del lateral y el título de la pestaña: "(3) …".
  - Si la pestaña no está al frente y el navegador lo permite, manda una notificación del sistema.

  Lo que ya estaba pendiente al abrir el panel no vuelve a sonar.
- **Bandeja `/reservas-web`**, con filtros "Sin ver" y "Todas". Cada fila muestra la clienta, el teléfono, los servicios, la profesional, el horario, cuándo entró y quién la vio, más dos acciones: "Ver en agenda" (el día del turno) y "Marcar visto". También hay un "Marcar todas como vistas".
- **Preferencias por navegador, no por usuario.** Cada computadora de recepción decide si suena (`localStorage`) y si da permiso a las notificaciones del sistema.

Sin websockets: con dos o tres recepcionistas por sede, una consulta liviana cada 20 s alcanza y no suma infraestructura en Railway.

## Código

- `packages/database/src/avisos-web.ts`: `listarAvisosWeb`, `resumenAvisosWeb` y `marcarAvisosWebVistos`. Tests en `tests/avisos-web.test.ts`.
- `apps/backoffice/src/app/api/avisos-web/route.ts`: el resumen para el aviso en vivo.
- `apps/backoffice/src/components/avisos-web.tsx`: consulta periódica, cartel, sonido, notificación y contador en vivo del lateral.
- `apps/backoffice/src/app/(panel)/reservas-web/`: la bandeja.

## Cualquier profesional (doc 43)

Desde el 2026-12-17 cada aviso muestra si la clienta eligió «cualquier profesional» y permite pasar cada servicio a otra profesional en el mismo horario. Ver `docs/43-cambiar-profesional.md`.

## Segunda vuelta (doc 48)

Desde el 2026-12-18 la bandeja tiene más cosas:

- lo de hoy y mañana arriba;
- WhatsApp con el mensaje armado, y la ficha de la clienta;
- «Primera vez», alergias y montos en cada fila;
- filtros, el horario liberado de una cancelación y la pestaña «Señas sin pagar»;
- un cartel con las otras sedes que tienen reservas sin ver.

Ver `docs/48-bandeja-reservas-web.md`.

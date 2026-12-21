# Quitar un servicio de un turno y cancelar desde Reservas web · 2026-12-21

Pedido de Lucas del 2026-12-21: desde la gestión de turnos del backoffice, poder sacar servicios de un turno o cancelarlo completo. Cancelar ya existía en la Agenda (⋯ → **Cancelar turno**) y en Recepción → Tratamientos; faltaba en **Reservas web**. Quitar un solo servicio no existía: había que cancelar todo y volver a reservar. Migración `202612310010_servicio_quitado`, que agrega el evento `SERVICIO_QUITADO`.

## Decisiones

- **Mismas reglas que sumar y cambiar (doc 49).** Solo turnos confirmados y sin empezar. Una atención empezada se corrige en la comanda al cobrar.
- **Lo demás no se mueve.** Si se quita el primero, el turno empieza más tarde. Adelantarlo es reprogramar.
- **La seña pagada no cambia.** La del servicio quitado pasa al primero de los que quedan. Así «seña pagada» y «resta» siguen bien en Reservas web y en el portal. Al cobrar se aplica el pago de Mercado Pago (doc 27), que tampoco cambia.
- **No se avisa a la clienta.** Igual que sumar y cambiar: el evento no encola email.
- **Motivo obligatorio**, como al cancelar. Queda en el historial.
- **El único servicio no se quita.** Se cancela el turno, que libera el horario, le avisa a la clienta y, si pagó seña, abre la incidencia «Seña sin turno».

## `quitarServicio`

`quitarServicio({ itemId, motivo })` en `packages/database/src/reservas.ts`:

- **Locks y estado:** usa `reservaParaOperar`, como cancelar: verifica `reserva:gestionar` en la sede, bloquea las profesionales del turno y relee estado e `iniciadaEn` bajo lock.
- **Borra el ítem** con sus `ReservaItemRecurso`, así el horario queda libre en el acto. No borra si el ítem ya está en una venta.
- **Sin huecos en `posicion`.** Los que siguen corren un lugar hacia arriba (+1000 y −1001, por la clave única, como `sumarAReserva`). `reprogramarReserva` congela precio y seña por posición y reescribe desde 0; con un hueco, el turno reprogramado perdería la seña y volvería al precio de lista. Hay una prueba que lo cubre.
- **Historial:** `SERVICIO_QUITADO` guarda el ítem, servicio, profesional, inicio y fin, precio y motivo. Si tenía seña, también la seña y a qué ítem pasó (`senaPasaA`). El evento conserva lo que se borró.
- **Dos pantallas a la vez:** si otra recepcionista ya lo quitó, responde «Ese servicio ya se quitó del turno», no un error de permisos (lo busca en el historial).

## Pantallas

- **Agenda:** ⋯ → **Quitar servicio…** en reservas con más de un servicio. El panel lista uno por servicio, como «Cambiar servicio», y se cierra solo cuando queda uno.
- **Reservas web:** **Quitar …** debajo de cada servicio (si hay más de uno) y **Cancelar turno** debajo de la reserva. Las dos llaman a acciones de `agenda/acciones-sumar.ts` que revalidan Agenda, Reservas web y Recepción. Componente: `components/quitar-servicio.tsx`.
- **Reservas web, filas canceladas:** la bandeja solo mostraba la cancelación de la clienta. Ahora una reserva cancelada por recepción dice **Cancelado por recepción**, sin montos ni acciones. Una reprogramada (que también queda `CANCELADA`) dice **Reprogramado**. Para eso `ReservaWeb` trae `reprogramada` (la reserva tiene `reemplazadaPor`).

## Pendiente

- Confirmar con Sicurella que la seña del servicio quitado se queda en el turno y no se devuelve en parte.
- Captura del manual para ⋯ → Quitar servicio.

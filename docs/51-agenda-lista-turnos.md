# Agenda: lista de turnos más simple · 2026-12-21

La lista que está debajo de la línea de tiempo se hacía difícil de leer. Lucas eligió la propuesta A del canvas «Agenda: lista de turnos», que comparaba tres opciones: como estaba, A y B (tabla que se despliega).

## Qué tenía de malo

- **Una tarjeta por servicio.** Una reserva con tres servicios ocupaba tres tarjetas, y las acciones de la reserva aparecían solo en la primera.
- **Tres tipos de control mezclados:** botones con borde, links con ▸ y desplegables.
- **Controles en dos alturas.** «Cambiar profesional» y «Cambiar servicio» iban arriba; Atendido, Ausente, Reprogramar, Sumar servicio y Cancelar, abajo.

## Cómo quedó

- **Una fila por reserva**, ordenadas por su primer servicio. Columnas: hora (inicio y fin de toda la reserva), contenido, estado y acciones.
- **Si la reserva tiene varios servicios**, el título es «N servicios» y adentro hay una lista con horario, servicio y profesional de cada uno. Los que van a la vez llevan la etiqueta «a la vez».
- **Etiquetas chicas:** cabina, Online, Sin turno previo, Eligió cualquiera, «Vence HH:MM» (pendiente de seña) y los avisos (alergias, conversación, respuestas). Los avisos van en ámbar. El teléfono no se muestra en la fila: está en la ficha.
- **Estado con un punto de color:**
  - neutro: Confirmado;
  - ámbar: lo pendiente (Atendido sin cobrar, Venta pendiente de cobro, Pendiente de seña, Pago en revisión, En atención);
  - verde: Cobrado;
  - gris: Ausente, Cancelado y Vencido.

  Cobrados y ausentes se atenúan.
- **Un solo botón visible, el que toca en ese momento:**
  - Confirmado: «Atendido»;
  - atendido sin venta: «Cobrar», el único botón relleno de la lista;
  - con venta: «Ver venta».
- **Todo lo demás va en «⋯» (Más acciones), siempre en el mismo orden:** Reprogramar, Sumar servicio, Cambiar servicio, Cambiar profesional | Marcar ausente, Cancelar turno (en rojo).
  - Lo que necesita un formulario se abre en un panel debajo de la fila, con «Cerrar».
  - Si la reserva tiene varios servicios, los paneles de cambio muestran uno desplegable por servicio.
- **Responsive:** la fila se acomoda a su propio ancho con una container query, no al de la pantalla.
  - Con menos de 780 px, el estado pasa debajo del contenido.
  - Con menos de 520 px, también las acciones.
- **Anclas:** las anclas `#t-<itemId>` siguen funcionando, una por servicio. La línea de tiempo y Reservas web las usan.

- **Agregado al cobrar y «Viene con otra persona»** (doc 64): los servicios sumados en la comanda van debajo de los del turno, sin hora; la marca es una etiqueta y se cambia desde «⋯».

## Código

- **`components/acciones-turno.tsx`** (cliente): el botón principal llega por prop, ya armado en el servidor. Incluye el menú (se cierra al hacer clic afuera o con Escape) y el panel.
  - «Marcar ausente» y el formulario de cancelación también llegan armados desde la página, con sus server actions.
  - El menú y el panel llevan `data-pausa-refresco`. `Refresco` ahora también pausa por un `div` con ese atributo, no solo por un `details` abierto.
- **`SumarServicio`, `CambiarServicio` y `CambiarProfesional`** tienen la prop `abierto`: se muestran sin el título desplegable y cargan sus opciones al montarse. En Reservas web siguen como desplegables.
- **`agenda/page.tsx`:**
  - `porReserva` agrupa los ítems visibles. Con el filtro de staff puede faltar el de la posición 0, por eso las ventas se buscan por reserva y no por ese ítem.
  - `estadoDe` decide el texto y el tono.
- **Estilos:** al final de `globals.css`, bajo «Agenda · lista de turnos (doc 51)».

## Pendiente

- La captura del manual `img/50-agenda-acciones-turno.png` muestra los botones viejos. En el manual quedó marcada como pendiente.

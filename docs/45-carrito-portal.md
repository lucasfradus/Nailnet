# Carrito en el portal y Reservas web agrupada · 2026-12-17

Pedido de Lucas del 2026-12-17. Es el **PR 4** de la batería de ese día: la interfaz del carrito. El motor y la API son del PR 3 (doc 44). Sin migraciones y sin rutas nuevas.

## Decisiones (Lucas, 2026-12-17)

1. **Portal:**
   - una sola reserva con hasta 5 servicios;
   - buscador de servicios;
   - la clienta ve la secuencia (hora de cada servicio y con quién) y paga una sola seña por el total;
   - cancela la reserva entera desde su cuenta, con el mismo plazo de siempre;
   - con un solo servicio, el recorrido queda igual de simple;
   - el 422 de superposición se muestra claro, con el mensaje del servidor.
2. **Reservas web:**
   - una fila por reserva, no por evento, agrupadas por clienta y día;
   - cada servicio muestra su profesional, «Eligió cualquiera» y «Cambiar profesional» (doc 43);
   - el «visto» compartido por sede y el contador del menú siguen funcionando.
3. **Recepción:** «Nuevo turno» no cambia: sigue con hasta 3 servicios (12 desde el doc 64).

## Lo que ve la clienta

El recorrido sigue siendo sede → servicio → profesional → horario → datos. La selección (`Seleccion` en `apps/booking/src/navegacion.ts`) pasó de «un servicio, su profesional y quizás uno a la vez» a un carrito: `items: { servicio, profesional? }[]`.

- **Servicio:**
  - Arriba hay un buscador. Filtra por nombre, categoría y descripción, sin tildes ni mayúsculas, y exige todas las palabras (`buscarServicios`).
  - Tocar un servicio **lo suma y sigue** a elegir profesional. Con un solo servicio es igual que antes: un toque.
  - Si se vuelve a este paso con servicios elegidos, arriba aparece **Tu reserva**, con cada servicio, su duración, «Quitar», el precio total y «Continuar». Los servicios ya elegidos dicen «✓ En tu reserva».
  - Con 5 servicios, el resto queda deshabilitado.
- **Profesional:**
  - Con un servicio, lo de siempre: tocar una profesional o «Cualquier profesional» avanza.
  - Con varios, cada servicio tiene su grupo de opciones, con «cualquiera» de entrada y «Quitar», y se sigue con «Continuar». Cada elección se guarda en la selección al momento, así que ir a sumar otro servicio no la pierde.
  - Al final (desde el 2026-12-18, doc 19 «Vista compacta»; antes iba arriba), **¿Sumás algo más?** ofrece los pares del catálogo de lo ya elegido como «+ Pies · a la vez» (se suman sin salir del paso) y «+ Otro servicio» (vuelve al paso de servicios).
  - Reemplaza al viejo «¿Sumás algo a la vez?». El portal ya no manda `conAnterior`: decide el servidor (doc 44).
- **Horario:**
  - Pide la disponibilidad con todos los ítems en orden, sin `aLaVez`.
  - Con varios servicios, cada botón muestra también la hora de fin («a 13:00»). Una ayuda aclara que es la hora de llegada y que los servicios van uno detrás del otro.
- **Datos:**
  - El resumen de arriba muestra la secuencia: fecha, de qué hora a qué hora, y cada servicio con su hora y su profesional, ordenados por inicio («(a la vez)» si dos empiezan juntos, `ordenSecuencia`).
  - Con «cualquiera», el nombre es el que propone la disponibilidad. El servidor lo revalida al reservar, y el estado de la reserva muestra el definitivo.
  - El botón dice «Reservar · seña $X», con la suma de las señas (`senaTotal`). Si la suma es cero, «Confirmar turno».
  - Las preguntas (doc 40) y la foto de referencia van por posición, como antes.
- **422 de superposición:** se muestra el mensaje del servidor tal cual. Si termina en «elegí otro horario», abajo aparece el botón **Elegir otro horario**, que vuelve al paso de horarios con la misma reserva armada.
- **Mi cuenta:**
  - Una reserva con varios servicios muestra la secuencia (hora, servicio y profesional).
  - El botón dice **Cancelar reserva** y la confirmación aclara que se cancelan todos los servicios. Usa la misma ruta y el mismo plazo de siempre: ya cancelaba la reserva entera.
  - **Reservar de nuevo** arma el carrito con todos los servicios de esa reserva.
- **Historial del navegador:** las entradas guardadas con la forma vieja se convierten al leerlas (`leerEntrada`), así una pestaña abierta durante el despliegue no pierde lo elegido.

## Lo que ve recepción (Reservas web)

`listarReservasWeb` y `agruparReservasWeb` en `packages/database/src/avisos-web.ts`.

- **Los avisos siguen siendo eventos** (`ReservaEvento`, doc 41): nueva confirmada, seña acreditada, cancelación desde el portal. Lo que cambia es cómo se muestran.
- **Una fila por reserva:**
  - Junta todos los avisos de la reserva.
  - Manda el último: si es la cancelación, la fila dice «Cancelada por la clienta» y no ofrece «Cambiar profesional».
  - `pendientes` son los ids de sus avisos sin ver. «Marcar visto» los marca todos, con la acción de siempre (`marcarAvisosWebVistos` con varios `id`).
- **Grupos por clienta y día:**
  - La clave es la ficha de la clienta (en el portal sale del email) y el día del turno en la zona de la sede.
  - Una reserva sin ficha va sola.
  - Los grupos se ordenan del aviso más nuevo al más viejo, y las reservas de cada grupo por horario.
  - Con varias reservas el mismo día, la cabecera dice «N reservas ese día» y ofrece **Marcar todo visto**.
- **«Sin ver»** muestra los grupos que tienen algo pendiente, enteros: las reservas ya vistas de esa clienta ese día quedan como contexto, en gris.
- **Cada servicio** tiene su hora, su profesional, «Eligió cualquiera» y «Cambiar profesional» (doc 43), como antes.
- **Contador del menú:** `resumenAvisosWeb.pendientes` cuenta **reservas** con algo sin ver (`groupBy reservaId`), no avisos sueltos, para que coincida con las filas. Los carteles en vivo siguen siendo por aviso.

## Tests

- **Portal** (`apps/booking/tests/navegacion.test.ts`, nuevo script `npm run test:booking`, también en CI):
  - el buscador;
  - sumar y quitar servicios;
  - la seña total;
  - los pasos resueltos con el carrito;
  - el pedido sin `conAnterior`;
  - el orden de la secuencia;
  - la conversión del historial viejo.
- **Base** (`packages/database/tests/reservas-web-agrupadas.test.ts`):
  - agrupación pura: varios avisos de una reserva en una fila, clienta y día (23:30 local sigue siendo el mismo día), sin ficha;
  - contra la base: carrito de dos servicios y otra reserva el mismo día, otro día y otra clienta;
  - la cancelación queda en la misma fila;
  - el contador cuenta reservas;
  - marcar visto una fila y un grupo;
  - «Sin ver» con contexto.

## Prueba en el navegador

Probado contra una base local con la demo (`prisma/seed.ts` con `ALLOW_DEMO_SEED`):

1. Desde el portal, con el buscador, se reservaron Esmaltado semipermanente, Belleza de pies y Laminado de cejas (Ana para el primero, «cualquiera» para el resto). La secuencia quedó 10:00, 11:00 y 12:00, con una seña única de $17.000.
2. Otra reserva a las 10:30 del mismo día dio el 422 de superposición, con el botón para volver a los horarios.
3. Con la seña acreditada (simulada en la base local), Reservas web mostró a la clienta con «2 reservas ese día», cada servicio con su profesional y «Eligió cualquiera». «Cambiar profesional» abrió las opciones del servicio.
4. «Marcar visto» bajó el contador de 2 a 1.
5. La clienta canceló la reserva entera desde Mi cuenta. En Reservas web, la misma fila pasó a «Cancelada por la clienta» y volvió a quedar sin ver. «Marcar todo visto» dejó el contador en 0.

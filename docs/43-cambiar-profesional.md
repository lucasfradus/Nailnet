# Cualquier profesional y cambiar profesional · 2026-12-17

Pedido de Lucas del 2026-12-17, después de abrir las reservas al público: ver en Reservas web y en la agenda que la clienta eligió «cualquier profesional», y poder pasar el turno a otra profesional fácil, con un botón y arrastrándolo en la agenda. Migración `202612240020_eligio_cualquiera`.

## Decisiones

- **El criterio no cambia.** Con «cualquiera», el motor sigue eligiendo a la de menor carga del día y, a igualdad, por ID (D16). No es aleatorio, y así queda.
- **Se guarda qué eligió la clienta.** `ReservaItem.eligioCualquiera` es verdadero cuando el servicio se reservó en el portal sin profesional. Los turnos anteriores a esta migración quedan en falso porque ese dato no se guardaba. Un turno de recepción nunca lo tiene.
- **La marca no se borra.** Se conserva al reprogramar, al sentar el turno y al cambiar la profesional: dice qué eligió la clienta, no quién la atiende.
- **Cambiar profesional no mueve el turno.** Mantiene el horario, la cabina, el precio y la seña. Para cambiar el horario está «Reprogramar».
- **No se avisa a la clienta.** Lucas lo decidió así porque, si eligió «cualquiera», le da igual quién la atienda.

## Cambiar profesional

`cambiarProfesional(itemId, profesionalId)` en `packages/database/src/reservas.ts`:

- **Qué turnos:** confirmados o con seña pendiente o en revisión, vigentes y sin empezar. Una atención ya empezada se pasa con «Pasar» en Recepción (`pasarAtencion`, doc 31).
- **Quién la puede tomar:** el mismo criterio que el motor (doc 16): activa, de la sede, habilitada para el servicio y con todas sus habilidades. Además:
  - el tramo que ocupa el servicio, con preparación, tiene que caer dentro de su jornada (`puedeOcupar` en `packages/domain/src/disponibilidad.ts`);
  - no puede tener otro turno ni una ausencia en ese tramo;
  - no puede estar haciendo otro servicio a la vez del mismo turno.

  La apertura de la sede no se vuelve a mirar, porque el horario no cambia.
- **Concurrencia:** toma los locks de las dos profesionales en orden de ID (doc 16), relee el servicio y lo actualiza de forma condicional. Si otra persona lo cambió o lo movió mientras tanto, falla con «El turno cambió mientras tanto».
- **Es la misma reserva.** No se crea una nueva como al reprogramar: el pago, el aviso de Reservas web y el link de la clienta no cambian.
- **Historial:** queda el evento `PROFESIONAL_CAMBIADA` con el servicio, de quién a quién y si la clienta había elegido «cualquiera». No encola emails.
- **Permisos:** quien gestiona turnos en la sede (`reserva:gestionar`): master, franquiciado, administración de sede y recepción.

`opcionesCambioProfesional(itemId)` arma el selector: muestra quién tiene hoy el servicio y las demás profesionales que lo hacen, primero las libres. Es orientativo: el cambio se revalida bajo lock.

## En el panel

- **Reservas web:**
  - etiqueta «Eligió cualquiera»;
  - cada servicio con su profesional, marcada «(asignada)» si la eligió el sistema;
  - «Cambiar profesional» por servicio, solo en reservas nuevas y vigentes.
- **Agenda, lista del día o de la semana:**
  - etiqueta «Eligió cualquiera»;
  - «Cambiar profesional» en cada servicio reservado sin empezar.

  Es un desplegable con las libres primero; las demás se ven pero no se pueden elegir.
- **Agenda, línea de tiempo (vista día):**
  - los turnos de «cualquiera» tienen un borde a la izquierda, y figuran en la leyenda;
  - un turno reservado y sin empezar se **arrastra a la fila de otra profesional** para pasárselo en el mismo horario. Mientras se arrastra, se apagan las filas de quien no hace ese servicio. El servidor revalida y muestra el resultado arriba de la línea.
  - En pantallas táctiles el arrastre no está: queda el botón de la lista.

## Pruebas

`packages/database/tests/cambiar-profesional.test.ts` cubre:

- la marca en el portal, con y sin profesional, y en recepción, y que se vea en la agenda, la línea de tiempo y Reservas web;
- las opciones: no ofrece a la actual ni a quien no hace el servicio, y marca como no libres a quien está fuera de horario o con otro turno;
- el cambio: mismo horario, misma reserva, evento sin email y permisos de otra organización y de una profesional;
- los servicios a la vez del mismo turno;
- que reprogramar conserva la marca;
- que no se cambia un turno cancelado.

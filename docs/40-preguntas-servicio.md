# 40 · Preguntas del servicio al reservar

Pedido de Sicurella (2026-12-15): que la clienta pueda indicar, al reservar online, detalles propios de cada
servicio.

- **Masajes:** presión (suave, media o fuerte).
- **Peinados y maquillaje:** ocasión (casamiento, evento u otro, con un texto corto) y una foto de referencia.

En el mismo cambio se reescribieron las opciones de conversación del portal: "Prefiero disfrutarlo en
silencio", "Me gusta conversar" y "No tengo preferencia".

## Modelo

- `Servicio.preguntas` (`PreguntaServicio[]`): una lista cerrada (`PRESION`, `OCASION`, `FOTO_REFERENCIA`)
  que se marca con casillas en la ficha del servicio, en la sección "Al reservar online". No es un armador de
  formularios: una pregunta nueva se suma a la lista y al contrato.
- Las respuestas van en **cada ítem** del turno (`ReservaItem.presion`, `ocasion`, `ocasionDetalle`,
  `fotoReferenciaId`) y no en la reserva, porque un mismo turno puede tener un masaje y un peinado a la vez.
- El backend guarda solo lo que el servicio pregunta: un pedido con presión para un peinado no la carga.
  `ocasionDetalle` solo acompaña a `OTRO` (CHECK en la base, hasta 120 caracteres).
- Todo es opcional para la clienta.
- Una reprogramación (y "sentar") conserva las respuestas y la foto, igual que conserva precio y seña.

## Foto de referencia

- La clienta la sube **después de reservar**, con el token que devuelve la reserva:
  `POST /api/public/v1/reservas/actual/items/{posicion}/foto`, con la imagen tal cual en el cuerpo
  (`Content-Type: image/*`). Así no hay subida anónima, el cuerpo de la reserva sigue siendo chico y entra en
  la idempotencia, y un error con la foto no hace perder el turno: el portal avisa y sigue.
- El portal la achica antes de mandarla (lado mayor de 1600 px, JPEG). El servidor la procesa igual que las
  demás imágenes (`procesarImagen`, uso `REFERENCIA`): verifica que sea una imagen, la endereza, le quita los
  metadatos (EXIF, GPS) y la guarda en WebP de hasta 1200 px. Límite de entrada: 8 MB.
- Se puede cambiar mientras el turno está pendiente o confirmado y todavía no empezó. La foto anterior se borra.
- **Es privada.** El endpoint público de imágenes no la sirve. El personal la ve en
  `/api/referencias/{imagenId}`, con sesión y permiso para gestionar turnos en la sede del turno. Aparece como
  miniatura en la agenda y en el panel del turno de la grilla de Tratamientos.
- **Se borra 30 días después del turno** (`borrarFotosReferenciaViejas`, dentro de la limpieza periódica del
  worker). Si una reprogramación comparte la imagen entre dos ítems, se borra cuando ya no la usa ninguno.

## Avisos

`avisosTurno` suma las respuestas a los avisos que ya existían (alergias y conversación), por ejemplo
"Presión fuerte" u "Ocasión: casamiento". En la agenda y en la grilla se muestran las del servicio de cada
fila; en el tablero, las de todo el turno.

## Fuera de alcance (por ahora)

- Cargar o editar las respuestas desde recepción (alta manual de turno).
- Mostrarle a la clienta, en "Mis turnos", la foto que subió.

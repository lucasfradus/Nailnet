# «+ servicio» de la otra pestaña · 2026-12-21

Caso real del 2026-12-21 en Distrito 57. Laura Baer se estaba haciendo pedicuría y semipermanente con Tamara, en la pestaña **Manos y pies**. En el momento pidió sumar una depilación. Recepción tocó **+ servicio** en la tarjeta de Tamara, escribió «axil» y el buscador respondió «Ningún servicio coincide».

La causa: el tablero se separa por universo (doc 31). En la pestaña de Manos y pies, `tableroSede` trae solo los servicios de ese universo y las profesionales que hacen alguno, cada una con solo sus servicios de ese universo. «Depilación con Cera» es de **Tratamientos**, así que no estaba en el buscador. Y aunque hubiera estado, la depiladora no tenía tarjeta en esa pestaña para tocarla. El servidor (`sumarServicio` → `sumarEnAtencion`) nunca tuvo esa restricción: el motor valida a la profesional y asigna la cabina igual que en una toma de turno.

Sin migración.

## Decisiones

- **«+ servicio» ofrece todo el catálogo de la sede.** Primero lo de la pestaña en la que se está; después lo del otro universo, con su nombre en el grupo («Depilación con Cera · Tratamientos»). Es una sola comanda, como cualquier servicio sumado: precio de lista y sin seña.
- **Cuenta todo lo que hace cada profesional.** Una que hace manos y masajes se evalúa con los dos, aunque en esta pestaña su tarjeta muestre solo lo de manos.
- **Quien no tiene tarjeta en esta pestaña se elige en el aviso.** Abajo del buscador, «En el local, de la otra pestaña» lista a quienes hacen el servicio y están en el local (con entrada marcada acá o atendiendo acá), con la misma evaluación que las tarjetas: **Sumar con…**, «igual» si pisaría un turno suyo, o el motivo si no puede. Si nadie que lo hace está en el local, el aviso lo dice.
- **Si falta la cabina, se dice eso.** Antes, `sumarEnAtencion` respondía «Esa persona del staff no está libre ahora» también cuando lo que faltaba era la cabina (o el sillón). Ahora, si sin recursos el servicio entraría, responde `SIN_RECURSO_AHORA`: «No hay libre ahora la cabina (o el recurso) que necesita ese servicio…». Vale también para `sentarEspera` cuando suma a una atención en curso.

## Cambios

- `tableroSede` (`packages/database/src/tablero.ts`) agrega dos campos que no se separan por universo: `catalogo` (todos los servicios habilitados de la sede, con `universo`) y `staff` (todas las filas de profesionales, con todos sus `servicioIds`). `servicios` y `profesionales` siguen igual.
- `sumarEnAtencion` (`packages/database/src/reservas.ts`): cuando el motor no encuentra lugar y algún servicio pide recursos, se prueba otra vez sin recursos para distinguir el mensaje.
- Salón (`apps/backoffice/src/app/(panel)/recepcion/salon.tsx`): el buscador de «+ servicio» usa `catalogo`, la evaluación de «Sumar» usa la fila de `staff`, y `SinTarjeta` ofrece a las de la otra pestaña. `salon-reglas.ts` nombra los servicios con `catalogo`.

## Pruebas

`tests/flexibilidad.test.ts`, «sumarServicio del otro universo (doc 52)»: la pestaña de Manos y pies no trae ni a Fiona (masajes) ni el masaje, pero `catalogo` y `staff` sí. Pies con Fiona, con el único sillón ocupado, se rechaza con el mensaje de cabina. El masaje con Fiona se suma a la atención de manos de Ana en la misma comanda, y Fiona aparece atendiéndola en la pestaña de Tratamientos.

## Fuera de alcance

- La pestaña **Tratamientos** no tiene «+ servicio» para una sesión en curso, así que a una clienta que se está atendiendo ahí todavía no se le puede sumar algo de manos en la misma comanda. «Atender ahora» lo hace, pero en otra comanda.
- «Llegó sin turno» del salón sigue ofreciendo solo los servicios de su pestaña. «Atender ahora» ofrece todos.

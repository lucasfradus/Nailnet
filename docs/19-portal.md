# Portal de reservas · 2026-10-05

Implementa P01 sobre la API pública de R05 (doc 18). El portal (`apps/booking`, React/Vite) solo importa `@nailnet/contracts`; no tiene secretos ni acceso a la base.

## Recorrido

Sede → servicio → profesional → día y horario → datos → estado de la reserva.

- **Sede:** si la organización tiene una sola, se elige sola y el recorrido empieza en servicio. Lo mismo con el link de una sede (ver «Link por sede»).
- **Servicio:** agrupado por categoría, en filas compactas con duración y precio. La seña se nombra solo si es mayor que cero (ver «Vista compacta»). Solo aparecen los reservables online (D3: sin seña definida no se ofrece).
- **Profesional:** «Cualquier profesional» primero (D16). Con «cualquiera» el portal no fija profesional al reservar: el backend vuelve a asignar uno libre bajo lock.
- **Día y horario:** 14 días desde hoy en la zona de la sede. Anticipación y horizonte los aplica el backend; un día fuera del horizonte viene sin turnos. Las horas se muestran en la zona de la sede, no en la del navegador.
- **Datos:** nombre, apellido opcional, email y teléfono. Los términos vigentes se muestran desplegables antes del checkbox. El cuerpo se valida con `validarReservaPublica` del contrato antes de enviar; el backend vuelve a validar.
- **Estado:** siempre consultado al backend con el token; el portal nunca confirma por su cuenta. Con `PENDIENTE_PAGO` muestra la cuenta regresiva de la retención (D4) y, al llegar a cero, vuelve a consultar (el backend informa `EXPIRADA` aunque el worker no haya pasado). Con `EXPIRADA` ofrece volver a los horarios con la misma elección.

Volver atrás conserva lo elegido y los datos cargados. El resumen muestra lo elegido en los pasos anteriores, plegado en una línea.

Las fotos de servicios y profesionales, la portada y el comprobante con imágenes se describen en [20-imagenes.md](20-imagenes.md).

## Vista compacta · 2026-12-18

Pensada para el celular, donde llega casi todo el tráfico: menos scroll y la decisión de cada paso arriba. Se diseñó primero como maqueta (antes y después) y se pasó tal cual.

- **Seña en cero:** si un servicio no pide seña, no se muestra «Seña $ 0». El texto de ayuda del paso de servicios aparece solo si alguno de la sede pide seña: «La seña se descuenta…» si la piden todos, «Los servicios con seña la indican…» si solo algunos. Con seña total cero, el botón de «Tus datos» dice **Confirmar turno** en lugar de «Reservar · seña $ 0».
- **Filas compactas:** foto de 64 px, nombre, duración y, a la derecha, el precio más bajo: el del medio de pago con descuento (doc 32, `mejorPrecio`), con el de lista al lado de la duración. Entran unos 7 servicios por pantalla en vez de 4. En escritorio van en dos columnas. Las fotos se piden a 320 px (antes, 640).
- **Filtros rápidos:** en una categoría de 10 servicios o más, chips «Todos» y hasta 6 palabras sacadas de los nombres (`filtrosRapidos`): las que están en al menos 3 servicios y en no más del 60 %, sin una cuyos servicios ya estén todos en otra elegida, y solo si quedan 2 o más. En el catálogo de Sicurella: Nails → Pies, Esculpidas, Manos, Kapping, Semi, Belleza; Peinados y Maquillaje → Madrina, Novia, Quinceañera, Social. No se cargan en ningún lado: siguen al catálogo.
- **Resumen plegado:** una línea (servicios · profesional · día y hora · sede) con miniatura y «Ver». Al tocarla se despliega el detalle de siempre, con «Cambiar». Cada paso arranca plegado. En el paso de servicios no aparece: la sede está en la portada (ver «Sede a la vista»).
- **Profesionales:** grilla de 3 columnas con fotos de 64 px.
- **¿Sumás algo más?** pasa al final del paso de profesional (con varios servicios, antes de «Continuar»): primero se elige con quién.

## Sede a la vista · 2026-12-28

Había clientas que sacaban turno en una sucursal que no era la suya. La sede se veía en letra chica y, entrando por el link de una sede, no se podía cambiar.

- **Portada del paso de servicios:** sobre la foto, «Estás reservando en», el nombre de la sede en grande y la dirección. Se muestra siempre en ese paso, también si la sede se eligió a mano. En el paso «Sede» queda la portada general. La foto se cambia por sede desde el 2026-12-29 (ver [20-imagenes.md](20-imagenes.md)).
- **Cambiar sede:** con más de una sede en el portal, debajo de la foto dice «¿No es tu sucursal? Cambiar sede», aunque se haya entrado por link. Con una sola, «Los turnos de esta página son solo para esta sucursal».
- **Qué pasa al cambiar:** se abre la lista con la sede actual marcada. Tocar la misma conserva lo elegido; tocar otra vacía la reserva (servicios, precios y profesionales son de cada sede), y la lista lo avisa si ya había servicios.
- **Barra de pasos:** el nombre de la sede queda fijo arriba en todos los pasos.
- **Antes de confirmar:** «Tu turno es en {sede}», con dirección, día, hora y servicios. El botón nombra la sede: «Confirmar turno en…» o «Reservar en… · seña $…».
- **Lista de sedes** (reserva y gift card): cada una con su dirección.
- **API:** `SedePublica` suma `direccion` (null si no se cargó: el portal no muestra el renglón). Se carga en Configuración → Sedes → Resumen → Contacto para clientas.

## Link por sede · 2026-11-17

Cada sede tiene un `slug` (migración `202611170010_slug_sede`), único dentro de la organización, y el portal lo lee de la ruta: `/lomada` abre el portal con esa sede elegida y en 4 pasos, igual que una organización de una sola sede. Si hay otras sedes se puede cambiar (ver «Sede a la vista»). Así cada sede comparte su propio link con sus clientas.

- **Origen del slug:** se genera desde el nombre al crear la sede (`slugLibre`, `packages/domain/src/sedes.ts`): minúsculas sin acentos y guiones, con sufijo `-2`, `-3` si otra sede de la organización ya lo usa. La migración completa las sedes existentes con la misma regla en SQL.
- **No sigue al nombre:** renombrar la sede no cambia el slug, para no romper los links ya compartidos. Se cambia a mano en Sedes → Resumen → «Link de reservas», que pide confirmación.
- **Rutas reservadas:** `assets`, `api`, `mis-turnos`, `turnos`, `reserva`, `reservas` y `sedes` no se pueden usar como slug (`mis-turnos` queda para la consulta de turnos de la clienta).
- **La ruta sigue a la sede elegida:** al elegir una sede desde `/`, la ruta pasa a `/{slug}`, así un link copiado en cualquier paso abre esa sede. Un slug que no existe muestra la lista de sedes con un aviso y la ruta vuelve a `/`.
- **API:** `SedePublica` suma `slug`. El servidor del portal ya devolvía `index.html` para cualquier ruta sin extensión, así que no hizo falta tocar el despliegue.

## Navegación · 2026-11-17

- **Logo:** vuelve al primer paso conservando lo elegido.
- **Ver mi reserva:** «Hacer otra reserva» ya no descarta un turno vigente (`PENDIENTE_PAGO`, `PAGO_EN_REVISION`, `CONFIRMADA`): queda guardado como oculto y el encabezado ofrece volver a verlo. Uno vencido, cancelado o no encontrado sí se descarta. Sigue siendo por pestaña (`sessionStorage`); la consulta de turnos desde cualquier dispositivo es la etapa siguiente (link mágico por email).
- **Tira de días:** sin barra de scroll; flechas para desplazarla solo con mouse (en táctil se desliza). Si el día no tiene turnos, «Ver el próximo día con turnos» consulta día por día dentro de la tira y salta al primero que tenga. Al entrar al paso sin un día elegido, si hoy no hay turnos, lo hace solo.
- **Agregar al calendario:** con el turno confirmado (o la seña en revisión), el comprobante ofrece Google Calendar y un `.ics` con recordatorio un día antes, armados en el navegador. El `.ics` usa el mismo `UID` que el adjunto de los emails (`calendarioUid`, doc 24): agregarlo desde los dos lados no lo duplica.

## Envío e idempotencia

- **Clave:** una `Idempotency-Key` (UUID) por intento. Se conserva mientras el contenido no cambie: reintentar tras un corte de red devuelve la misma reserva en vez de duplicarla. Si cambia el contenido, es un intento nuevo con otra clave.
- **409 `NO_DISPONIBLE`:** vuelve a horarios con el aviso «Ese horario se acaba de ocupar» y la lista actualizada.
- **409 `CONFLICTO_IDEMPOTENCIA`:** pide esperar unos segundos (la primera solicitud sigue en curso).
- **422:** muestra el mensaje del backend. Como el backend recuerda el 422 para esa clave, el siguiente intento usa otra.
- **429 y errores de red:** muestra el mensaje y permite reintentar.

## Token del invitado

Se guarda en `sessionStorage` junto con la zona de la sede (y si está oculta mientras se reserva otro turno): sobrevive a recargar la pestaña (y a volver de Mercado Pago en R04), pero no queda en el navegador después de cerrarla. El acceso posterior llega con el enlace por email (P03). Va en `Authorization`, nunca en la URL. Si el token venció o fue reemplazado, el portal informa que no encuentra la reserva y ofrece empezar de nuevo.

## Términos

Nuevo endpoint `GET /api/public/v1/organizaciones/{slug}/terminos`: última versión de cada consentimiento de tipo `TERMINOS`, la misma consulta que registra la aceptación al reservar. Los de tipo `PRACTICA` no se publican. 404 si la organización no existe o está inactiva.

## Configuración

Variables públicas de Vite (terminan en el bundle; nunca poner secretos):

| Variable | Uso | Predeterminado |
|---|---|---|
| `VITE_API_URL` | Origen del backoffice que sirve la API pública | `http://localhost:3000` |
| `VITE_ORGANIZACION` | Slug de la organización | `demo` |

El backoffice debe permitir el origen del portal con `PORTAL_ORIGIN` (doc 18).

## Datos de demo

El seed agrega un catálogo para recorrer el portal (`prisma/demo-catalogo.ts`), también sobre una demo creada antes, siempre que la organización no tenga servicios:

- **Centro y Norte:** semipermanente (seña 30 %), kapping gel (30 %, requiere la skill Gel), belleza de pies (seña fija $5.000) y retiro sin seña, que no aparece online. Horario de lunes a viernes de 9 a 20 y sábados de 9 a 14.
- **Profesionales:** Ana trabaja en Centro y Norte en días distintos; Bea solo en Centro y sin la skill Gel; Carla en Norte.
- **Sur:** sin catálogo online, para ver el estado vacío.
- **Organización:** grilla de 30 min, horizonte 14 días, anticipación 2 h y términos de demostración. Son valores de demo, no política: D17 y D18 siguen pendientes.

Para cargarlo en una base Docker existente: `docker compose run --rm setup` (o `npm run db:seed` con `DATABASE_URL` y `ALLOW_DEMO_SEED=true`).

## Pendiente

- **Seña:** el botón «Reservar» deja la reserva `PENDIENTE_PAGO`; la pantalla de estado ofrece «Pagar seña» con Mercado Pago y, al volver, consulta el backend hasta que se acredita (R04, ver [23-pagos-mercadopago.md](23-pagos-mercadopago.md)).
- **Varios servicios:** el contrato y el backend admiten hasta 4 encadenados (D15); el portal ofrece uno por reserva.
- **Términos al reservar:** se acepta la versión vigente al enviar. Si se publica una nueva entre la lectura y el envío, se registra la nueva; evaluar enviar la versión leída si el contenido legal lo exige.
- **Captcha:** sin implementar; evaluar con tráfico real (doc 18).

## Verificación

- `npm run lint`, `npm run typecheck` y build del portal.
- `npm run test:database`: 105 tests; el de R05 suma términos públicos (solo última versión, solo `TERMINOS`, slug inexistente). El seed se ejecuta dos veces: la segunda no modifica el catálogo.
- Recorrido en Chrome headless (390 px y 1280 px) contra Docker: catálogo sin el servicio sin seña, profesionales aptos según skill, horarios con anticipación, términos obligatorios, reserva `PENDIENTE_PAGO` con cuenta regresiva de 15:00, recarga conserva la reserva, sede sin catálogo, y carrera con otra persona que toma el mismo horario → aviso y lista actualizada. Sin scroll horizontal a 360 px.

## Cuenta de cliente

Desde el 2026-12-01 la clienta puede entrar con un código por email: datos precargados, Mis turnos, repetir y cancelar. Ver [33-cuenta-cliente.md](33-cuenta-cliente.md).

Desde el 2026-12-29, `/cancelar` muestra el turno del enlace del email y lo cancela al confirmar. Ver [68-cancelar-desde-mail.md](68-cancelar-desde-mail.md).

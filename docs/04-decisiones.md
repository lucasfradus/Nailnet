# Decisiones que bloquean implementación

Las propuestas siguen pendientes salvo donde se registra una confirmación explícita. No interpretar el tiempo transcurrido como aceptación. Se puede cerrar estructura técnica y documentación mientras se responden; no implementar reglas financieras definitivas con supuestos ocultos.

| ID | Decisión/pregunta | Propuesta o dato necesario | Bloquea |
|---|---|---|---|
| D1 | Nombre del repositorio | Confirmado: repositorio creado por el usuario en https://github.com/lucasfradus/Nailnet; nombre del proyecto NailNet | Resuelto |
| D2 | Cuenta del cliente | Invitado con enlace seguro por email; cuenta posterior opcional. Cuenta implementada el 2026-12-01: acceso con código por email, Mis turnos de todas las sedes y cancelación hasta 24 h antes (configurable), sin devolución automática. Ver 33-cuenta-cliente.md | Identidad y portal |
| D3 | Tipo e importe de seña | Confirmado el 2026-10-01: porcentaje por servicio, definido por el master; la sede puede usar otro valor (o monto fijo como excepción). Sin porcentaje general: un servicio sin seña definida no se ofrece online | Resuelto el mecanismo; valores por servicio a cargar |
| D4 | Retención | Confirmado el 2026-10-01: 15 minutos por defecto, sin extensión por reintento; configurable por organización/sede (`retencionMinutos`) | Resuelto |
| D5 | Cancelación/reprogramación | Pendiente (2026-10-01: «lo definimos después»). Se implementan cancelar y reprogramar sin reembolso automático; devoluciones manuales hasta definir horas y porcentaje | Reembolsos automáticos |
| D6 | Reservas de recepción | Confirmado el 2026-10-01: configurable por sede, por defecto confirma directo sin seña; la sede puede exigir seña por Mercado Pago | Resuelto |
| D7 | Reembolsos | Propuesta: aprobación manual por rol autorizado, ejecución por sistema y seguimiento. Pago tardío confirmado el 2026-10-12: si el horario sigue libre se confirma; si no, el pago queda a devolver con revisión manual (ver 23-pagos-mercadopago.md) | Circuito financiero; pago tardío resuelto |
| D8 | Cuenta receptora y emisor | Confirmado: cada sede tiene sus propias cuentas de proveedores. Varias sedes pueden usar el mismo CUIT, con puntos de venta diferentes | Resuelto; credenciales pendientes |
| D9 | Facturación | Definido por el usuario el 2026-12-03: Factura C a consumidor final con Facturante. Se emite sola por cada cobro que entra por Mercado Pago (seña online, gift card online, cobro con Mercado Pago), con la posibilidad de apagarlo por sede; cualquier venta cobrada se factura a mano por lo que falte (descuenta la seña ya facturada). Al anular, nota de crédito. Recibos sin validez fiscal para cualquier venta. Ver 36-facturacion.md | Hecho; falta la prueba real en Facturante Testing |
| D10 | Comisiones | Definido por el usuario el 2026-12-01: va a comisión la combinación profesional + servicio (o categoría), con porcentaje configurable (30 % por defecto), siempre sobre el precio en efectivo del servicio, congelado al vender. Los servicios bonificados (marcados al cobrar, con motivo) no pagan comisión. La profesional ve las suyas con su usuario. Etapa 1 sin cierre: consulta por fechas. Ver 33-comisiones.md | Reglas, venta y pantallas hechas; cierre y pago pendientes (etapa 2) |
| D11 | Royalties/fondo/canon | Indicar base (ventas/cobros, bruto/neto, servicios/productos), porcentajes, periodicidad; canon único/periódico | Contratos y cargos |
| D12 | Global versus sede | Propuesta: catálogo/skills/consentimientos globales, precio/horario/recurso locales, reglas comerciales con excepciones permitidas; sin aprobaciones corporativas | Configuración y permisos |
| D13 | Clientes compartidos | Confirmado el 2026-09-10: por ahora los clientes serán compartidos entre franquiciados de la misma organización. El alcance del historial no fue confirmado; se conserva la propuesta de limitarlo a sedes autorizadas | Identidad compartida resuelta; visibilidad del historial pendiente |
| D14 | Capacidad y calendario | ¿50 días corridos/hábiles? ¿Equipo disponible? ¿Sedes/profesionales y volumen del piloto? | Viabilidad, carga y alcance de lanzamiento |
| D15 | Reserva con varios servicios | Confirmado el 2026-09-30: el esquema de reservas admite varios servicios consecutivos, cada uno con su profesional e intervalo. La UI del portal lo habilita en una etapa posterior | Resuelto; modelo Reserva 1:N ítems |
| D16 | Elección de profesional | Confirmado el 2026-09-30: opcional; «cualquiera» por defecto con asignación balanceada dentro del motor | Resuelto; portal y motor |
| D17 | Grilla de inicio de turnos | Pendiente. Modelado el 2026-10-01 como parámetro heredable `pasoGrillaMinutos` sin valor por defecto: sin definirlo la sede no genera turnos (ver 15-disponibilidad.md). El sistema actual usa paso fijo de 60 min; se busca una definición prolija (configurable por sede y/o derivada de duración y buffers) | Motor de disponibilidad (C04) |
| D18 | Horizonte y anticipación | Confirmado el 2026-09-30: horizonte máximo y anticipación mínima configurables por sede. Valores iniciales pendientes (referencia del sistema actual: ~14 días) | Resuelto el criterio; valores con D12 |
| D19 | Operación de recepción: clientes sin turno, comanda, caja | Confirmado por Sicurella el 2026-10-14 (reunión con el usuario): ver «Respuestas de Sicurella · 2026-10-14» abajo y 27-ventas-caja.md | Resuelto |
| D20 | Tablero de recepción para clientes sin turno | Propuesta del 2026-10-21, tras la visita del usuario a un local (2026-10-20): tablero centrado en la presencia de las profesionales, «Terminó» separado del cobro, servicios en paralelo y lista de espera. Preguntas abiertas en 29-tablero-recepcion.md | Recepción (O05) |
| D21 | Universos de recepción: Manos y pies y Tratamientos | Propuesta del 2026-11-11, tras otra visita del usuario al local y un prototipo navegable: el universo es de la categoría de servicios, el tablero se separa en dos pestañas y la caja sigue siendo una. Confirmado por el usuario el 2026-11-11: se sienta con solo el nombre y la ficha se completa después; se sienta igual aunque pise un turno, con aviso; las cabinas rotan y recepción siempre elige la cabina; en Tratamientos se marca solo el comienzo de la sesión. Etapas y preguntas abiertas en 31-universos-recepcion.md | Catálogo y recepción (O05) |
| D22 | Precios por medio de pago | Propuesta del 2026-11-16: la lista es el precio de tarjeta y cada medio de pago de la sede tiene un porcentaje sobre ella (efectivo y transferencia con descuento; admite recargos), con redondeo configurable por sede. Primero el ajuste del medio y después el descuento manual; la seña siempre sobre la lista; el portal muestra los dos precios; el pago mixto lo decide el mostrador. Confirmado por el usuario el 2026-11-16: redondeo por defecto a $100 hacia abajo; al dividir el pago, arranca en el precio de lista; una venta pendiente sin cobros puede cambiar de precio aplicado; configuran master, franquiciado y administrador de sede; gastos sin cambios. Comisiones sobre lista o cobrado, sin definir (D10). El 2026-11-26 el usuario sumó el precio fijo por servicio y medio (la lista de tratamientos de Sicurella no tiene un descuento parejo): si está cargado se cobra tal cual, si no rige el porcentaje. Modelo, pantalla de cobro y preguntas abiertas en 32-precios-medio-pago.md | Catálogo, ventas y portal (O01) |
| D23 | Catálogo por sede | Pedido del usuario el 2026-12-10: franquiciado y admin de sede editan el catálogo completo (nombre, imagen, precio, etc.) sin afectar otras sedes. Descartado darles el catálogo global. Propuesta: servicios globales (master) más servicios propios de la sede (`Servicio.sedeId`; confirmado el 2026-12-10 que son de cada sede, no del franquiciado), y personalización de nombre, descripción e imagen de los globales en `ServicioSede`. Categorías, skills, recursos y consentimientos siguen globales. Etapas y preguntas abiertas en 37-catalogo-por-sede.md | Catálogo, disponibilidad, portal, ventas |
| D24 | Conector MCP para Claude | Pedido del usuario el 2026-12-14: que el equipo use NailNet desde Claude. Prioridad: preguntas de uso con el manual, después consulta de datos y por último cambios acotados (servicios, precios, francos, jornadas, feriados y contacto de clientas). Nada que mueva dinero: sin ventas, cobros, caja, pagos, señas, gift cards, facturación, gastos, comisiones, stock, medios de pago ni turnos. Propuesta: OAuth propio en el backoffice y tools que llaman a `packages/database` con el usuario que conectó, sin permisos nuevos. Etapas y preguntas abiertas en 38-mcp.md | Conector MCP |
| D25 | Productos propios de sede | Pedido del usuario el 2026-12-14: el admin de sede carga y modifica el stock de su sede y registra compras, y todo queda en el audit log. Compras, ajustes, consumos y reversos ya los tenía (`stock:gestionar`). Elegido el 2026-12-14: productos propios de la sede (`Producto.sedeId`, permiso `producto:sede`), como los servicios de D23, en lugar de darle los productos globales. Se audita además consumo, ajuste y transferencia. Detalle en 39-productos-por-sede.md | Stock (O03) |
| D26 | Avisos de reservas web | Pedido del usuario el 2026-12-15: que los operadores vean rápido cuando entra una reserva por la web. El aviso es el ReservaEvento sin operador de una reserva ONLINE (turno confirmado, seña acreditada o cancelación de la clienta) de los últimos 7 días. Elegido el 2026-12-15: el visto es compartido por sede (lo marca una y desaparece para todas), no por usuario. Contador en el lateral, cartel con sonido y notificación del navegador, bandeja /reservas-web. Detalle en 41-avisos-reservas-web.md | Recepción |
| D27 | Rótulo «Staff» | Pedido del usuario el 2026-12-16: el backoffice dice «Staff» en lugar de «profesional» (el equipo va a incluir personal que no atiende turnos). Solo textos: el modelo `Profesional`, las rutas y los permisos no cambian. El portal público sigue diciendo «profesional». Ver 42-staff.md | Resuelto |
| D28 | Liquidación del staff | Definido por el usuario el 2026-12-16: la administración carga la liquidación y el dueño de la franquicia la aprueba (o rechaza con motivo) y la paga; adelantos que registra la administración y el staff confirma; staff a sueldo mensual o por hora en el local (presencias). El staff ve sus turnos de la próxima semana sin datos de contacto. Hechos: «Mis turnos», la aprobación (el dueño es el franquiciado en sus sedes y el master en todas; «Rechazar» reemplaza a «Anular») los adelantos (salen con su gasto; solo los confirmados se descuentan, hasta dejar el total en 0; uno descontado no se anula) y el sueldo mensual y por hora (modalidad de pago por sede con fecha, que define el dueño; sueldo prorrateado por días; horas según presencias; ajuste manual con motivo). Staff que no atiende turnos (administrativos): una marca en la ficha lo saca de agenda, grilla, tablero de atención y portal; recepción le sigue marcando entrada y salida. Ver 42-staff.md | Liquidaciones |
| D29 | Consentimiento del staff | Pedido del usuario el 2026-12-18: que el staff firme un consentimiento la primera vez que entra, como el de clientes de Clicnet. Definido el 2026-12-18: firma solo el rol Staff; firma dibujada; una versión nueva obliga a todos a firmar otra vez; un texto por organización que publica el master. Tablas propias de solo inserción (texto versionado y una firma por persona y versión, con IP y navegador). El bloqueo es en el servidor (panel, Server Actions y asistente MCP), y sin texto publicado no se exige nada. Ver 47-consentimiento-staff.md | Staff y acceso |
| D30 | Bandeja de reservas web, segunda vuelta | Pedido del usuario el 2026-12-18 ("vamos con todas"): turnos de hoy y mañana arriba, WhatsApp con mensaje armado, enlace a la ficha, «Primera vez», alergias y montos en la fila, atender (WhatsApp o cambiar profesional) da por visto, filtros, horario liberado de una cancelación, pestaña «Señas sin pagar» (sin sonar ni contar), ayuda plegada, el refresco espera a los desplegables abiertos y un cartel con otras sedes con reservas sin ver. La clienta no reprograma desde el portal, así que no suma aviso. Detalle en 48-bandeja-reservas-web.md | Recepción |
| D31 | Espera duplicada y servicios en $0 | Caso real del 2026-12-18: un cliente anotado dos veces en la espera quedó con una tarjeta colgada y su masaje se cobró $0 sin motivo. Al anotar se avisa si ya espera alguien que parece la misma persona (misma ficha, mismo teléfono, o mismo primer nombre con un servicio en común), con «elegir esa» o «anotarla igual»; la tarjeta repetida se cierra como **Anotada dos veces** (estado `DUPLICADA`, no cuenta en reportes); un servicio con precio no se cobra $0 a mano: se bonifica con motivo. Detalle en 49-espera-duplicada-venta-cero.md | Recepción |

## Respuestas de Sicurella · 2026-10-14

Relevadas por el usuario en una reunión con Sicurella. Confirmado por Sicurella; aplicadas en O01/O02 (27-ventas-caja.md).

- **Cómo operan:**
  - muchos clientes llegan sin turno;
  - recepción los deriva a una profesional;
  - la profesional hace los trabajos y entrega una comanda en papel con los trabajos realizados y el valor;
  - recepción la carga y cobra.
  - **Se cobra siempre después de atender.**
- **«Atender ahora»:** el cliente sin turno entra al sistema al llegar.
  - Recepción elige profesional y servicios, y se crea un turno que arranca en ese momento y ocupa la agenda (el portal deja de ofrecer ese horario).
  - Si la profesional está ocupada, se rechaza.
  - Queda marcado como «sin turno previo» para reportes.
- **Comanda al cobrar** (cualquier turno atendido):
  - recepción agrega o quita los servicios realmente hechos, con la profesional de cada uno (para comisiones, L01);
  - el precio de cada servicio es editable: se propone el de lista y se guardan el de lista y el cobrado;
  - un servicio agregado no re-reserva agenda.
- **Recepción:**
  - puede anular ventas;
  - ve y registra gastos de su sede pagados desde la caja;
  - la anulación de gastos sigue en administración de sede, franquiciado o master.
- **Vuelto:** no se registra. **Puestos de cobro:** uno por sede. **Descuentos:** sin tope ni restricción de rol.
- **Arqueo no ciego:**
  - el esperado se muestra;
  - con diferencia, la observación del cierre es obligatoria;
  - los faltantes los revisan recepción y franquiciado, que ven el historial de cierres de su sede (con filtro de diferencias).
- **Stock:** es «prácticamente virtual» (un esmalte rinde unos 50 servicios y dura años).
  - Al anular una venta, el stock no se repone por defecto.
  - El flujo de servicios no depende del stock.
- **Facturación (D9):** sigue sin definir; no cambia nada.

## Escenarios a cerrar con las respuestas

Decisión D8: separar la identidad fiscal (EmisorFiscal/CUIT) de la configuración de cada sede. Dos sedes pueden referenciar al mismo emisor, pero cada una tiene su propio punto de venta y credenciales de proveedor. Compartir CUIT no comparte cuentas, cobros ni permisos. La combinación emisor/punto de venta/ambiente no debe asignarse a dos sedes. El momento de emisión y tratamiento de anticipos siguen pendientes en D9.

Decisión D13: Cliente pertenece a Organizacion, sin propietario franquiciado. ClienteSede vincula su relación con las sedes sin crear una ficha independiente por franquiciado. La identidad compartida no concede automáticamente permisos de edición ni acceso a visitas, pagos u observaciones de otras sedes. Esos permisos y la deduplicación se definirán al implementar el módulo. No compartir clientes entre organizaciones distintas.

- Seña $9.000 en servicio $30.000, luego cambio de precio: conservar precio pactado o regla explícita aceptada; nunca cambiarlo silenciosamente.
- Cliente cancela después del límite: liberar horario y aplicar devolución acordada; no mezclar liberación con éxito de MP.
- MP aprueba después de vencer: propuesta de incidencia/reembolso sin confirmar un horario liberado.
- Servicio atendido pero saldo pendiente: propuesta sin comisión hasta cobro completo; definir si se prefiere prorratear.
- Reembolso luego de liquidación cerrada: ajuste en siguiente período, sin reescribir cierre histórico.

Con las respuestas se versionará esta tabla, se cerrará el modelo y se podrá comenzar la fase 1. La documentación y revisión actuales no dependen de aprobar despliegues ni de contratar servicios.

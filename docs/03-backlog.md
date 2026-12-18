# Backlog inicial — objetivo de 50 días

Calendario relativo, pendiente de confirmar días corridos/hábiles, equipo y tamaño del piloto. Es un objetivo de planificación, no una garantía de plazo. Facturante y franquicias básicas están incluidas explícitamente; no quedarán ocultas detrás de reportes al final. Tests se implementan junto a cada módulo.

## Fase 0 · cierre de diseño · antes de implementar

| ID | Entrega | Aceptación/dependencias |
|---|---|---|
| D01 | Resolver `04-decisiones.md` | Políticas numéricas, cuenta receptora/emisor, propiedad de datos y nombre registrados |
| D02 | Aprobar modelo y alcance del piloto | Entidades, estados, matriz permisos y ejemplos seña/saldo/reembolso revisados |
| D03 | Accesos de prueba a proveedores | Cuentas sandbox, datos de emisor y dominio email disponibles; secretos fuera del repo |

## Fase 1 · días 1–5 · fundación

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| F01 | Monorepo, Next, Vite, TypeScript, Prisma/PostgreSQL | Builds independientes, lint/typecheck y CI; dependencias fijadas; no secretos en bundle |
| F02 | Organización, franquiciado, sede, usuarios | Migración reproducible y seed sintético; relaciones entre organizaciones inválidas rechazadas |
| F03 | Login, logout y recuperación · hecho 2026-09-30, ver 09-autenticacion.md | Hash de contraseña, token de un uso, límites de intentos, usuario inactivo rechazado; sin rol implícito |
| F04 | Staging, worker y outbox base · cola y outbox hechos 2026-10-05, ver 21-cola-trabajos.md; staging en Railway desplegado 2026-10-06 y verificado 2026-10-12, ver 22-despliegue-railway.md | Job persiste/reanuda tras reinicio; health checks y documentación de variables |
| F05 | Prueba temprana MP/Facturante · Mercado Pago hecho 2026-10-14: cuenta vinculada por OAuth y cobro real en staging (ver 23-pagos-mercadopago.md). Falta Facturante | Contratos y credenciales de prueba funcionan; documentar deduplicación/consulta de resultados ambiguos |

Dependencias: D01–D03. Si falla el acceso a proveedores, completar base local y elevar ese bloqueo del calendario, sin simular integración como terminada.

## Fase 2 · días 6–10 · permisos y sedes

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| A01 | Roles y alcances | Master/franquiciado/admin/recepción/profesional; pruebas de acceso cruzado por ID en lectura y escritura |
| A02 | CRUD sede, usuarios y selector · hecho 2026-10-01, ver 10-administracion.md | Recepción con varias sedes; selector no amplía alcance; franquiciado ve consolidado de sus sedes |
| A03 | Configuración y secretos por sede · hecho 2026-10-01, ver 11-configuracion-secretos.md | Herencia/excepciones según D01; cifrado y secretos redactados en logs/respuestas |

## Fase 3 · días 11–16 · catálogo y disponibilidad

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| C01 | Clientes y consentimientos versionados · hecho 2026-10-01, ver 12-clientes-consentimientos.md | Sin datos médicos/fotos; contacto invitado; alcance e historial según política; aceptación por práctica |
| C02 | Servicios y precios por sede · hecho 2026-10-01, ver 13-catalogo.md | Duración, skills, recursos y seña validados; precio independiente del profesional |
| C03 | Profesionales y recursos · hecho 2026-10-01, ver 14-profesionales-calendario.md | Multi-sede, habilidades, habilitaciones, jornadas, pausas y bloqueos |
| C04 | Motor de disponibilidad · hecho 2026-10-01, ver 15-disponibilidad.md | Intervalo completo con todos los recursos; bloqueos entre sedes; feriados y buffers; «cualquiera» por defecto; horizonte y anticipación por sede; varios ítems consecutivos atómicos |
| C05 | Prueba de exclusión PostgreSQL · hecho 2026-10-01, ver 16-exclusion-concurrente.md | Dos conexiones intentan mismo profesional o recurso: solo una retención gana; intervalos contiguos válidos |

Dependencias: A01–A03. C05 es una puerta de salida de fase, no una prueba diferida al día 47.

## Fase 4 · días 17–24 · reservas y primer flujo de pago

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| R01 | Agenda y reserva manual · hecho 2026-10-01, ver 17-agenda-reserva-manual.md | Día/semana, filtros, reserva por motor común; sin sobreocupación |
| R02 | Retenciones y vencimientos · hecho 2026-10-01 (vencimiento por worker; carrera con aprobación se cierra en R04), ver 17-agenda-reserva-manual.md | Worker reiniciado no deja retenciones perpetuas; carrera vencimiento/aprobación resuelta |
| R03 | Cancelar/reprogramar/atender/ausente · hecho 2026-10-01 (sin reembolsos automáticos: D5 pendiente), ver 17-agenda-reserva-manual.md | Historial conservado; reprogramación atómica y política congelada |
| R04 | Checkout MP y webhook en staging · hecho 2026-10-14: pago real de $ 200 aprobado, reserva confirmada por webhook firmado y por retorno, sin duplicar (ver 23-pagos-mercadopago.md) | Firma, cuenta/monto/moneda/referencia; aprobación idempotente; retorno manipulado no confirma |
| R05 | Contrato público y protección de invitado · hecho 2026-10-01, ver 18-api-publica.md | Validación backend, claves idempotentes, límites contra acaparamiento, tokens acotados |

Dependencias: C04–C05 y F05. Primer recorrido reserva-seña-confirmación antes de construir todo el portal.

## Fase 5 · días 25–31 · portal y comunicaciones

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| P01 | Portal separado responsive · hecho 2026-10-05; botón de seña con R04 (2026-10-12), ver 19-portal.md y 23-pagos-mercadopago.md | Sede → servicio → profesional → horario → datos → seña → confirmación |
| P02 | Estado real de reserva | Consulta backend tras retorno; UX para pendiente, conflicto, rechazo y expiración |
| P03 | Emails Resend · hecho 2026-10-14, ver 24-emails.md. Key y remitente (dominio de Clic) cargados 2026-11-16; **pendiente el webhook de Nailnet en Resend** | Confirmación/cancelación/reprogramación y recuperación; job reintentable y evidencia de entrega/resultado |
| P04 | Cancelación por enlace y revisión de reembolso · cancelación desde la cuenta de cliente hecha 2026-12-01 (sin reembolso: D5), ver 33-cuenta-cliente.md | Token válido y política aplicados; devolución no se marca completa por solicitud enviada |

## Fase 6 · días 32–36 · robustez financiera y facturación

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| M01 | Reembolsos y reconciliación | Parcial/total, callback duplicado/desordenado, pago tardío y duplicado; saldo no excedido |
| M02 | Facturante completo según política · hecho 2026-12-04 (Factura C automática por Mercado Pago y manual, nota de crédito al anular, consulta y reintentos sin reemitir a ciegas; recibos sin validez fiscal), ver 36-facturacion.md. Emisión real verificada en producción el 2026-12-04 (FC y NC C autorizadas); falta el circuito completo en staging | Emisión, consulta, PDF/referencia, nota de crédito y reintentos; timeout ambiguo no reemite a ciegas |
| M03 | Aplicación seña/saldo · parte operativa hecha 2026-10-14 (seña de MP aplicada como anticipo en la venta, sin doble ingreso; probado el ejemplo); falta la parte fiscal, que depende de D9, ver 27-ventas-caja.md | Ejemplo $30.000/$9.000/$21.000 produce venta y cobros correctos sin doble ingreso |
| M04 | Operación de incidencias · hecho 2026-10-14, ver 28-incidencias.md (trabajos, pagos y emails); comprobantes fiscales sumados el 2026-12-05 | Roles habilitados pueden revisar jobs/pagos/comprobantes fallidos con trazabilidad |

## Fase 7 · días 37–42 · operación de sede

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| O01 | Cobros manuales y ventas mixtas · hecho 2026-10-14, ver 27-ventas-caja.md | Efectivo/transferencia/tarjeta/MP; productos con servicios; anticipo aplicado |
| O02 | Caja y cierres · hecho 2026-10-14, ver 27-ventas-caja.md | Apertura, entradas/salidas, diferencia y reversos; digitales no inflan efectivo esperado |
| O03 | Compras, stock y consumo interno · hecho 2026-10-14, ver 26-stock.md | Stock por sede, cantidades fraccionarias, movimientos; venta concurrente no produce negativo |
| O04 | Gastos · hecho 2026-10-14, ver 25-gastos.md | Categorías y sede, egreso trazable, anulación por reverso |
| O05 | Tablero de recepción · etapa 1 hecha 2026-10-21 (presencia, despacho, «Terminó», por cobrar), etapa 2 hecha 2026-10-22 (servicios a la vez, «Terminó» por profesional), etapa 3 hecha 2026-10-22 (lista de espera) y etapa 4 hecha 2026-10-23 (sección Recepción en Reportes, ver 30-reportes.md); ver 29-tablero-recepcion.md. Universos (Manos y pies y Tratamientos): las cinco etapas hechas 2026-11-11 (catálogo y pestañas; sentar desde el salón con o sin ficha; sentar igual, cambiar de profesional y una comanda por visita; grilla del día de Tratamientos con cabina elegida; reportes por universo); ver 31-universos-recepcion.md | Presencia del día; despacho a profesional libre con habilidad y recurso; «Terminó» libera y recorta la agenda; por cobrar; servicios en paralelo; lista de espera |

## Fase 8 · días 43–46 · liquidaciones e informes

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| L01 | Comisión y liquidación profesional · etapa 1 hecha 2026-12-01 (reglas por profesional y servicio, base en efectivo congelada, bonificados, «Mis comisiones»); etapa 2 2026-12-05: liquidación por profesional y sede, pago con gasto «Comisiones», ajuste por anulaciones (2026-12-07: el franquiciado y la administración de sede dan el acceso a «Mis comisiones»; falta el CSV), ver 33-comisiones.md | Base/porcentaje versionados, servicio elegible único, ajuste por reembolso |
| L02 | Royalties, canon y fondo básicos | Configuración y cálculo por período según política; no duplica al recalcular; cierre preservado |
| L03 | Reportes y CSV · primera parte hecha 2026-10-22 (ventas, cobros, turnos, ocupación, clientes y base comisionable con CSV); segunda parte 2026-12-09: caja, gastos y stock con CSV. Las comisiones a pagar y su CSV están en Comisiones (doc 33), ver 30-reportes.md | Ventas, cobros, ocupación, atendidos/cancelados/ausentes, nuevos/recurrentes, ticket, comisiones, caja/gastos/stock |
| L05 | Dashboard de la sede en Inicio · hecho 2026-12-18 para la administración de sede: ahora, hoy, el mes contra el mismo tramo del anterior con ventas por día, y para resolver; ver 48-dashboard-sede.md | Un vistazo del local con las mismas definiciones que reportes y tablero |
| L04 | Consolidados | Comparativa sedes, franquiciado y master; exportación no revela sedes ajenas |

## Fase 9 · días 47–50 · piloto

| ID | Entrega | Criterio de aceptación |
|---|---|---|
| Q01 | E2E y regresión | Reserva invitada/manual, rechazo, pago tardío, devolución, atención, saldo, factura y cierre |
| Q02 | Pruebas de fallos y carga | Reinicio durante jobs; webhook duplicado; concurrencia de agenda/stock; carga acordada del piloto |
| Q03 | Producción | Migración ensayada, backup/restauración, credenciales de producción, smoke tests y alertas |
| Q04 | Documentación y capacitación | Manual recepción/master, procedimiento de incidencias y conciliación, responsable del piloto |

## Condiciones de salida y contingencia

No habilitar reservas pagas si faltan exclusión concurrente, alcance de permisos, confirmación validada o reconciliación. No considerar Facturante aprobado solo por proforma de testing; verificar operación requerida en el ambiente correspondiente. El piloto exige saldos/cobros correctos y recuperación ante caída.

Si el calendario queda corto, negociar reducir personalización visual, variedad de reportes y automatización de liquidaciones; mantener exportación y cálculo trazable. No retirar requisitos imprescindibles sin decisión del usuario. Trabajo fuera del MVP: app móvil, marketplace, WhatsApp API, grupos/recurrentes/lista de espera, membresías/bonos/regalos/fidelidad, fotos/historias clínicas, marketing avanzado, POS y franquicias avanzadas.

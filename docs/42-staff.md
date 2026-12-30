# Staff: rótulo, próximos turnos, liquidación con aprobación y adelantos · 2026-12-16

> Desde el 2026-12-28 la sección se llama «Liquidación de sueldos», propone períodos semanales, tiene modalidades nuevas y la administración de sede también paga las aprobadas (62-sueldos-semanales.md, D37).

Pedido del usuario del 2026-12-16, en cuatro partes:

- **El rótulo:** «Profesionales» pasa a llamarse **Staff**.
- **Próximos turnos:** el staff ve sus turnos futuros.
- **Liquidaciones:** suman adelantos a cuenta, un flujo de aprobación, y personal que no va a comisión (sueldo mensual o por hora).

Este doc junta el planteo, lo que definió el usuario y el orden de las etapas. Cada etapa se implementa en su propio PR y se documenta acá al terminar. Extiende el doc 33 (comisiones y liquidación). Decisiones: D27 (rótulo) y D28 (liquidación del staff) en `04-decisiones.md`.

## Lo que definió el usuario (2026-12-16)

| Tema | Respuesta |
|---|---|
| Rótulo | «Staff» en todo el backoffice. El portal público sigue diciendo «profesional» |
| Próximos turnos | Una semana hacia adelante. Por cada turno: solo el nombre de pila de la clienta, el servicio y lo que se cargó en el formulario de reserva o de turno (preferencia de conversación, respuestas del servicio, foto de referencia y alergias). Nada de contacto, ni las notas del turno, ni las observaciones de la sede |
| Aprobación | La administración de la sede **carga** la liquidación. El dueño de la franquicia la **aprueba** o la **rechaza** con motivo, y también la **paga** |
| Adelantos | Los registra la administración (el staff los pide en persona o por WhatsApp). El staff tiene que **confirmar que lo recibió** |
| Por hora | Se paga por **hora en el local** (presencia), no por hora de servicio |
| Administrativos | Ya tienen su usuario. Hace falta liquidarles un sueldo mensual |

## Etapas

1. **Rótulo «Staff»** (hecho, PR #99): ver más abajo.
2. **Próximos turnos** (hecho, PR #100): ver más abajo.
3. **Aprobación de liquidaciones** (hecho), sobre las de comisión que ya existen: ver más abajo.
4. **Adelantos** (hecho): ver más abajo.
5. **Sueldo mensual y por hora** (hecho), con el staff que **no atiende turnos**: ver más abajo.

## 1 · Rótulo «Staff» · 2026-12-16

Solo cambian los textos. El modelo `Profesional`, las tablas, las rutas (`/profesionales`), los permisos y los nombres de las herramientas del conector MCP quedan como estaban.

- **Dónde cambia:**
  - el módulo (Configuración → Staff), el rol `PROFESIONAL` (se muestra «Staff») y el alta («Sumar al staff»);
  - agenda, recepción, cobro, catálogo, reportes y comisiones;
  - los mensajes de error que ve el backoffice;
  - las descripciones del conector MCP y el manual.
- **El castellano:**
  - el equipo es «el staff»;
  - una persona es «alguien del staff», «esa persona» o «quién hace el servicio», según cómo se lea mejor. Se evita «la staff».
- **El portal** sigue diciendo «profesional», y también el manual cuando describe el portal.

## 2 · Próximos turnos · 2026-12-16

Entrada **Mis turnos** en el menú, para quien tiene el rol Staff y una ficha vinculada a su usuario (la misma vinculación que «Mis comisiones», doc 33). Pensada para el celular.

### Qué turnos entran

- Los servicios **de su ficha** en todas sus sedes:
  - desde ahora: incluye el que está en curso, si todavía no terminó;
  - hasta 7 días adelante.
- Estados del turno:
  - entran los confirmados, los que tienen la seña en revisión y los que esperan la seña sin vencer (estos dos últimos, marcados «Seña pendiente»);
  - no entran los cancelados, los vencidos, los ausentes ni los atendidos;
  - tampoco entra un servicio que ya marcó «Terminó».
- Ordenados por hora y agrupados por día, en la hora de cada sede.

### Qué ve de cada turno

| Se muestra | No se muestra |
|---|---|
| Día, hora de inicio y fin, sede | Apellido, email, teléfono, documento |
| Servicio | Notas del turno |
| Nombre de pila de la clienta (o el nombre provisional, si no tiene ficha) | Observaciones de la sede (`ClienteSede`) |
| Avisos: alergias de la ficha, preferencia de conversación, presión y ocasión (`avisosTurno`, los mismos que ve recepción) | Precio, seña y pagos |
| Foto de referencia, si la clienta subió una | El resto de la agenda de la sede |

- **El recorte se hace en el servidor:** la consulta arma un objeto con solo esos campos, así que los datos de contacto nunca llegan al navegador.
- **La foto de referencia:** hasta ahora solo la veía quien gestiona turnos de la sede. Ahora también la ve el staff del servicio que la tiene.

### Permiso

Se agrega `agenda:propia`, que tiene solo el rol Staff (`PROFESIONAL`, alcance PROPIO). Lo resuelve la ficha vinculada al usuario. Sin ficha vinculada, la pantalla avisa que hay que pedírselo a la administración, como en «Mis comisiones».

## 3 · Aprobación de liquidaciones (hecho)

```
Administración carga → PENDIENTE ─ dueño aprueba → APROBADA ─ dueño paga → PAGADA
                          └─ dueño rechaza (con motivo) → RECHAZADA   (también una aprobada sin pagar)
```

El detalle de estados, permisos y pantallas está en el doc 33 («Liquidación», «Estados»).

- **Quién:**
  - carga la administración de la sede;
  - aprueba, rechaza y paga el **dueño**: el franquiciado en sus sedes y el master en todas (cada sede tiene franquiciado; el master, como dueño de la organización, también puede);
  - el franquiciado puede aprobar una liquidación que cargó él mismo.
- **Corregir:** no se edita una liquidación cargada. El dueño la rechaza con motivo y la administración la vuelve a cargar. Los servicios y los adelantos descontados quedan libres. «Rechazar» reemplazó a «Anular». También se rechaza una aprobada sin pagar, si el dueño ve el error después de aprobarla.
- **Pagar:** solo una aprobada, igual que antes:
  - se elige el medio y se registra el gasto «Comisiones» de la sede;
  - (desde el 2026-12-29 se elige la caja y se puede pagar en partes, [66-cajas.md](66-cajas.md))
  - en efectivo, con «sale de la caja», sale de la caja abierta; si no, queda solo el gasto (el dueño pudo pagar por fuera de la caja).
- **Bandeja del dueño:** «Liquidaciones para aprobar» y «Liquidaciones aprobadas sin pagar» en el inicio. El mail quedó afuera de esta etapa.
- **Lo ya cargado:** en la migración, `CERRADA` pasa a `APROBADA` (aprobada en la fecha y por la persona que la cerró) y `ANULADA` a `RECHAZADA`. Se probó sobre una copia local con los tres casos.
- **El staff** ve en «Mis liquidaciones» solo las aprobadas y las pagadas: no ve las que esperan aprobación ni las rechazadas.
- **Permisos nuevos:** `liquidacion:cargar` (master, franquiciado y administración de sede), `liquidacion:aprobar` y `liquidacion:pagar` (master y franquiciado), siempre con la sede en su alcance. Los triggers de transición se actualizaron.
- **Auditoría:** `comision.liquidacion.cargar`, `.aprobar`, `.rechazar` y `.pagar`.

## 4 · Adelantos · 2026-12-16

> Desde el 2026-12-22 la administración ya no registra un adelanto directo: se pide, lo aprueba el dueño y recién ahí se paga (55-adelantos-solicitud-saldo.md, D33). `registrarAdelanto` pasó a ser `registrarAdelantoEn`, dentro del pago del pedido. Lo demás de esta sección sigue vigente.

- **Registro** (`registrarAdelanto`, `packages/database/src/adelantos.ts`): tabla `Adelanto` con staff, **sede**, fecha, monto, medio, motivo y quién lo entregó.
  - Lo registra quien carga liquidaciones en la sede (`liquidacion:cargar`), desde **Comisiones › persona › Adelantos**. La persona tiene que trabajar en esa sede.
  - Se entrega hoy (fecha local de la sede) y en la misma transacción se registra su gasto «Comisiones» («Adelanto a … · motivo»). En efectivo, con «sale de la caja», exige la caja abierta y genera el egreso.
  - El gasto de un adelanto vigente no se anula desde Gastos: se anula el adelanto.
- **Confirmación** (`responderAdelanto`): el staff lo ve en **Mis comisiones › Mis adelantos** y en el inicio («Tenés un adelanto para confirmar»), con dos opciones:
  - **Lo recibí** → `CONFIRMADO`;
  - **No lo recibí** → `NO_RECIBIDO`: aparece en el inicio de la administración y del dueño («Adelantos que dicen no haber recibido»). Si después lo recibe, lo confirma.
  - Solo la persona dueña de la ficha responde; uno confirmado ya no cambia.
- **Descuento:** al calcular la liquidación entran los adelantos **confirmados** de esa persona en la sede, entregados hasta el fin del período y con saldo, del más viejo al más nuevo (`descontarAdelantos`, dominio).
  - Cada uno es una línea `ADELANTO` (base = lo entregado, monto negativo = lo que se descuenta, sin porcentaje). El total guardado es lo que se paga.
  - Se descuenta hasta dejar el total en 0; el saldo queda para la próxima. El saldo de un adelanto es lo entregado menos sus líneas vigentes.
  - Los que no se confirmaron (o «no lo recibí») no se descuentan: se muestran al liquidar y al dueño en el detalle de una pendiente.
- **Anular** (`anularAdelanto`, con motivo de 5 a 500 caracteres): solo si no se descontó en ninguna liquidación vigente. Se anula su gasto en la misma transacción (en efectivo, vuelve a la caja abierta). Toma el mismo lock que la carga de liquidaciones, así que no se cruza con un descuento.
  - Uno ya descontado no se anula: el dueño rechaza esa liquidación (si no está pagada), se anula el adelanto y se vuelve a cargar. Si ya está pagada, la corrección va con el ajuste manual de la etapa 5.
- **Qué ve el staff:** «Generaste $X · adelantos por descontar $Y · vas a cobrar $Z» y sus adelantos con su estado («Confirmá que lo recibiste», «Por descontar», «Faltan $…»).
- **Base:**
  - enum `EstadoAdelanto` (`PENDIENTE`, `CONFIRMADO`, `NO_RECIBIDO`, `ANULADO`) y `TipoLineaLiquidacion` con `ADELANTO`;
  - `LineaLiquidacion.ventaItemId` y `porcentaje` pasan a opcionales, con `adelantoId`. Un `CHECK` exige servicio y porcentaje en comisiones y ajustes, y en un adelanto: `adelantoId`, monto negativo y no más que lo entregado;
  - un trigger impide borrar un adelanto, cambiar sus datos o volver atrás (`PENDIENTE` → `CONFIRMADO` | `NO_RECIBIDO` | `ANULADO`; `NO_RECIBIDO` → `CONFIRMADO` | `ANULADO`; `CONFIRMADO` → `ANULADO`).
- **Auditoría:** `comision.adelanto.registrar`, `.confirmar`, `.no_recibido` y `.anular`.
- **Pruebas:** dominio (`descontarAdelantos`, motivo) e integración (`tests/adelantos.test.ts`): permisos, gasto y caja, confirmación y avisos, descuento parcial con saldo a la próxima, rechazo que libera el saldo, anulación con devolución a la caja, pago neto, y triggers y `CHECK` de la base.

## 5 · Sueldo mensual y por hora · 2026-12-16

- **Modalidad de pago** (`ModalidadPagoStaff`, `packages/database/src/sueldos.ts`): por persona del staff y sede, desde una fecha hasta que empieza otra. Tipos: comisión, sueldo mensual, por hora, o sueldo + comisión. **Sin ninguna cargada, cobra por comisión**, como hasta ahora.
  - La define el **dueño** (`liquidacion:aprobar`) en **Comisiones › persona › Modalidad de pago**; la administración la ve. Decisión tomada al implementar: el importe es decisión de quien paga.
  - No se edita ni se borra (trigger): un cambio es otra fila con su fecha. Dos el mismo día: vale la última cargada.
  - No puede empezar en un período ya liquidado (una liquidación no rechazada), para que lo cargado no se recalcule.
- **Comisión:** solo los días con comisión o sueldo + comisión suman servicios; a sueldo o por hora, no.
- **Sueldo mensual** (línea `SUELDO`): un tramo por mes y modalidad, con los días que rigió. Mes completo, el sueldo entero; parcial, sueldo × días / días del mes (al centavo).
- **Por hora** (línea `HORAS`, una por día): minutos entre entrada y salida que marca recepción (doc 29) × la tarifa. El día es el de la entrada, en la hora local de la sede.
  - Al liquidar se muestra la jornada de ese día (horario del staff en la sede) y se marcan las diferencias de 15 minutos o más, o los días sin jornada.
  - Una presencia **sin salida** en un día por hora frena la carga. Se corrige desde la misma pantalla con la hora de salida (`corregirSalida`, quien carga liquidaciones): mismo día de la entrada, después de ella, no en el futuro, sin pisar otra entrada. Queda auditado con lo que había.
- **Ajuste manual** (línea `AJUSTE_MANUAL`): premio (positivo) o descuento (con «-»), con motivo de 3 a 200 caracteres, al cargar la liquidación. Sirve también para corregir en la próxima un error de una liquidación ya pagada.
- **Total:** comisiones + ajustes de lo ya liquidado (ventas anuladas o servicios corregidos, doc 57) + sueldo + horas + ajuste manual; después se descuentan los adelantos. Si da negativo, no se carga.
- **Resumen de Comisiones:** también aparece, con **Liquidar**, quien tiene modalidad de pago en la sede aunque no tenga reglas de comisión.
- **Base:** `TipoLineaLiquidacion` suma `SUELDO`, `HORAS` y `AJUSTE_MANUAL`; `LineaLiquidacion` suma `desde`, `hasta`, `cantidad` (días o minutos) y `motivo`, con un `CHECK` por tipo (un tramo de sueldo es de un solo mes y no paga más que el sueldo; las horas son de un día; el ajuste manual lleva motivo).
- **Auditoría:** `staff.modalidad.guardar` y `staff.presencia.corregir_salida`; la carga suma sueldo, horas y ajuste manual.
- **Pruebas:** dominio (`tests/sueldos.test.ts`: modalidad, prorrateo, horas, ajuste) e integración (`packages/database/tests/sueldos.test.ts`: permisos, sueldo proporcional sin comisión, ajuste, horas con presencia sin salida y su corrección, rechazo, triggers y `CHECK`).
- **Staff que no atiende turnos** (`Profesional.atiendeTurnos`, migración `202612230010_staff_sin_turnos`): para administración y otro personal que no atiende clientas. Se marca en la ficha (**Editar datos › Atiende turnos**), con `profesional:administrar`.
  - **Dónde no aparece:** el motor de disponibilidad (y con él, toda forma de dar o mover un turno), la agenda del día y su grilla, el tablero de atención, «Disponibles ahora», la ocupación del día en Agenda, el portal y el reporte de ocupación (su jornada no cuenta como lugar para turnos). En el cobro de un turno no se ofrece, salvo que ya figure en él.
  - **Dónde sí:** el tablero tiene una lista aparte, **Staff sin turnos**, con **Entrada** y **Salida**, porque sus presencias cuentan para las horas. La lista de Staff dice «No atiende turnos». Su jornada se sigue cargando: es la que se compara con las horas.
  - **Con turnos por delante no se marca** (`Tiene N turnos por delante…`): primero se pasan a otra persona. El chequeo toma el lock de fila del profesional, el mismo que los turnos. Una columna de la grilla con un turno de antes de la marca se sigue viendo, para no esconderlo.
  - **Respaldo en la base:** un trigger rechaza crear un item de turno, o pasarle uno, a quien no atiende turnos. No toca los items que ya tenía.
  - **Auditoría:** `profesional.actualizar` suma `atiendeTurnos` cuando cambia.
  - **Pruebas:** `packages/database/tests/staff-sin-turnos.test.ts` (turnos por delante, motor, portal, agenda, tablero con su entrada, trigger, y la vuelta atrás).
  - **Mis turnos** no aparece (ni en el menú ni en el inicio; la página da 404) para quien está marcado así. Se resuelve en `contextoPanel` con la ficha vinculada al usuario. Ajuste del 2026-12-17.
- **«Vas a cobrar» sin lo ya pagado** (ajuste del 2026-12-17): en «Mis comisiones» y en el detalle de comisiones de una persona, el total deja afuera los servicios cuya línea `COMISION` vigente está en una liquidación **pagada**, y aparte dice «Ya cobraste $… por N servicios en liquidaciones pagadas». Cada servicio muestra «Pagado en liquidación» o «En liquidación» (cargada o aprobada, todavía sin pagar). `comisionesProfesional` devuelve `resumen.pagado` y `resumen.porCobrar`; `aCobrar` sigue siendo todo lo cobrado a la clienta. La cuenta con los adelantos usa `porCobrar`. Pruebas en `liquidaciones.test.ts`.
- **Límite:** el sistema registra lo que se paga. No reemplaza al recibo de sueldo ni calcula cargas sociales. El recibo que firma el staff desde el 2026-12-26 (60-recibo-pago-firmado.md) es un comprobante interno.

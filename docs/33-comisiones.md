# Comisiones de las profesionales · 2026-12-01

> Desde el 2026-12-28 la sección se llama «Liquidación de sueldos», propone períodos semanales, tiene modalidades nuevas y la administración de sede también paga las aprobadas (62-sueldos-semanales.md, D37).

Etapa 1 de L01 (D10). Sale de un pedido del usuario el 2026-12-01: en varios servicios la profesional va a comisión con el local; si el servicio sale 100, ella se lleva 30, siempre sobre el precio en efectivo. Muchos servicios se bonifican a la clienta (casi siempre, trabajos mal hechos por otra profesional que se rehacen): por esos no cobra nada. Las profesionales tienen que ver cuántos servicios hicieron y cuánto van a cobrar.

## Lo que definió el usuario (2026-12-01)

| Tema | Respuesta |
|---|---|
| Qué va a comisión | La combinación profesional + servicio (o categoría). El porcentaje es configurable y arranca en 30 % |
| Base | Siempre el precio en efectivo del servicio, aunque la clienta pague con tarjeta o con descuento |
| Bonificados | Se marcan al cobrar con un botón «Bonificado», motivo y (opcional) la profesional del trabajo original. No pagaban comisión; **desde el 2026-12-22 sí pagan** (ver «Bonificado») |
| Quién lo ve | La profesional con su propio usuario («Mis comisiones», solo lo suyo) y la administración de la sede |
| Período | Consulta por fechas (semana, quincena, mes), sin cierre. El cierre y la marca de pagado son una etapa 2 |

## Modelo

### Reglas (`ReglaComision`)

Una fila por profesional y servicio, o por profesional y categoría (exactamente uno de los dos), con su porcentaje (más de 0 y hasta 100, dos decimales). Es de la organización, como la profesional.

- **La regla del servicio pisa a la de su categoría.** Ejemplo: «Todo Manos 30 %» y «Kapping 40 %».
- **Sin regla, el servicio no va a comisión** para esa profesional (puede estar a sueldo para esos servicios).
- Una regla por profesional y servicio y una por profesional y categoría (índices únicos parciales).

### Lo que se congela en la venta

Al registrar la venta, cada ítem de servicio guarda:

| Campo | Qué es |
|---|---|
| `precioEfectivo` | El precio en efectivo del servicio en la sede en ese momento: el precio fijo del medio de efectivo (doc 32) o la lista con el ajuste y el redondeo del efectivo. Si el servicio no tiene lista en la sede, el propuesto de la línea con el mismo ajuste |
| `comisionPct` | El porcentaje de la regla que rige para la profesional en ese momento. `null`: no va a comisión |
| `bonificado`, `motivoBonificacion`, `bonificaProfesionalId` | La marca de bonificado, el motivo y la profesional del trabajo original |

Como el resto de la venta, no cambia después: **cambiar una regla o un precio rige para las ventas nuevas**, no reescribe las anteriores. Las ventas registradas antes de esta etapa no tienen base ni porcentaje y figuran como «sin comisión».

Medio de efectivo: el primero habilitado de tipo `EFECTIVO` de la sede (si están todos deshabilitados, el primero). Sin ninguno, la base es la lista.

### Bonificado

- Precio 0 (lo escrito en el precio se ignora) y motivo de 3 a 200 caracteres. Hay sugerencias: «Trabajo mal realizado por otra profesional», «Retoque en garantía», «Cortesía del local».
- La profesional del trabajo original puede ser cualquiera de la organización.
- La base lo controla: un bonificado tiene precio 0 y motivo; uno sin marcar no tiene motivo ni profesional del trabajo original.
- **Pagan comisión** (cambio del usuario del 2026-12-22): quien hizo el servicio bonificado cobra su comisión normal, con la base y el porcentaje que quedaron en la venta. Al original no se le descuenta nada.
  - Alcanza también a los bonificados anteriores que no se habían liquidado, porque la base y el porcentaje siempre se guardaron. Lo ya liquidado no cambia.
  - Como cualquier servicio, suma cuando la venta queda cobrada por completo. Si todo lo de la venta es bonificado, no hay nada que cobrar y suma en el momento.
  - Sin regla de comisión para ese servicio, no paga, igual que uno cobrado.

### Cálculo

Comisión = `precioEfectivo × comisionPct`, al centavo, mitad hacia arriba. Estado de cada servicio:

| Estado | Cuándo | Suma |
|---|---|---|
| Cobrado (`A_COBRAR`) | Va a comisión y la venta está cobrada por completo (bonificado o no) | Sí |
| Pendiente de cobro | Va a comisión pero la clienta todavía debe parte | Se muestra aparte; suma cuando se complete |
| Sin comisión | Sin regla al vender, o venta anterior a esta etapa | No |

Período: por la **fecha de la venta** (el día en que se hizo el servicio), ambas fechas incluidas, hasta 93 días. Las ventas anuladas no cuentan. Esto es distinto de la base comisionable de Reportes (doc 30), que va por la fecha en que la venta quedó cobrada completa: para la profesional, lo natural es «lo que hice esta semana».

## Pantallas

- **Comisiones** (menú, administración): resumen de la sede elegida arriba con atajos de período (esta semana, esta quincena, este mes, mes anterior u otras fechas). Muestra el total a pagar, lo pendiente y los bonificados, y una tabla por profesional. Marca a quien no tiene reglas y a quien no tiene usuario.
- **Comisiones › profesional**: lo mismo que ve ella, con el vínculo a cada venta y «Configurar comisiones».
- **Mis comisiones** (la profesional con su usuario): «Vas a cobrar $…» (sin lo que ya se le pagó en una liquidación, doc 42), servicios realizados, pendiente, bonificados y el detalle por día, con el porcentaje y la base de cada servicio. Pensada para el celular. No abre las ventas: ve el nombre de la clienta con la inicial del apellido.
- **Profesionales › (profesional) › Comisiones**: reglas (agregar, editar el porcentaje, quitar) y el acceso a «Mis comisiones». Con su email se crea el usuario con el rol Profesional (o se le suma ese rol si ya está en la organización) y se vincula a su ficha. Después, «Mandar invitación» le envía el enlace para elegir la contraseña. «Quitar acceso» desvincula la ficha y le revoca el rol Profesional; si el usuario tiene otros roles, los conserva.
- **Cobrar turno**: cada servicio de la comanda tiene «Bonificado». Al marcarlo aparecen el motivo y «Trabajo original de…», y el precio queda tachado.
- **Corregir quién lo hizo después de cobrar** (doc 57): la comisión le corresponde a la persona de la corrección vigente, con su porcentaje. Quien reparta comisiones o servicios por persona lee la asignación de `asignacion-venta.ts`, no `VentaItem.profesionalId`.
- **Cobrar a nombre de otra persona** (doc 57): si no es quien figura en el turno, se avisa, se pide el motivo y queda en la auditoría.
- **Detalle de la venta**: el servicio bonificado lleva la etiqueta, el motivo y quién hizo el trabajo original.

## Permisos

Tabla propia (`PermisoComision`), como reportes:

| Rol | Permisos |
|---|---|
| Master, franquiciado, administración de sede | `comision:leer` y `comision:configurar`, en las sedes de su alcance (ven solo las ventas de esas sedes) |
| Profesional | `comision:propia`: solo las suyas, en todas las sedes, por la ficha vinculada a su usuario |
| Recepción | Nada: marca los bonificados al cobrar, pero no ve comisiones |

### Acceso a «Mis comisiones» · 2026-12-07

Definido por el usuario el 2026-12-05. Dar, quitar y mandar la invitación del acceso de una profesional, desde su ficha, lo pueden:
- el master;
- el franquiciado y la administración de sede, solo si cubren **todas** las sedes activas de la profesional (`administraAccesoProfesional`). Así nadie le quita el acceso a una profesional que también trabaja en una sede ajena. Una sede que dejó (vínculo inactivo) no cuenta.

Además:
- **Restablecer la contraseña** (2026-12-15): quien da el acceso también puede, desde la ficha, mandarle a una profesional que ya activó su cuenta un enlace para elegir otra contraseña (`restablecerProfesional`). Mismas reglas que en Usuarios: el enlace va solo a su email, su contraseña actual sigue valiendo hasta que la cambie y comparte el límite de pedidos con «Recuperar acceso». Sin envío de emails el botón no aparece.
- **Cuentas con otros roles:** la invitación y el restablecimiento desde la ficha son solo para usuarios cuyo único rol es Profesional. Una cuenta con otros roles (por ejemplo, recepción) se gestiona desde Usuarios.
- **Usuarios no cambia:** el rol Profesional sigue sin sede, así que allí lo sigue concediendo solo el master (`puedeOtorgar`). La ficha de la profesional usa las versiones sin autorizar (`crearUsuarioEn`, `otorgarRolEn`, `emitirInvitacionEn`), con su propia autorización en la misma transacción.
- **Auditoría:** queda como siempre: `usuario.crear` / `rol.otorgar`, `profesional.vincular_usuario`, `usuario.invitar`, `rol.revocar` y `profesional.desvincular_usuario`.

## Pruebas

- Dominio (`tests/comisiones.test.ts`): porcentajes, regla aplicable, el ejemplo 100 → 30, estados, resumen, motivo, período, atajos y permisos.
- Integración (`tests/comisiones.test.ts`): reglas y permisos, congelado del precio en efectivo (lista −10 % con redondeo, y precio fijo en efectivo), bonificado con su validación, pendiente que pasa a cobrado al completar el saldo, regla que cambia sin tocar lo vendido, anulación, resumen de sede, la profesional con usuario que ve solo lo suyo y las restricciones de la base.
- Verificado en el navegador con la demo: resumen de sede, detalle, cobro con bonificado (también el error sin motivo), reglas desde la ficha y «Mis comisiones» como profesional, en escritorio y en celular.

## Etapa 2 · Liquidación · 2026-12-05

Migración `202612050020_liquidacion_comisiones`. Código:
- reglas puras en `packages/domain/src/comisiones.ts` (`armarLiquidacion` y validaciones);
- repositorio en `packages/database/src/liquidaciones.ts`;
- pantallas en `comisiones/[profesionalId]/liquidar` y `comisiones/liquidaciones/[id]`.

### Lo que definió el usuario (2026-12-05)

| Tema | Respuesta |
|---|---|
| Período | Fechas libres. Dos liquidaciones de la misma profesional y sede no se pisan |
| Sedes | Una liquidación por profesional **y sede**: cada sede paga lo que se hizo en ella (las franquicias son negocios separados) |
| Pago | Se elige el medio y se registra un **gasto «Comisiones»** de la sede. En efectivo sale de la caja abierta |
| Quién | Los mismos que configuran comisiones (master, franquiciado, administración de sede), cada uno en sus sedes. **Cambió el 2026-12-16** (doc 42, D28): la administración carga y el dueño aprueba, rechaza y paga |

### Qué entra

| Línea | Cuándo | Importe |
|---|---|---|
| Comisión | Servicio de la profesional en la sede, que va a comisión, con la venta cobrada por completo y todavía sin liquidar. Puede ser del período o de un período ya liquidado en el que estaba pendiente de cobro y se cobró después | La comisión congelada en la venta (base × %) |
| Ajuste | Servicio ya liquidado (en una liquidación que no fue rechazada) cuya venta se anuló después o que la administración corrigió a nombre de otra persona (doc 57). Se descuenta en la liquidación siguiente; lo cerrado no se reescribe (doc 02) | − la comisión que se había liquidado |

- **Pendiente de cobro:** no entra y se avisa. Entra en la próxima liquidación, cuando la clienta termine de pagar.
- **Lo anterior a la primera liquidación no se arrastra solo** (salvo un servicio corregido a su nombre, doc 57, que entra siempre): para incluirlo hay que liquidar un período que lo contenga. Un período anterior se puede liquidar después, si no se pisa con otro.
- **El período** dura hasta 93 días, como las consultas, y termina hoy como mucho.
- **Al liquidar**, la pantalla propone desde el día siguiente a la última liquidación hasta hoy (o el mes en curso, si es la primera).
- **No se carga** una liquidación sin servicios, ni una con total negativo (si los ajustes superan lo generado, hay que tomar un período más largo).

### Estados

Desde la etapa 3 del doc 42 (aprobación, 2026-12-16):

```
La administración carga → PENDIENTE ─ el dueño aprueba → APROBADA ─ el dueño paga → PAGADA
                              └─ el dueño rechaza (con motivo) → RECHAZADA ←─ (también una aprobada sin pagar)
```

No hay otras transiciones: lo controla un trigger, y un `CHECK` exige los datos de cada estado (quién y cuándo aprobó, pagó o rechazó). Las que estaban `CERRADA` pasaron a `APROBADA` en la migración, aprobadas en la fecha y por la persona que las cerró; las `ANULADA` pasaron a `RECHAZADA`.

- **Quién:**
  - carga la administración de la sede (`liquidacion:cargar`: master, franquiciado y administración de sede);
  - aprueba, rechaza y paga el **dueño** (`liquidacion:aprobar` y `liquidacion:pagar`): el franquiciado en sus sedes y el master en todas. El franquiciado puede aprobar una que cargó él mismo;
  - ver las liquidaciones de la sede sigue siendo de quien configura comisiones.
- **Cargar** congela las líneas y el total:
  - un lock por profesional y sede serializa dos cargas simultáneas (la segunda ve la superposición);
  - un índice único parcial impide que un servicio tenga dos comisiones (o dos ajustes) vigentes.
- **Aprobar:** solo una pendiente. Queda registrado quién y cuándo.
- **Pagar** (solo una aprobada):
  - se elige el medio y se registra un gasto «Comisiones» de la sede con la descripción «Comisiones de … · período», en la misma transacción;
  - la categoría se crea la primera vez, a nivel de organización; si alguien la desactivó, se avisa;
  - en efectivo, con «sale de la caja» marcado, exige la caja abierta y genera el egreso. Si la caja está cerrada, no se paga nada;
  - con total 0 no hay gasto;
  - genera el recibo que firma la persona (desde el 2026-12-26, 60-recibo-pago-firmado.md).
- **Sueldo y horas** (doc 42, etapa 5): según la modalidad de pago de cada día, entran líneas `SUELDO` y `HORAS`, y los días a sueldo o por hora no suman comisión. Al cargar se puede sumar un `AJUSTE_MANUAL` (premio o descuento con motivo).
- **Adelantos** (doc 42, etapa 4): los confirmados se descuentan con líneas `ADELANTO` hasta dejar el total en 0. El total que se carga y se paga es el neto.
- **Rechazar** una pendiente o una aprobada sin pagar, con motivo (3 a 200 caracteres). Sus líneas dejan de estar vigentes y los servicios quedan libres: la administración la vuelve a cargar corregida. Lo cargado no se edita. Una pagada no se rechaza: se anula su gasto y la corrección va en la próxima.
- **Nada se borra:** de una liquidación solo cambian el estado y sus datos; de una línea, solo `vigente` (de verdadero a falso). Lo controlan triggers.
- **Auditoría:** `comision.liquidacion.cargar`, `.aprobar`, `.rechazar` y `.pagar`. Las anteriores a la etapa 3 quedan como `.cerrar` y `.anular`.

### Pantallas

- **Comisiones** (resumen de la sede): botón «Liquidar» por profesional con reglas, y la lista de liquidaciones de la sede.
- **Comisiones › profesional:** «Liquidar» y sus liquidaciones en la sede elegida.
- **Liquidar:**
  - período, con el sugerido y la última liquidación;
  - servicios que entran (con el vínculo a cada venta), ajustes, pendientes, los adelantos que se descuentan (y los que esperan confirmación) y el total;
  - «Cargar liquidación», con confirmación.
- **Liquidación:**
  - estado («Para aprobar», «A pagar», «Pagada» o «Rechazada»), período, quién la cargó y la aprobó, servicios y ajustes, y lo que se pagó y con qué medio;
  - para el dueño: «Aprobar», «Marcar pagada» (medio y si sale de la caja) y «Rechazar» (motivo); para todos, «Imprimir» y el CSV.
- **Inicio** (el dueño): «Liquidaciones para aprobar» y «Liquidaciones aprobadas sin pagar» de sus sedes.
- **Mis comisiones** (la profesional): «Mis liquidaciones», solo las aprobadas y las pagadas. Ve el detalle de las suyas sin abrir las ventas.
- **Recibos** (desde el 2026-12-26): la lista y el detalle muestran si el recibo de una pagada está firmado (60-recibo-pago-firmado.md).

### Pruebas

- Dominio:
  - `armarLiquidacion`: comisiones, pendientes, bonificados, sin comisión, ajustes y total;
  - período, superposición, día siguiente y motivo.
- Integración (`tests/liquidaciones.test.ts`, Postgres real):
  - propuesta y permisos;
  - carga, superposición y lo anterior a la primera;
  - dos cargas simultáneas;
  - aprobación solo del dueño y la bandeja;
  - arrastre de lo pendiente y ajuste por una venta anulada (una sola vez);
  - pago con gasto (transferencia, y efectivo con y sin caja abierta);
  - no pagar sin aprobar, ni dos veces, ni rechazar una pagada;
  - rechazar (pendiente y aprobada) y volver a liquidar;
  - lectura de la administración y de la profesional;
  - triggers (transiciones), índice único y `CHECK` de la base.
- **Migración de la etapa 3:** probada sobre una copia de la base local con una liquidación cerrada, una pagada y una anulada.
- **Navegador (etapa 3):** la administración carga, el franquiciado la ve en el inicio, la aprueba y la paga.
- **No se probó en un navegador:** la carpeta tenía cinco servidores de desarrollo de otras sesiones y no se pudo levantar el de esta rama. Solo tiene el chequeo de tipos y el lint.

## CSV · 2026-12-09

Mismo formato que Reportes (`;`, coma decimal, BOM UTF-8, fórmulas neutralizadas):
- **Resumen de la sede** (`GET /comisiones/csv?desde=…&hasta=…`, botón «Descargar CSV» junto a «Por profesional»): por profesional, servicios realizados y cobrados, base, a pagar, pendiente, bonificados y sin comisión. Mismo alcance que la pantalla.
- **Liquidación** (`GET /comisiones/liquidaciones/{id}/csv`, botón junto a «Imprimir»): una fila por servicio y por ajuste, con base, porcentaje e importe, y una fila final con el total y el estado. La descarga quien ve la liquidación, también la propia profesional.

La delegación del rol Profesional quedó hecha el 2026-12-07 (ver «Permisos › Acceso a Mis comisiones»). Reportes (doc 30) sigue mostrando la base comisionable, que sirve de control; lo que se paga está acá.

## Preguntas abiertas

- ¿Una venta con descuento manual grande cambia algo? Hoy no: la base es siempre el precio en efectivo de lista.
- ~~¿Los bonificados le descuentan algo a la profesional del trabajo original?~~ No (2026-12-22): cobra quien lo hizo y del original solo se registra quién fue.

## Packs · 2026-12-31

Las sesiones y la venta de un pack pagan los porcentajes cargados en el pack, no las reglas de cada persona (doc 69).

# Comisiones de las profesionales · 2026-12-01

Etapa 1 de L01 (D10). Sale de un pedido del usuario el 2026-12-01: en varios servicios la profesional va a comisión con el local; si el servicio sale 100, ella se lleva 30, siempre sobre el precio en efectivo. Muchos servicios se bonifican a la clienta (casi siempre, trabajos mal hechos por otra profesional que se rehacen): por esos no cobra nada. Las profesionales tienen que ver cuántos servicios hicieron y cuánto van a cobrar.

## Lo que definió el usuario (2026-12-01)

| Tema | Respuesta |
|---|---|
| Qué va a comisión | La combinación profesional + servicio (o categoría). El porcentaje es configurable y arranca en 30 % |
| Base | Siempre el precio en efectivo del servicio, aunque la clienta pague con tarjeta o con descuento |
| Bonificados | Se marcan al cobrar con un botón «Bonificado», motivo y (opcional) la profesional del trabajo original. No pagan comisión |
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
- Se guardan igual la base y el porcentaje, para saber qué se dejó de cobrar, pero la comisión es 0.

### Cálculo

Comisión = `precioEfectivo × comisionPct`, al centavo, mitad hacia arriba. Estado de cada servicio:

| Estado | Cuándo | Suma |
|---|---|---|
| Cobrado (`A_COBRAR`) | Va a comisión y la venta está cobrada por completo | Sí |
| Pendiente de cobro | Va a comisión pero la clienta todavía debe parte | Se muestra aparte; suma cuando se complete |
| Bonificado | Marcado al cobrar | No |
| Sin comisión | Sin regla al vender, o venta anterior a esta etapa | No |

Período: por la **fecha de la venta** (el día en que se hizo el servicio), ambas fechas incluidas, hasta 93 días. Las ventas anuladas no cuentan. Esto es distinto de la base comisionable de Reportes (doc 30), que va por la fecha en que la venta quedó cobrada completa: para la profesional, lo natural es «lo que hice esta semana».

## Pantallas

- **Comisiones** (menú, administración): resumen de la sede elegida arriba con atajos de período (esta semana, esta quincena, este mes, mes anterior u otras fechas). Muestra el total a pagar, lo pendiente y los bonificados, y una tabla por profesional. Marca a quien no tiene reglas y a quien no tiene usuario.
- **Comisiones › profesional**: lo mismo que ve ella, con el vínculo a cada venta y «Configurar comisiones».
- **Mis comisiones** (la profesional con su usuario): «Vas a cobrar $…», servicios realizados, pendiente, bonificados y el detalle por día, con el porcentaje y la base de cada servicio. Pensada para el celular. No abre las ventas: ve el nombre de la clienta con la inicial del apellido.
- **Profesionales › (profesional) › Comisiones**: reglas (agregar, editar el porcentaje, quitar) y el acceso a «Mis comisiones». Con su email se crea el usuario con el rol Profesional (o se le suma ese rol si ya está en la organización) y se vincula a su ficha. Después se le genera la invitación desde su usuario para que elija la contraseña.
- **Cobrar turno**: cada servicio de la comanda tiene «Bonificado». Al marcarlo aparecen el motivo y «Trabajo original de…», y el precio queda tachado.
- **Detalle de la venta**: el servicio bonificado lleva la etiqueta, el motivo y quién hizo el trabajo original.

## Permisos

Tabla propia (`PermisoComision`), como reportes:

| Rol | Permisos |
|---|---|
| Master, franquiciado, administración de sede | `comision:leer` y `comision:configurar`, en las sedes de su alcance (ven solo las ventas de esas sedes) |
| Profesional | `comision:propia`: solo las suyas, en todas las sedes, por la ficha vinculada a su usuario |
| Recepción | Nada: marca los bonificados al cobrar, pero no ve comisiones |

Dar el acceso a una profesional sigue la regla de delegación de roles: hoy **solo el master** concede el rol Profesional (`puedeOtorgar`). La administración de sede ve el formulario, pero el sistema le responde que lo haga el master.

## Pruebas

- Dominio (`tests/comisiones.test.ts`): porcentajes, regla aplicable, el ejemplo 100 → 30, estados, resumen, motivo, período, atajos y permisos.
- Integración (`tests/comisiones.test.ts`): reglas y permisos, congelado del precio en efectivo (lista −10 % con redondeo, y precio fijo en efectivo), bonificado con su validación, pendiente que pasa a cobrado al completar el saldo, regla que cambia sin tocar lo vendido, anulación, resumen de sede, la profesional con usuario que ve solo lo suyo y las restricciones de la base.
- Verificado en el navegador con la demo: resumen de sede, detalle, cobro con bonificado (también el error sin motivo), reglas desde la ficha y «Mis comisiones» como profesional, en escritorio y en celular.

## Etapa 2 (pendiente)

- **Cierre y pago:** cerrar el período (liquidación), congelar el total y marcar pagado. Las anulaciones posteriores al cierre entran como ajuste en el período siguiente (doc 02).
- **Delegación del rol Profesional:** que el franquiciado o la administración de sede puedan dar acceso a las profesionales de sus sedes (ahora que existe `ProfesionalSede`).
- **CSV** del resumen y del detalle, como en Reportes.
- Reportes (doc 30) sigue mostrando la base comisionable sin porcentaje. Se puede reemplazar por el total de esta pantalla.

## Preguntas abiertas

- ¿Una venta con descuento manual grande cambia algo? Hoy no: la base es siempre el precio en efectivo de lista.
- ¿Los bonificados le descuentan algo a la profesional del trabajo original? Hoy solo se registra quién fue.

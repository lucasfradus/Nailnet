# Liquidación de sueldos semanal · 2026-12-28

Pedido del usuario después de la reunión del 2026-12-28: pagar por semana, garantizar un mínimo mientras se arma la clientela y pagar por hora a las masajistas. Decisión D37. Continúa los docs 33, 42 y 60. Migraciones `202701080010_sueldos_semanales_tipos` y `202701080020_sueldos_semanales`.

La sección «Comisiones» pasa a llamarse **Liquidación de sueldos**. No cambian las rutas (`/comisiones`), las tablas ni la categoría del gasto. «Mis comisiones», del staff, queda igual.

## Modalidades

Se cargan por persona y sede, con fecha de inicio. Los importes se escriben en pantalla: no hay ninguno en el código.

| Modalidad | Paga | Para quién se pensó |
|---|---|---|
| `COMISION` | Comisión | Lo de siempre |
| `MINIMO_SEMANAL` | Lo mayor entre las comisiones de la semana y el mínimo | Manos y pies |
| `HORA_COMISION` | Horas en el local, más comisión | Masajistas |
| `HORA` | Horas en el local | Limpieza |
| `SUELDO_SEMANAL` | Importe fijo por semana | Administración |
| `SUELDO`, `SUELDO_COMISION` | Sueldo del mes por días, sin o con comisión | Como antes |

## Mínimo garantizado

- **Reemplaza, no suma.** Comisiones por $350.000 con mínimo de $400.000 pagan $400.000. Comisiones por $450.000 pagan $450.000.
- Se mira **semana por semana**, de lunes a domingo, aunque la liquidación tome varias.
- Las comisiones van en sus líneas y la línea `MINIMO` lleva solo la diferencia. Su texto guarda las dos cuentas y cuál se pagó, y así llega al recibo.
- Si una semana se liquida en partes, cada parte descuenta el mínimo ya pagado. La línea puede quedar en 0 o en negativo.
- Si entra después una comisión de una semana ya liquidada, se compara con el mínimo congelado de esa semana.
- **[SUPUESTO] Horas no trabajadas:** el mínimo baja en proporción a la jornada que faltó. Sin jornada cargada se usan los días sobre siete. Los feriados y cierres de la sede recortan la jornada.
- Tiene fecha de fin opcional. Después de esa fecha, la persona cobra comisión.

## Horas y tolerancia

- La tolerancia es en minutos, opcional, y se carga con la modalidad (por hora, hora + comisión y mínimo garantizado). Máximo 240.
- **[SUPUESTO] Es por día.** Si llega tarde hasta ese límite, se cuenta desde el inicio de su jornada. Si lo supera, se descuenta toda la demora.
- El almuerzo se paga: se cuenta de la entrada a la salida. Si recepción marca una salida para almorzar y otra entrada, ese hueco no se paga.
- Un marcado equivocado se corrige con el ajuste manual de la liquidación.

## Sueldo semanal

Una semana completa paga el importe entero. Una semana cortada paga los días sobre siete.

## Configuración de la sede

La cambia el dueño en **Liquidación de sueldos › Cuándo se liquida**.

- **Cada cuánto** (`liquidacionFrecuencia`): semanal, por defecto, o mensual. Define el período que propone «Liquidar»; las fechas siguen siendo libres.
- **Arranque** (`liquidacionDesde`): no se liquida nada anterior, y el saldo a cobrar tampoco lo cuenta. Evita pagar dos veces lo que se pagó a mano y se cargó como gasto. Vacío, no limita.

## Quién hace qué

| | Administración de sede | Franquiciado | Master |
|---|---|---|---|
| Cargar | Sí | Sí | Sí |
| Aprobar o rechazar | No | Sí | Sí |
| Pagar una aprobada | **Sí (nuevo)** | Sí | Sí |
| Modalidades y configuración | Las ve | Las cambia | Las cambia |

**Historial de valores:** cada modalidad cargada queda, con quién y cuándo. **[SUPUESTO]** lo ven administración, franquiciado y master. El staff no lo ve.

## Legajo

Se agrega **Banco** (`LegajoStaff.banco`, opcional, hasta 60 caracteres). El CBU, CVU o alias sigue en `cuenta`.

## Pendiente

- Confirmar con el usuario los tres [SUPUESTO].
- Definir la fecha de arranque de Distrito 57 y cargar los valores de cada persona.
- Pagar una liquidación en partes o desde otra caja: PR de cajas.

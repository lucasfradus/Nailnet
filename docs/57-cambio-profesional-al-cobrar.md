# Quién hizo el servicio, al cobrar · 2026-12-23

Pedido de Lucas del 2026-12-23: a veces, al cerrar la venta, un servicio ya hecho queda a nombre de otra persona del staff, que termina cobrando una comisión que no le corresponde. Hay que evitarlo y que cada cambio deje rastro.

## Etapa 1 · Prevenir al cobrar

Sin migración. La comisión sigue yendo a quien figura en la línea de la comanda (doc 33).

- **Aviso y motivo.** Si en una línea del turno se elige a alguien distinto de quien figura en él, la línea muestra «Turno: Ana → Cobra la comisión: Bea», pide el motivo (de 3 a 200 caracteres, con sugerencias) y ofrece volver a la persona del turno. El repositorio lo exige aunque además se haya cambiado el servicio.
- **Quién hace el servicio.** El selector separa a quienes lo tienen habilitado (`ProfesionalServicio`) del resto. Elegir a otra persona se puede, con un aviso: el servicio ya está hecho y trabarlo impediría cobrar.
- **Auditoría.** `venta.registrar` suma, solo si hay diferencias con el turno:
  - `cambiosProfesional`: servicio, de quién, a quién y motivo;
  - `serviciosAgregados` y `serviciosQuitados`: sin esto, quitar la línea y agregarla a otro nombre no dejaría rastro. No piden motivo.
- **Cambiar el precio** de una venta la rehace (doc 32): se conserva a quien lo hizo y el motivo apunta a la venta reemplazada, donde está el original.

**Lo que no cubre:** si otra persona siguió la atención y nadie tocó «Pasar» (doc 31), el turno ya llega mal al cobro y no hay diferencia que avisar. Eso se arregla con la etapa 2.

## Etapa 2 · Corregir una venta ya cobrada

Definido con Lucas el 2026-12-23: **la hace y la gestiona la administración** (`comision:configurar` en la sede: administración de sede, franquiciado y master), sin pedido de recepción ni aprobación aparte. El dueño sigue aprobando cada liquidación (doc 42).

Migración `202701040010_correccion_profesional`.

- **La venta no se edita.** Cada corrección es un registro en `CorreccionProfesional` (de quién, a quién, porcentaje, motivo, quién la hizo), numerado por servicio. La última es la vigente. No se reescribe ni se borra: para deshacerla se corrige otra vez. No toca cobros, caja ni factura.
- **A quién le corresponde:** a la persona de la corrección vigente o, si no hay, a la de la venta. Está en un solo lugar, `asignacion-venta.ts`; lo usan comisiones, liquidaciones, reportes y el cambio de precio.
- **Porcentaje:** el que tiene hoy la persona para ese servicio, porque las reglas no guardan historia. Si vuelve a quien figuraba al cobrar, el que congeló la venta. La base es siempre la de la venta. Sin regla, no va a comisión y se avisa.
- **Lo ya liquidado:** cada línea guarda con qué asignación se liquidó (`LineaLiquidacion.correccionId`; null, la de la venta). Una comisión cuya asignación fue reemplazada se descuenta con un `AJUSTE` en la próxima liquidación; a la otra persona le entra como `COMISION`, aunque la venta sea anterior al período. El índice «una sola vez» pasó a ser por asignación, así soporta ida y vuelta.
- **En una liquidación sin pagar** se puede corregir igual: si el dueño la rechaza, no hay nada que descontar.
- **A quién se puede elegir:** a quien tenga vínculo con la sede, aunque ya esté inactivo.
- **Simultaneidad:** la venta se bloquea, y comparte el lock por persona y sede con la carga de liquidaciones. Si alguien ya corrigió el servicio, la segunda corrección se rechaza.
- **Venta anulada:** no se corrige; no paga a nadie.

### Trazabilidad

- **En la venta:** «Quién hizo cada servicio», con cada corrección, su motivo, quién y cuándo. La ve quien ve la venta; corregir, solo la administración.
- **Comisiones de la sede:** «Cambios de quién hizo el servicio», por fecha del cambio y con el total por usuario. Junta las correcciones y lo que la etapa 1 deja en la auditoría al cobrar, incluido quitar un servicio y agregarlo a otro nombre, que no pide motivo.
- **Mis comisiones:** «Servicios corregidos», para quien lo ganó y para quien lo perdió, con el motivo. También por el conector MCP (`mis_comisiones`).
- **Liquidación, su vista previa y su CSV:** cada línea dice de quién era o quién lo hizo.
- **Auditoría:** `venta.corregirProfesional`.

**Lo que no cambia:** la descripción de la venta («Semipermanente · Bea Ruiz») es una foto que usan el recibo y la factura. En las pantallas se agrega «lo hizo Ana»; el recibo sigue mostrando a quien figuraba al cobrar.

## Pruebas

- `packages/database/tests/correcciones-profesional.test.ts`: permisos (recepción, staff, otra organización), motivo, venta intacta, sin liquidar, pagada, en una liquidación sin pagar y rechazada, ida y vuelta, anulación y cambio de precio posteriores, simultaneidad con otra corrección y con una carga, protección de la base, y las vistas de la sede, del staff y del conector.
- `packages/database/tests/comisiones.test.ts` (etapa 1): motivo obligatorio (también cambiando el servicio), auditoría del cambio, de lo agregado y de lo quitado, venta sin diferencias, venta rehecha por cambio de precio y servicios habilitados por persona. Dominio: validación del motivo.

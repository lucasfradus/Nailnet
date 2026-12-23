# Quién hizo el servicio, al cobrar · 2026-12-23

Pedido de Lucas del 2026-12-23: a veces, al cerrar la venta, un servicio ya hecho queda a nombre de otra persona del staff, que termina cobrando una comisión que no le corresponde. Hay que evitarlo y que cada cambio deje rastro.

## Etapa 1 · Prevenir al cobrar (esta)

Sin migración. La comisión sigue yendo a quien figura en la línea de la comanda (doc 33).

- **Aviso y motivo.** Si en una línea del turno se elige a alguien distinto de quien figura en él, la línea muestra «Turno: Ana → Cobra la comisión: Bea», pide el motivo (de 3 a 200 caracteres, con sugerencias) y ofrece volver a la persona del turno. El repositorio lo exige aunque además se haya cambiado el servicio.
- **Quién hace el servicio.** El selector separa a quienes lo tienen habilitado (`ProfesionalServicio`) del resto. Elegir a otra persona se puede, con un aviso: el servicio ya está hecho y trabarlo impediría cobrar.
- **Auditoría.** `venta.registrar` suma, solo si hay diferencias con el turno:
  - `cambiosProfesional`: servicio, de quién, a quién y motivo;
  - `serviciosAgregados` y `serviciosQuitados`: sin esto, quitar la línea y agregarla a otro nombre no dejaría rastro. No piden motivo.
- **Cambiar el precio** de una venta la rehace (doc 32): se conserva a quien lo hizo y el motivo apunta a la venta reemplazada, donde está el original.

**Lo que no cubre:** si otra persona siguió la atención y nadie tocó «Pasar» (doc 31), el turno ya llega mal al cobro y no hay diferencia que avisar. Eso se arregla con la etapa 2.

## Etapa 2 · Corregir una venta ya cobrada (pendiente)

Definido con Lucas el 2026-12-23: **la hace y la gestiona la administración**, sin pedido de recepción ni aprobación aparte. El dueño sigue aprobando cada liquidación (doc 42).

- Corregir quién hizo un servicio sin anular la venta: no toca cobros, caja ni factura. Motivo obligatorio y la venta original no se edita.
- Si la comisión ya se liquidó, se descuenta a una persona y se suma a la otra en la próxima liquidación. Hoy un índice admite una sola comisión vigente por servicio: hay que cambiarlo.
- Las dos personas ven la corrección en «Mis comisiones», y quien aprueba la ve en la liquidación.

## Pruebas

`packages/database/tests/comisiones.test.ts`: motivo obligatorio (también cambiando el servicio), auditoría del cambio, de lo agregado y de lo quitado, venta sin diferencias, venta rehecha por cambio de precio y servicios habilitados por persona. Dominio: validación del motivo.

# Cancelar desde el email y saldo a favor · 2026-12-29

Pedido de la reunión del 2026-12-28 (decisión D44, cierra D5). Migración `202701140010_cancelar_desde_mail`.

## El enlace

Los emails de confirmación y de reprogramación llevan el botón **Cancelar turno**, a `PORTAL_ORIGIN/cancelar#<secreto>`.

- **Abrirlo no cancela.** La página muestra el turno y pide confirmar. Los correos abren enlaces solos para revisarlos: por eso el `GET` solo lee y cancela el `POST`.
- **Es de un solo turno.** El secreto es el id de la reserva firmado (HMAC con el llavero `NAILNET_CLAVES_CIFRADO`). No se guarda en la base. Sale igual en cada reintento del email, así Resend no lo rechaza por contenido distinto. Al rotar la clave, los enviados siguen sirviendo mientras la anterior quede en el llavero.
- **Vence al empezar el turno.** Después, o si está mal copiado, responde 404 y la página dice «Este enlace ya no sirve».
- **No viaja al servidor en la dirección.** Va en el hash. El portal lo saca antes de cargar Sentry, el pixel y la atribución, y lo guarda solo en esa pestaña.
- **No pide sesión y no muestra datos de la clienta.** Solo servicio, profesional, horario, sede y seña.
- **Turno reprogramado:** el enlace viejo avisa que el turno cambió y no cancela el nuevo.
- Tocar dos veces «Sí, cancelar» no falla ni acredita dos veces.

| Endpoint | Qué hace | Respuestas |
|---|---|---|
| `GET /api/public/v1/turnos/cancelacion` | Muestra el turno (`Authorization: Bearer <secreto>`) | 200, 404 |
| `POST /api/public/v1/turnos/cancelacion` | Lo cancela | 200, 404, 422 fuera de plazo |

## Plazo

`ConfiguracionOrganizacion.cancelacionOnlineMinutos`, de 0 a 10080; vacío = **30**. Vale para el email y para «Mis turnos». A 30 minutos exactos se puede; a 29, no. Fuera de plazo se ofrece el WhatsApp de la sede.

La migración copia lo que estaba en horas (`cancelacionOnlineHoras` × 60). La columna vieja queda, sin uso, porque la versión anterior sigue viva durante el deploy. **Si la organización tenía 24 h cargadas, queda en 1440 minutos: hay que cambiarlo en Sedes.**

## Saldo a favor

Al cancelar, la seña aprobada queda como saldo de la clienta **en esa sede**. Vale igual si cancela recepción **[SUPUESTO]**. Si falta sin avisar, no genera saldo **[SUPUESTO]**.

`MovimientoSaldoFavor` es de solo inserción. El saldo es la suma:

| Tipo | Cuándo | Signo |
|---|---|---|
| `ACREDITACION` | Se cancela un turno con seña. Una por pago | + |
| `USO` | Se aplica al cobrar un turno | − |
| `DEVOLUCION_USO` | Se anula la venta | + |
| `RETIRO` | Mercado Pago informa que se devolvió la seña | − |

- **Se usa al cobrar un turno** de la clienta. Viene marcado y se puede destildar. Va después de la seña del turno, de la más vieja a la más nueva y hasta cubrir el total; lo que sobra queda.
- **No es un ingreso nuevo.** `Venta.saldoAFavor` no es un cobro ni entra en la caja, como el anticipo (doc 27).
- **Facturación:** la seña ya facturada no se factura otra vez cuando se usa.
- **Cambiar el precio** de una venta conserva el saldo usado.
- **Una sola vez:** la base bloquea la acreditación al usarla, no deja pasarse, no permite usar como anticipo una seña ya acreditada y exige que la venta coincida con sus movimientos.
- **Dónde se ve:** ficha de la clienta, con movimientos y solo de las sedes que puede ver el usuario; «Mis turnos»; cobro, venta, recibo y ventas del día.

### Devolver la plata

Se hace desde Mercado Pago, como antes. Al informarlo, el saldo baja solo. Si ya se había usado, aparece la incidencia **Seña devuelta y ya usada como saldo** (`PAGO_DEVUELTO_SALDO_USADO`).

## Límites

- No se usa en ventas de productos sueltos ni de gift cards.
- Un turno sin ficha no puede tener saldo: la seña queda como incidencia «Seña sin turno».
- Un pago que se acredita **después** de cancelar sigue siendo «Pago a devolver».
- No vence y no pasa de una sede a otra.
- No hay carga manual de saldo.
- Producción no tenía ninguna seña de turno registrada: no se migran cancelaciones viejas.

## Despliegue

El worker necesita **`PORTAL_ORIGIN`** (el mismo valor que el backoffice). Sin ella los emails salen sin el botón y el worker lo avisa al arrancar.

## Pruebas

- Dominio: `cancelacion.test.ts` (firma, rotación, plazo, reparto del saldo).
- Integración: `cancelar-mail.test.ts`. Abrir no cancela, 30 sí y 29 no, horario libre, saldo una sola vez también con dos cobros a la vez, anulación, reembolso, emails, facturación y controles de la base.
- Portal: `enlace-cancelar.test.ts`.
- Navegador, con base local: enlace dentro y fuera de plazo e inválido, recarga, cobro con saldo, recibo, anulación, ficha y configuración.

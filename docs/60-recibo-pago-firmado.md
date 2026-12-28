# Recibo de pago firmado · 2026-12-26

Pedido del usuario: reemplazar el recibo en papel de los pagos semanales al staff. Se apoya en la liquidación (docs 33 y 42): no cambian el cálculo ni el circuito cargar → aprobar → pagar. Decisión D35. Migración `202701060010_recibos_staff`.

Es un comprobante interno: **no es un recibo de sueldo**, y la pantalla y la hoja impresa lo dicen.

## Circuito

1. El dueño o, desde el 2026-12-28, la administración marca **pagada** una liquidación. En la misma transacción se genera su recibo, **Sin firmar**. Si algo falla, no queda ni el pago ni el recibo.
2. La persona lo ve en el **Inicio** y en **Mis comisiones**, lo abre y lo firma con el dedo.
3. Si algo no está bien, avisa **No lo recibí** o **El monto no coincide**, con un comentario (3 a 500 caracteres). Lo ven la administración de la sede y el dueño, en su Inicio y en el recibo. Puede avisar más de una vez, y después firmar: el aviso queda en el historial.
4. Si no tiene usuario, la administración imprime el recibo (sale con el lugar para firma, aclaración, DNI y fecha) y, cuando vuelve firmado, lo marca **Firmado en papel**, con una foto opcional.

| Estado | Cuándo |
|---|---|
| Sin firmar | Recién generado |
| Con aviso | Sin firmar y con al menos un aviso |
| Firmado | Lo firmó la persona desde su acceso |
| Firmado en papel | Lo acreditó la administración: queda quién, cuándo y la foto si la cargó |

No firmar no bloquea nada: ni el uso del sistema ni el próximo pago. Las liquidaciones pagadas antes de este cambio no tienen recibo y no piden firma. Con un total de $0, cubierto entero por adelantos, también hay recibo y lo aclara.

## Qué se guarda

- **El contenido, congelado al pagar** (`ReciboStaff.contenido`): organización, sede, nombre, período, detalle, adelantos descontados, total, medio y fecha de pago. Si después cambia el nombre de la persona o de la sede, el recibo sigue igual. Los servicios van resumidos, sin nombres de clientas.
- **El DNI** se muestra del legajo mientras no está firmado, y se copia al firmar. La pantalla manda el DNI que mostró: si cambió mientras la persona leía, no la deja firmar y le pide recargar.
- **La firma** (`ReciboStaffFirma`), una por recibo: el trazo en PNG, fecha y hora, usuario, IP y navegador; o, en papel, quién la acreditó y la foto (sin metadatos, en WebP).
- **Los avisos** (`ReciboStaffObservacion`).
- Las tres tablas son de **solo inserción**: unos triggers rechazan editar y borrar. Unos `CHECK` exigen que cada firma tenga la forma de su tipo.
- **Auditoría:** `recibo.staff.firmar`, `.observar` (sin el comentario) y `.acreditar_papel`.

## Permisos

| | La persona | Administración de la sede y dueño | Resto |
|---|---|---|---|
| Ver e imprimir | El suyo | Los de sus sedes | No (404) |
| Firmar y avisar | Sí | No | No |
| Marcar «Firmado en papel» | No | Sí, si la persona no tiene usuario | No |

- «Administración» es quien tiene `comision:configurar` en la sede, los mismos que ven sus liquidaciones. Todo se valida en el servidor (`packages/database/src/recibos-staff.ts`).
- La persona es quien tiene su usuario vinculado a la ficha, sin importar el rol: la administración que cobra sueldo también firma el suyo.
- El DNI del legajo no lo ve el staff en ningún otro lado (doc 56). Acá cada persona ve solo el propio.
- La foto sale por `/api/recibos/[id]/foto`, con los mismos permisos y sin caché.

## Pantallas

- `/recibos/[id]`: el recibo, con la firma, los avisos, la acreditación y **Imprimir**. Pensado para el celular.
- `/comisiones/recibos`: los de la sede elegida. Abre en **Sin firmar**, con la cantidad; **Todos** muestra los últimos 200. Se llega con el botón **Recibos** de Comisiones.
- **Inicio:** «Tenés un recibo para firmar» y, para la administración y el dueño, «Recibos con un aviso del staff».
- La lista y el detalle de liquidaciones muestran el estado del recibo y lo enlazan.
- El recuadro de firma pasó a `components/lienzo-firma.tsx` y lo usan el consentimiento y el recibo.

## Límites

- **Firmado en papel no se deshace.** La pantalla pide confirmar antes.
- Una liquidación pagada no se corrige: si el pago estuvo mal, se anula su gasto y la diferencia va en la próxima (doc 33). Anular el gasto **no anula el recibo**.
- Nadie acredita su propio recibo, pero sin usuario vinculado solo se detecta por el email del legajo. Quién lo acreditó queda siempre a la vista.
- No se manda ningún email ni WhatsApp: la persona se entera al entrar.

## Recibo de uniforme

`ReciboStaff` tiene un `tipo` y un `CHECK` que ata cada tipo a su origen. Desde el 2026-12-26 también cada entrega de uniforme genera su recibo, con la misma firma y el mismo «Firmado en papel»; cambian los avisos, el permiso y el estado **Anulado** (61-uniformes-staff.md).

## Verificación

- `npm run test:domain` (`recibos-staff.test.ts`): contenido, estados y avisos.
- `npm run test:database` (`recibos-staff.test.ts`): se genera al pagar y no antes; quién lo ve; quién firma y quién acredita; DNI cambiado y doble envío; foto sin metadatos; $0 por adelantos; liquidaciones viejas; membresía de baja; triggers y `CHECK`.
- **Navegador:** en ancho de celular, la persona avisa y después firma; el dueño ve el aviso y paga otra liquidación; la administración ve los que faltan, imprime y acredita en papel con foto. Otro recibo, su foto y la lista de la sede le dan 404 al staff. También se firmó el consentimiento con el recuadro compartido. La hoja se revisó con los estilos de impresión, no en una impresora.

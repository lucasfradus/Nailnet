# Productos por sede y auditoría del stock · 2026-12-14

Implementa D25. Sale de un pedido del usuario del 2026-12-14: el administrador de cada sede tiene que poder cargar y modificar el stock de su sede y registrar las compras que lo cargan. Todo cambio tiene que quedar en el audit log. Migración `202612170010_producto_por_sede`.

## Lo que ya podía hacer el admin de sede

Desde O03 (doc 26) el admin de sede ya tenía `stock:leer`, `stock:consumir` y `stock:gestionar` en su sede: compras, consumos, ajustes por conteo, reversos y precio de venta. Le faltaba **dar de alta y editar productos**, que eran globales y solo los definía el master (`producto:administrar`).

## Productos propios de la sede

Mismo patrón que los servicios propios (D23, doc 37). El usuario lo eligió el 2026-12-14 en lugar de darle al admin los productos globales.

- `Producto.sedeId` es opcional. **Null es un producto global** (como todos los de antes) y **con valor es un producto propio de esa sede**: solo existe ahí.
- Permiso nuevo `producto:sede` para master, franquiciado y admin de sede, siempre junto con `cubreSede`. Los globales siguen con `producto:administrar` (solo master).
- `guardarProducto` acepta `sedeId` en el alta: sin `sedeId` exige `producto:administrar`, y con `sedeId` exige `producto:sede` sobre esa sede, que tiene que estar activa. En la edición el permiso sale del alcance del producto, que no cambia nunca.
- **Nombre y código únicos entre lo que ve cada sede.** Un propio no repite el nombre ni el código de un global ni de otro propio de su sede. Un global no repite el de ningún propio, y el mensaje dice en qué sede está. Dos sedes sí pueden tener propios con el mismo nombre. Hay validación en el código y, de respaldo, índices parciales más el trigger `producto_alcance`.
- **Aislamiento.** Stock, ficha, compras, consumos, ajustes, precio y cobro muestran y aceptan los globales más los propios de la sede. Un propio de otra sede es acceso denegado. De respaldo, el trigger `producto_en_su_sede` impide precio, saldo o movimientos de un propio en otra sede.
- **Uniformes** (desde el 2026-12-26, 61-uniformes-staff.md): son productos globales fijos. No los edita nadie, ni el master.
- **Transferencias.** Un propio no se transfiere: en la otra sede no existe. El panel oculta la opción y el repositorio la rechaza.

| Acción | Master | Franquiciado | Admin de sede | Recepción |
|---|---|---|---|---|
| Productos globales: crear o editar | ✓ | — | — | — |
| Productos propios de la sede: crear, editar, desactivar | ✓ | sus sedes | su sede | — |
| Compras, ajustes, reversos (`stock:gestionar`) | ✓ | sus sedes | su sede | — |
| Consumo interno (`stock:consumir`) | ✓ | sus sedes | su sede | sus sedes |
| Precio de venta en la sede (`catalogo:precios`) | ✓ | sus sedes | su sede | — |

## Auditoría

Antes solo quedaban en `AuditLog` el alta y la edición de productos, los precios, las compras y los reversos. Los consumos, ajustes y transferencias quedaban registrados en `MovimientoStock`, pero no en la auditoría. Ahora quedan todos:

| Acción | Entidad | Datos |
|---|---|---|
| `stock.producto.crear` / `.editar` | Producto | nombre, código, unidad, vendible, activo, `sedeId` (null = global) |
| `stock.precio` | Producto | sede, precio |
| `stock.compra` | Compra | sede, proveedor, total, cantidad de ítems |
| `stock.consumo` | Sede | motivo, ítems (producto y cantidad) |
| `stock.ajuste` | Producto | sede, saldo anterior, contado, diferencia, motivo |
| `stock.transferencia` | Sede de origen | `transferenciaId`, destino, motivo, ítems |
| `stock.reverso` | MovimientoStock revertido | motivo, sede, producto, tipo y cantidad del reverso |

Los egresos por venta y su reposición al anular quedan en la auditoría de la venta (doc 27).

## Pantallas

- **Configuración → Productos y Stock.** «+ Nuevo producto» aparece también para franquiciado y admin de sede. El master elige «Solo {sede}» o «Todas las sedes». El admin y el franquiciado crean solo para la sede elegida arriba. Los propios se marcan «propio de {sede}», y «Editar» aparece solo en los productos que el usuario puede editar.
- **Ficha del producto.** «Editar producto (solo {sede})» en los propios. Sin «Transferir a otra sede» en los propios.

## Tests

- `packages/database/tests/producto-sede.test.ts`: alcances, nombres y códigos, edición, aislamiento por sede, triggers y auditoría de compra, consumo, ajuste, transferencia, reverso y precio.
- `packages/domain/tests/stock.test.ts`: el permiso `producto:sede` por rol.

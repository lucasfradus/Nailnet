# Uniformes del staff y stock por talle · 2026-12-26

Pedido del usuario: saber qué uniforme tiene cada persona, desde cuándo, y qué hay que comprar. Decisión D36. Se apoya en el Stock (doc 26) y en el recibo firmado (doc 60). Migraciones `202701070010_uniformes_tipos` y `202701070020_uniformes`.

Desde el 2026-12-28 (D40) las prendas y sus talles **se editan desde el panel**. Migración `202701100010_prendas_y_talles`. Arranca con **Chaqueta** y **Pantalón** del **40 al 52** (2 de cada una por juego) y **Chomba**, sin talles y fuera del juego hasta que se completen. Cada prenda va con su talle: una persona puede usar chaqueta 42 y pantalón 44.

## Talles: cada prenda y talle es un producto

El Stock no maneja talles. En lugar de agregárselos, cada combinación de prenda y talle es un producto global: «Chaqueta 42», «Pantalón 44».

- Compras, ajustes, transferencias, reversos y saldo nunca negativo son los de siempre, sin código nuevo.
- `Producto.prendaId` y `Producto.talle` dicen cuál es cada uno. Van los dos o ninguno, hay uno por combinación y no cambian (trigger). Es siempre global, en unidades y no se vende (`CHECK`).
- Los crea la migración y, en una organización nueva, la función `asegurar_prendas_uniforme` la primera vez que hacen falta. Si el nombre ya lo usa otro producto, se llama «Chaqueta 42 (uniforme)».
- No se editan desde Productos ni salen por venta o consumo interno. Van en unidades enteras. Lo valida el repositorio y lo respalda un trigger.

## Prendas y talles (D40)

`Prenda` guarda el nombre y cuántas lleva un juego (0 = no se propone). Las edita **solo el master** (`producto:administrar`): valen para todas las sedes. Auditoría: `uniforme.prenda.crear` y `uniforme.prenda.editar`.

- **Talles:** hasta 10 letras o números. Se cargan varios juntos, separados por coma. Se ordenan solos: primero las letras, después los números.
- **Dejar de usar un talle** desactiva su producto: no se compra ni se entrega. Nada se borra. Quien lo tiene lo conserva y lo puede devolver; si vuelve al stock, se ve en Uniformes mientras quede alguno. No se puede dejar de usar con stock en alguna sede.
- **Volver a usarlo** es marcarlo, o escribirlo de nuevo: es el mismo producto con su historial.
- **Dejar de usar una prenda** es desmarcar todos sus talles.
- **Renombrar** cambia los productos y lo que se ve en el historial. Los recibos hechos no cambian.
- Dos prendas no pueden llamarse igual, aunque cambien las mayúsculas o los acentos.

**Lo cargado antes:** el ambo pasó a ser la chaqueta, con su stock y sus entregas. Los talles XS a XXL quedaron sin uso, salvo los que tenían stock. Los recibos anteriores siguen diciendo «Ambo M».

**Pendiente:** la migración es aditiva, porque la versión anterior sigue atendiendo mientras corre. Las columnas viejas `Producto.prenda` y `Producto.talle` y sus dos tipos quedaron en la base sin uso, y se pueden borrar en una migración posterior.

## Circuito

| Acción | Stock | Reglas |
|---|---|---|
| **Entrega** | Descuenta (`UNIFORME_ENTREGA`) | Persona activa que trabaja en esa sede, tenga o no usuario. Fecha no futura. Propone un juego con los últimos talles; las cantidades se cambian. Si falta stock de una prenda, no se entrega nada |
| **Lo que ya tiene** (entrega anterior) | No lo toca | Igual, con su fecha real |
| **Devolución al stock** | Suma (`UNIFORME_DEVOLUCION`) | A la sede que la entregó |
| **Devolución que se descarta** | No lo toca | |
| **Rotura o pérdida** | No lo toca | Motivo obligatorio |
| **Anular una entrega** | Devuelve lo que había salido (`REVERSO`) | Motivo obligatorio. Solo si no tiene devoluciones, roturas ni pérdidas |

- La entrega, su egreso y su recibo van en la misma transacción.
- Una persona inactiva no recibe, pero puede devolver.
- Lo que tiene hoy es lo entregado y no anulado, menos las bajas.
- **Doble envío:** la pantalla manda el id de la entrega. Repetirlo no entrega dos veces.

## Recibo

Cada entrega, también la anterior, genera un recibo con el circuito del doc 60: firma desde el celular, aviso, o **Firmado en papel** para quien no tiene usuario. Cambia lo siguiente:

- Dice la sede, la fecha, las prendas con su talle y cantidad, y la nota.
- Los avisos son **No lo recibí** y **Las prendas no coinciden**.
- Lo administra quien administra la ficha (`profesional:administrar`), no quien ve las liquidaciones.
- Al anular la entrega queda **Anulado**, aunque ya estuviera firmado: no pide firma ni recibe avisos.

## Qué se guarda

`EntregaUniforme`, `EntregaUniformeItem`, `BajaUniforme` y `AnulacionEntregaUniforme`, todas de **solo inserción**. Unos triggers impiden dar de baja más de lo entregado, dar de baja algo anulado y anular una entrega con bajas. Cada movimiento de stock apunta a la entrega o a la devolución que lo originó. Auditoría: `uniforme.entregar`, `uniforme.baja` y `uniforme.anular`.

## Permisos

| | La persona | Quien administra la ficha en la sede | Recepción y resto |
|---|---|---|---|
| Ver lo que tiene y su historial | Lo suyo | El staff de sus sedes | No |
| Entregar, registrar bajas y anular | No | En sus sedes | No |
| Comprar, ajustar y transferir | No | Los permisos de Stock (doc 26) | No |
| Editar prendas y talles | No | No: solo el master | No |

Quien administra ve también lo que la persona recibió en otra sede, para no entregarle de más. No ve ese recibo ni puede operar sobre esa entrega.

Recepción ve en Stock el total de uniformes y, si abre la ficha de una prenda, los nombres de quienes recibieron o devolvieron.

## Pantallas

- **Ficha → Uniformes** (`/profesionales/[id]/uniformes`): entregar, qué tiene hoy, última entrega e historial con el estado de cada recibo.
- **Prendas y talles** (`/uniformes/prendas`), desde Uniformes: las prendas, cuántas lleva un juego y sus talles.
- **Uniformes** (`/uniformes`), por sede: stock por prenda y talle, con lo que está en 0 resaltado; y el staff con lo que tiene, su última entrega y sus recibos sin firmar. Filtro **Sin uniforme**. Suma a quien ya no trabaja ahí y no devolvió todo.
- **Mi uniforme** (`/mi-uniforme`): lo propio, sin editar. Lo ve cualquiera con una ficha vinculada a su usuario.
- **Stock** resume los uniformes en una línea; **Productos** no los lista; **Compras** los ofrece. El reporte de stock suma la columna **Uniformes entregados**, neta de devoluciones.

## Límites

- **Una devolución, rotura o pérdida mal cargada no se anula.** La pantalla pide confirmar. Si hace falta corregirla, se carga de nuevo como «lo que ya tiene» y, si había vuelto al stock, se ajusta el stock.
- No se le cobran a la persona las prendas perdidas (fuera de alcance).
- No avisa por email ni cuando un talle se termina: se ve en 0 en la pantalla.

## Verificación

- `npm run test:domain` (`uniformes.test.ts`): prendas, talles, orden, propuesta, recibos anteriores, fechas y bajas.
- `npm run test:database` (`uniformes.test.ts`): productos fijos; compra, ajuste y transferencia; stock insuficiente y dos entregas a la vez; doble envío; permisos entre personas, sedes y organizaciones; recibo; bajas; entrega anterior; anulación; dos sedes; edición de prendas y talles; triggers y `CHECK`.
- **Migración D40:** aplicada sobre una copia local con ambos y pantalones en stock, entregas y recibos.
- **Navegador:** compra, entrega sin stock y con stock, devolución, rotura, entrega anterior, anulación y firma en papel como administración. En ancho de celular, la persona ve lo suyo, avisa y firma; la pantalla de la sede y las fichas le dan 404. No se probó en un teléfono real.
- **Navegador (D40):** completar los talles de la chomba, dejar de usar un talle con stock, prenda repetida, prenda nueva, compra y entrega de un talle nuevo, recibo anterior y ancho de celular. La administración de sede no ve la pantalla.

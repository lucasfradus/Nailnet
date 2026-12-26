# Uniformes del staff y stock por talle · 2026-12-26

Pedido del usuario: saber qué uniforme tiene cada persona, desde cuándo, y qué hay que comprar. Decisión D36. Se apoya en el Stock (doc 26) y en el recibo firmado (doc 60). Migraciones `202701070010_uniformes_tipos` y `202701070020_uniformes`.

Un juego son **2 ambos y 2 pantalones**. Son prendas separadas, cada una con su talle, de **XS a XXL**: una persona puede usar ambo M y pantalón L.

## Talles: cada prenda y talle es un producto

El Stock no maneja talles. En lugar de agregárselos, cada combinación de prenda y talle es un producto global: «Ambo M», «Pantalón L». Son 12.

- Compras, ajustes, transferencias, reversos y saldo nunca negativo son los de siempre, sin código nuevo.
- `Producto.prenda` y `Producto.talle` dicen cuál es cada uno. Van los dos o ninguno, hay uno por combinación y no cambian (trigger). Una prenda es siempre global, en unidades, no se vende y está activa (`CHECK`).
- Los crea la migración y, en una organización nueva, la función `asegurar_prendas_uniforme` la primera vez que hacen falta. Si el nombre ya lo usa otro producto, la prenda se llama «Ambo M (uniforme)».
- No se editan desde Productos ni salen por venta o consumo interno. Van en unidades enteras. Lo valida el repositorio y lo respalda un trigger.

Para sumar un talle o una prenda hacen falta una migración y el cambio en `packages/domain/src/uniformes.ts`.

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

Quien administra ve también lo que la persona recibió en otra sede, para no entregarle de más. No ve ese recibo ni puede operar sobre esa entrega.

Recepción ve en Stock el total de uniformes y, si abre la ficha de una prenda, los nombres de quienes recibieron o devolvieron.

## Pantallas

- **Ficha → Uniformes** (`/profesionales/[id]/uniformes`): entregar, qué tiene hoy, última entrega e historial con el estado de cada recibo.
- **Uniformes** (`/uniformes`), por sede: stock por prenda y talle, con lo que está en 0 resaltado; y el staff con lo que tiene, su última entrega y sus recibos sin firmar. Filtro **Sin uniforme**. Suma a quien ya no trabaja ahí y no devolvió todo.
- **Mi uniforme** (`/mi-uniforme`): lo propio, sin editar. Lo ve cualquiera con una ficha vinculada a su usuario.
- **Stock** resume los uniformes en una línea; **Productos** no los lista; **Compras** los ofrece. El reporte de stock suma la columna **Uniformes entregados**, neta de devoluciones.

## Límites

- **Una devolución, rotura o pérdida mal cargada no se anula.** La pantalla pide confirmar. Si hace falta corregirla, se carga de nuevo como «lo que ya tiene» y, si había vuelto al stock, se ajusta el stock.
- No se le cobran a la persona las prendas perdidas (fuera de alcance).
- No avisa por email ni cuando un talle se termina: se ve en 0 en la pantalla.

## Verificación

- `npm run test:domain` (`uniformes.test.ts`): prendas, talles, propuesta, fechas y bajas.
- `npm run test:database` (`uniformes.test.ts`): productos fijos; compra, ajuste y transferencia; stock insuficiente y dos entregas a la vez; doble envío; permisos entre personas, sedes y organizaciones; recibo; bajas; entrega anterior; anulación; dos sedes; triggers y `CHECK`.
- **Navegador:** compra, entrega sin stock y con stock, devolución, rotura, entrega anterior, anulación y firma en papel como administración. En ancho de celular, la persona ve lo suyo, avisa y firma; la pantalla de la sede y las fichas le dan 404. No se probó en un teléfono real.

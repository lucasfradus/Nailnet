# Notas del staff a la administración · 2026-12-28

Pedido del usuario: hoy el staff le pide insumos a la administración de palabra, ella lo anota en algún lado y se puede olvidar. Que cada persona lo cargue en el sistema y a la administración le aparezca como incidencia, con quién lo pidió, qué, qué día y a qué hora. Decisión D38. Migración `202701090010_notas_staff`.

## Circuito

1. La persona entra a **Notas a administración**, escribe («se está terminando la crema descontracturante») y la envía. Si trabaja en más de una sede, elige a cuál.
2. A la administración le aparece en **Incidencias** como «Nota de Ana Pérez», con el texto, el día y la hora. Suma al número del menú y al aviso de Inicio.
3. La marca **revisada** o **resuelta**, con una nota opcional, como cualquier incidencia (doc 28).
4. Quien la escribió ve en qué quedó: **Enviada**, **Vista** o **Resuelta**.

## Reglas

- **Quién escribe:** quien entra con el rol Staff y tiene su ficha vinculada y activa, solo en sedes donde trabaja. Texto libre de 3 a 500 caracteres, sin categorías.
- **Quién la ve:** la administración de esa sede, su franquiciado y el master. **Recepción no**, aunque sí opera el resto de las incidencias: la nota va dirigida a la administración. Lo decide `alcanzaIncidencia`, que para las notas pide además `sede:administrar` en esa sede. A recepción no se le ofrece el filtro ni le cuenta en el menú.
- **La nota no se edita ni se borra** (trigger). Si hay que corregirla, se manda otra.
- **Lo que la administración anota al resolver es interno:** a quien la escribió se le muestra solo el estado.
- **Ninguna pendiente se pierde:** la bandeja lee hasta 200 registros por tipo, pero las notas sin resolver vienen siempre. A diferencia de las demás fuentes, una nota no se cierra sola.

## Implementación

- `NotaStaff` es una fuente más de la bandeja (`FuenteIncidencia` `NOTA`, tipo `NOTA_STAFF`). Lo que se hace con ella queda en `AccionIncidencia`: no hay un estado propio que sincronizar.
- Envío y lista propia en `packages/database/src/notas-staff.ts`; carga en la bandeja, `cargarNotas` en `incidencias.ts`; pantalla en `apps/backoffice/src/app/(panel)/notas/`.
- Tests: `packages/database/tests/notas-staff.test.ts` y un caso en `packages/domain/tests/incidencias.test.ts`.

## Fuera de esto

- No toca el Stock: pedir un insumo no registra consumo ni compra.
- No manda email ni notificación: se ve al entrar al sistema.
- Quien no tiene usuario (limpieza, por ejemplo) no puede dejar notas.

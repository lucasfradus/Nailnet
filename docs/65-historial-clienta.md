# Historial de servicios de la clienta · 2026-12-29

Pedido del usuario: llevar, en cada clienta, el registro de los servicios que se hizo. Sin migración: todo sale de los turnos y las ventas que ya existen, así que aparece completo desde el primer día.

## Qué se ve

En **Clientes → ficha → Historial de servicios**:

- **Resumen:** visitas, última visita, lo que más se hace y con quién más se atiende (si empatan, lo más reciente).
- **Visitas**, de la más nueva a la más vieja: cada servicio con su profesional y su precio, y el enlace a la venta. Se ven las últimas 5; el resto, plegado.
- **Ausencias y cancelaciones**, plegadas aparte. No cuentan como visitas.

A la ficha se llega con un clic en el nombre desde la Agenda, Recepción, Reservas web y Ventas.

## Reglas

- **Una visita es un día en una sede**, aunque haya tenido varios turnos (por ejemplo, al pasar de a un servicio, doc 50).
- **Si el turno se cobró, manda la venta:** incluye lo que se agregó en caja y no lo que se sacó, y muestra a la profesional corregida por la administración (doc 57). Si no se cobró o la venta se anuló, manda el turno, con la marca **Sin cobrar**.
- **Precio:** lo que se cobró por ese servicio, antes del descuento general de la venta. Lo bonificado y lo canjeado con gift card muestran esa marca en lugar del importe.
- **No aparecen** los turnos reprogramados (se ve el nuevo), los vencidos sin seña ni los que todavía no se atendieron.
- **Solo servicios.** Los productos se ven en la venta.
- **Clientas sin ficha:** lo atendido solo con el nombre no aparece en ningún historial. Al asignarle la ficha al turno, también después de atendido, entra solo.

## Quién lo ve

`cliente:leer`, igual que la ficha: recepción, administración de sede, franquiciado y master, y **solo las visitas de sus sedes** (D13). La clienta ve en el portal sus turnos de todas las sedes (doc 33-cuenta-cliente).

El conector de Claude lo suma a `ver_clienta`: el resumen y las últimas 10 visitas.

## Código

- `packages/database/src/historial-cliente.ts`: `historialCliente`.
- `apps/backoffice/src/app/(panel)/clientes/historial.tsx`: la sección de la ficha.

## Verificación

`tests/historial-cliente.test.ts`, en PostgreSQL: visitas del mismo día, venta con profesional corregida y venta anulada, ausencias, cancelaciones y reprogramados, asignación posterior de la ficha, alcance por sede y por organización, y la respuesta del conector.

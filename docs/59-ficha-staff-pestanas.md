# Ficha del staff en pestañas · 2026-12-26

Pedido del usuario: la ficha (`/profesionales/[id]`) mostraba todo en una sola página y, con tantos servicios, quedaba larguísima. No cambian los permisos, los datos ni las reglas de comisión. Sin migración.

## Cabecera y pestañas

La cabecera (`layout.tsx`) muestra foto, nombre, puesto, sedes, estado y **Falta completar**, con un enlace a la pestaña donde se completa cada cosa. El resto va en pestañas, cada una con su URL:

| Pestaña | URL | Qué tiene |
|---|---|---|
| Datos y legajo | `/profesionales/[id]` | Editar datos, foto, legajo y fotos del DNI (doc 56) |
| Jornada y ausencias | `/jornada` | Jornada por sede, vincular y desvincular, ausencias |
| Servicios y comisiones | `/servicios` | Habilidades, servicios habilitados y sus % |
| Pagos y accesos | `/pagos` | Cómo cobra, acceso a «Mis comisiones» y consentimiento (docs 47 y 58) |
| Uniformes | `/uniformes` | Qué tiene, entregas y devoluciones (61-uniformes-staff.md) |

- **Recepción** consulta lo mismo que antes, la jornada y las ausencias: no ve pestañas, y las otras URL le dan 404 (la de datos la lleva a la jornada).
- **Falta completar** (`pendientesFicha`, dominio) lo ve quien administra la ficha: puesto, foto del portal, DNI y fotos del DNI, jornada, servicios, cómo cobra y consentimiento sin firmar. A quien no atiende turnos no se le pide foto, jornada ni servicios. De alguien inactivo no se avisa nada.
- Los datos se cargan una vez por pedido (`cargarFicha`) y cada pestaña los pide por su cuenta: el layout no se vuelve a ejecutar al navegar, así que la autorización no puede quedar solo ahí.

## Servicios y comisiones

- Las categorías arrancan cerradas, con su resumen: «Manos · 8 de 12 · 40 %» y «2 con % propio». La casilla habilita la categoría entera sin abrirla; su % se carga al abrirla.
- **Buscador** por servicio o categoría, sin distinguir acentos, y filtro **Solo habilitados**. Lo que se destilda con el filtro puesto sigue a la vista, para poder volver atrás.
- Un % inválido se marca en el momento y su categoría queda abierta hasta corregirlo.

### Lo que no se ve no se pierde

Guardar reemplaza servicios y comisiones. Para que no se pierda nada:

- **En la pantalla:** lo que se envía sale del estado completo (`camposServicios`), en campos ocultos. Los controles visibles no se envían, así que cerrar o filtrar no cambia lo que se guarda.
- **En el servidor:** la pantalla manda en `vistos` los objetivos que conocía, y `guardarHabilidades` y `reemplazarReglasComision` solo reemplazan esos. Antes, guardar borraba la habilitación y el % de los servicios **inactivos**, y el % de los propios de otra sede, porque la tabla no los muestra. Ahora quedan como estaban. Sin `vistos`, las dos funciones reemplazan todo, como siempre.

## Cambios sin guardar

`CambiosSinGuardar` avisa al seguir un enlace (otra pestaña o el menú) y al cerrar o recargar la página. Compara cada formulario con cómo estaba al empezar a tocarlo: si el cambio se deshizo, no avisa. El botón **Atrás** del navegador no se puede frenar.

## Verificación

- `npm run test:domain` (`ficha-staff.test.ts`): lo que se envía con cualquier filtro, resumen, buscador, % inválido y qué falta completar.
- `npm run test:database` (`comisiones.test.ts`): guardar sin tocar nada no cambia nada; lo destildado se quita; un servicio inactivo conserva su habilitación y su %; permisos.
- En el navegador, con una base demo: guardar con el buscador puesto y con «Solo habilitados»; categoría entera cerrada; % inválido; avisos al cambiar de pestaña, al ir al menú y después de guardar; la vista de recepción; y en ancho de teléfono.

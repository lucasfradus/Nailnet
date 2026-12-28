# Ficha del personal y fotos del DNI · 2026-12-22

Pedido del usuario: un alta más completa para administrar al personal (masajistas, limpieza, gente por hora), donde no todos tienen acceso al sistema; dos fotos del DNI en el ingreso del staff; y que limpieza no aparezca en «libres». Migración `202701030010_ficha_personal`.

## Definido con el usuario (2026-12-22)

| Tema | Decisión |
|---|---|
| Fotos del DNI | Obligatorias para firmar el consentimiento. A quien ya firmó se le piden solas en su próximo ingreso, sin volver a firmar, y no usa el sistema hasta subirlas |
| Modalidades de pago | Alcanzan las actuales (comisión, sueldo, por hora, sueldo + comisión) |

## Puesto y «libres»

- `Profesional.puesto`: manicura, masajista, cosmetología, recepción, administración, limpieza u otro. Vacío es «sin definir»: a las fichas que ya existían no se les completó.
- «Libres» depende de **Atiende turnos** (doc 42), no de las habilidades. Elegir el puesto marca o desmarca esa casilla (`puestoAtiende`); se puede cambiar a mano.
- **Configuración › Staff** separa **Atienden clientas**, **Resto del equipo** e **Inactivos**, y muestra puesto y si tiene acceso. Avisa cuando alguien atiende turnos y no tiene ningún servicio: así aparece en «libres» quien no debería.

## Legajo

Desde el 2026-12-26 cada persona ve su propio DNI en sus recibos de pago (60-recibo-pago-firmado.md), y la ficha está dividida en pestañas; el legajo y las fotos están en **Datos y legajo** (59-ficha-staff-pestanas.md).

- Tabla `LegajoStaff`, aparte de `Profesional` para que ninguna lectura de la agenda arrastre datos personales. DNI, CUIL, nacimiento, teléfono, email, domicilio, contacto de emergencia, vínculo laboral, ingreso, egreso, banco (desde el 2026-12-28), cuenta y notas. Todo opcional; lo cargado se valida (`validarLegajo`).
- Lo ve y lo edita quien tiene `profesional:administrar` en alguna sede de la ficha. Recepción, la propia persona y el asistente MCP no lo reciben.
- Los campos vacíos se proponen con lo que la persona completó al firmar (doc 53) y el email de su usuario. No se guardan hasta que alguien los revisa y guarda.
- La auditoría (`profesional.legajo`) registra qué campos cambiaron, sin los valores.
- **Cómo cobra:** la ficha muestra la modalidad de cada sede, con el enlace a Comisiones, donde la cambia el dueño. No hace falta usuario para cobrar.

## Fotos del DNI

- Tabla `FotoDniStaff`, una por lado y persona. No usa `Imagen`, que se sirve por la API pública.
- **Ingreso** (`ingresoStaffPendiente`): reemplaza a `consentimientoStaffPendiente` en el panel, `/conectar` y `/api/mcp`. Pide la firma, las fotos o las dos cosas. Solo si la organización publicó un consentimiento y el usuario tiene ficha vinculada; sin ficha no hay dónde guardarlas.
- **Al firmar**, las fotos y la firma van en la misma transacción. Con una versión nueva del texto no se vuelven a pedir.
- **Subida:** el navegador las achica a 1600 px antes de enviarlas (dos fotos de cámara pasan el límite de 9 MB). El servidor las decodifica, las pasa a WebP y descarta los metadatos.
- **Quién las ve:** la persona y quien administra su ficha, por `/api/fotos-dni/[id]` (`no-store`). Para el resto, 404.
- La administración las sube por quien no tiene acceso, o reemplaza una que no se lee. La persona sube solo las que faltan.

## Límites

- No se verifica que la foto sea de un DNI ni que coincida con el número cargado.
- No hay un plazo de borrado: las fotos y el legajo quedan mientras exista la ficha. Conviene que el texto del consentimiento mencione que se guardan.
- El egreso es informativo: no desactiva a la persona.

## Verificación

Dominio (`personal.test.ts`) e integración (`consentimiento-staff.test.ts`, `profesionales.test.ts`): permisos, lo que falta en cada caso, doble envío, metadatos, reemplazo y auditoría. En el navegador, con una base demo: ingreso de quien ya había firmado (en ancho de teléfono), firma nueva con fotos, alta de limpieza, legajo y acceso denegado a recepción y sin sesión.

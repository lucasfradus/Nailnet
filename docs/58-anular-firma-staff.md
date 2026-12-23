# Anular la firma del staff para que firme de nuevo · 2026-12-23

Pedido del usuario: una persona del staff completó mal el formulario del consentimiento (docs 47 y 53) y había que pedírselo otra vez. Las firmas son de solo inserción y la única salida era publicar una versión nueva, que obliga a firmar a todo el staff. Se eligió anular la firma, sin borrarla. Decisión D34. Migración `202701050010_anular_firma_staff`.

## Cómo funciona

- **Dónde:** Configuración → Staff → la persona → **Consentimiento** → **Pedir que firme de nuevo**. Pide un motivo (3 a 200 caracteres) y confirmación.
- **Quién:** quien tiene `profesional:administrar` en alguna sede de la ficha. Recepción y la propia persona no.
- **Qué firma:** solo la de la versión vigente. Con una anterior, la persona ya tiene que firmar la nueva.
- **Después:** `ingresoStaffPendiente` vuelve a pedir la firma, así que el panel y el asistente quedan bloqueados desde su próxima pantalla o acción. Le aparece «Hay que firmar de nuevo» con el motivo. No se precarga lo que había completado; solo el nombre de su cuenta. Las fotos del DNI ya cargadas no se piden otra vez.
- **La anulada se conserva:** la constancia dice que está anulada, cuándo, por quién y por qué. También figura así en la ficha y en Mi cuenta. No cuenta como firmada en el resumen del master, y sus datos no se sugieren en el legajo.

## Modelo

- `ConsentimientoStaffAnulacion`: una por firma (`firmaId` es la clave), con motivo, quién y cuándo. De solo inserción, igual que la firma: una anulación no se deshace.
- `ConsentimientoStaffFirma.intento`: 1 en las que ya existían. El único pasa de (versión, persona) a (versión, persona, intento), así dos envíos simultáneos siguen dejando una sola firma.
- La auditoría (`consentimiento.staff.anular`) guarda la versión, sin el motivo: es texto libre y puede tener datos personales.

## Límites

- Si la administración ya guardó en el legajo los datos equivocados, se corrigen ahí a mano.
- No se le avisa por mail: se entera al entrar.

## Verificación

- `npm run test:database` (`tests/consentimiento-staff.test.ts`): permisos, motivo, versión anterior, dos anulaciones y dos firmas simultáneas, datos sin precargar, constancia anulada e inmutable, legajo, resumen y auditoría.
- En el navegador, con una base demo: la administración anuló una firma; la persona entró, vio el motivo y el formulario sin sus datos anteriores, firmó y pasó al inicio; Mi cuenta mostró las dos firmas, una anulada.

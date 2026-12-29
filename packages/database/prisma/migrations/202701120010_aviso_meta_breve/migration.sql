-- Aviso de Meta más corto (doc 46), pedido del 2026-12-29: el portal lo muestra dentro de los términos de la reserva.
-- Versión nueva, sin tocar la anterior: lo ya aceptado queda como estaba. Solo si nadie cambió el texto original.
INSERT INTO "ConsentimientoVersion" ("id", "organizacionId", "tipo", "clave", "version", "titulo", "texto")
SELECT gen_random_uuid(), c."organizacionId", c."tipo", c."clave", 2, c."titulo",
  'Para saber si nuestros anuncios de Facebook e Instagram funcionan, compartimos con Meta tu email y tu teléfono codificados, junto con datos de tu navegador, tu reserva y tu visita (servicios, sede, asistencia e importe). Nunca tu nombre ni tus alergias. Si preferís que no lo hagamos, avisanos y listo.'
FROM "ConsentimientoVersion" c
WHERE c."clave" = 'publicidad-meta' AND c."version" = 1
  AND NOT EXISTS (SELECT 1 FROM "ConsentimientoVersion" n WHERE n."organizacionId" = c."organizacionId" AND n."clave" = c."clave" AND n."version" > 1);

-- Doc 53: los datos que completa quien firma el consentimiento del staff (nombre, DNI, CUIT, domicilio…), cuando el
-- texto los pide con marcadores. Quedan con la firma, que es de solo inserción: no se editan después.
ALTER TABLE "ConsentimientoStaffFirma" ADD COLUMN "datos" JSONB;
ALTER TABLE "ConsentimientoStaffFirma" ADD CONSTRAINT "ConsentimientoStaffFirma_datos_objeto" CHECK ("datos" IS NULL OR jsonb_typeof("datos") = 'object');

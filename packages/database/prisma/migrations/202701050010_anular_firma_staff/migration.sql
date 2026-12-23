-- Doc 58: anular la firma del consentimiento del staff para que la persona vuelva a completarlo y firmarlo (datos mal
-- cargados). La firma no se toca: la anulación es una fila aparte, también de solo inserción.
ALTER TABLE "ConsentimientoStaffFirma" ADD COLUMN "intento" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ConsentimientoStaffFirma" ADD CONSTRAINT "ConsentimientoStaffFirma_intento_positivo" CHECK ("intento" > 0);

-- Una firma por persona, versión e intento: el intento siguiente existe solo si se anularon los anteriores, y dos
-- envíos simultáneos siguen chocando por el mismo número.
DROP INDEX "ConsentimientoStaffFirma_versionId_usuarioId_key";
CREATE UNIQUE INDEX "ConsentimientoStaffFirma_versionId_usuarioId_intento_key" ON "ConsentimientoStaffFirma"("versionId", "usuarioId", "intento");
CREATE UNIQUE INDEX "ConsentimientoStaffFirma_organizacionId_id_key" ON "ConsentimientoStaffFirma"("organizacionId", "id");

CREATE TABLE "ConsentimientoStaffAnulacion" (
    "firmaId" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "motivo" TEXT NOT NULL,
    "anuladaPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentimientoStaffAnulacion_pkey" PRIMARY KEY ("firmaId")
);
CREATE UNIQUE INDEX "ConsentimientoStaffAnulacion_organizacionId_firmaId_key" ON "ConsentimientoStaffAnulacion"("organizacionId", "firmaId");
ALTER TABLE "ConsentimientoStaffAnulacion" ADD CONSTRAINT "ConsentimientoStaffAnulacion_organizacionId_firmaId_fkey" FOREIGN KEY ("organizacionId", "firmaId") REFERENCES "ConsentimientoStaffFirma"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ConsentimientoStaffAnulacion" ADD CONSTRAINT "ConsentimientoStaffAnulacion_anuladaPorId_fkey" FOREIGN KEY ("anuladaPorId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ConsentimientoStaffAnulacion" ADD CONSTRAINT "ConsentimientoStaffAnulacion_motivo" CHECK (char_length("motivo") BETWEEN 3 AND 200);
CREATE TRIGGER "ConsentimientoStaffAnulacion_inmutable" BEFORE UPDATE OR DELETE ON "ConsentimientoStaffAnulacion" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();

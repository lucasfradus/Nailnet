-- Doc 60 (D35): recibos que firma el staff. Hoy, el de cada liquidación pagada. Las que ya estaban pagadas no tienen
-- recibo: no se generan hacia atrás.
CREATE TYPE "TipoReciboStaff" AS ENUM ('PAGO');
CREATE TYPE "TipoFirmaRecibo" AS ENUM ('DIGITAL', 'PAPEL');
CREATE TYPE "TipoObservacionRecibo" AS ENUM ('NO_RECIBIDO', 'MONTO_NO_COINCIDE');

CREATE TABLE "ReciboStaff" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "tipo" "TipoReciboStaff" NOT NULL,
    "liquidacionId" UUID,
    "contenido" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReciboStaff_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReciboStaff_liquidacionId_key" ON "ReciboStaff"("liquidacionId");
CREATE UNIQUE INDEX "ReciboStaff_organizacionId_id_key" ON "ReciboStaff"("organizacionId", "id");
CREATE UNIQUE INDEX "ReciboStaff_organizacionId_liquidacionId_key" ON "ReciboStaff"("organizacionId", "liquidacionId");
CREATE INDEX "ReciboStaff_sedeId_createdAt_idx" ON "ReciboStaff"("sedeId", "createdAt");
CREATE INDEX "ReciboStaff_profesionalId_createdAt_idx" ON "ReciboStaff"("profesionalId", "createdAt");
ALTER TABLE "ReciboStaff" ADD CONSTRAINT "ReciboStaff_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReciboStaff" ADD CONSTRAINT "ReciboStaff_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReciboStaff" ADD CONSTRAINT "ReciboStaff_organizacionId_liquidacionId_fkey" FOREIGN KEY ("organizacionId", "liquidacionId") REFERENCES "LiquidacionComision"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReciboStaff" ADD CONSTRAINT "ReciboStaff_origen" CHECK (("tipo" = 'PAGO') = ("liquidacionId" IS NOT NULL));
ALTER TABLE "ReciboStaff" ADD CONSTRAINT "ReciboStaff_contenido" CHECK (jsonb_typeof("contenido") = 'object');

CREATE TABLE "ReciboStaffFirma" (
    "reciboId" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "tipo" "TipoFirmaRecibo" NOT NULL,
    "usuarioId" UUID NOT NULL,
    "dni" TEXT,
    "firma" BYTEA,
    "foto" BYTEA,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReciboStaffFirma_pkey" PRIMARY KEY ("reciboId")
);
CREATE UNIQUE INDEX "ReciboStaffFirma_organizacionId_reciboId_key" ON "ReciboStaffFirma"("organizacionId", "reciboId");
ALTER TABLE "ReciboStaffFirma" ADD CONSTRAINT "ReciboStaffFirma_organizacionId_reciboId_fkey" FOREIGN KEY ("organizacionId", "reciboId") REFERENCES "ReciboStaff"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReciboStaffFirma" ADD CONSTRAINT "ReciboStaffFirma_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- En pantalla: siempre con el trazo y sin foto. En papel: sin trazo, con o sin foto.
ALTER TABLE "ReciboStaffFirma" ADD CONSTRAINT "ReciboStaffFirma_forma" CHECK (("tipo" = 'DIGITAL') = ("firma" IS NOT NULL) AND ("tipo" = 'PAPEL' OR "foto" IS NULL));
ALTER TABLE "ReciboStaffFirma" ADD CONSTRAINT "ReciboStaffFirma_png" CHECK ("firma" IS NULL OR (substring("firma" from 1 for 8) = '\x89504e470d0a1a0a'::bytea AND octet_length("firma") <= 200000));
ALTER TABLE "ReciboStaffFirma" ADD CONSTRAINT "ReciboStaffFirma_webp" CHECK ("foto" IS NULL OR (octet_length("foto") > 100 AND substring("foto" from 1 for 4) = '\x52494646'::bytea AND substring("foto" from 9 for 4) = '\x57454250'::bytea));

CREATE TABLE "ReciboStaffObservacion" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "reciboId" UUID NOT NULL,
    "tipo" "TipoObservacionRecibo" NOT NULL,
    "comentario" TEXT NOT NULL,
    "usuarioId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReciboStaffObservacion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ReciboStaffObservacion_reciboId_createdAt_idx" ON "ReciboStaffObservacion"("reciboId", "createdAt");
ALTER TABLE "ReciboStaffObservacion" ADD CONSTRAINT "ReciboStaffObservacion_organizacionId_reciboId_fkey" FOREIGN KEY ("organizacionId", "reciboId") REFERENCES "ReciboStaff"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReciboStaffObservacion" ADD CONSTRAINT "ReciboStaffObservacion_comentario" CHECK (char_length("comentario") BETWEEN 3 AND 500);

CREATE TRIGGER "ReciboStaff_inmutable" BEFORE UPDATE OR DELETE ON "ReciboStaff" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "ReciboStaffFirma_inmutable" BEFORE UPDATE OR DELETE ON "ReciboStaffFirma" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "ReciboStaffObservacion_inmutable" BEFORE UPDATE OR DELETE ON "ReciboStaffObservacion" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();

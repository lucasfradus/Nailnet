-- Doc 47 (D29): consentimiento que firma el staff al entrar al backoffice. Un texto versionado por organización y
-- una firma dibujada por persona y versión.

-- CreateTable
CREATE TABLE "ConsentimientoStaffVersion" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "titulo" TEXT NOT NULL,
    "texto" TEXT NOT NULL,
    "creadoPor" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentimientoStaffVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentimientoStaffFirma" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "nombre" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "firma" BYTEA NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentimientoStaffFirma_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConsentimientoStaffVersion_organizacionId_version_key" ON "ConsentimientoStaffVersion"("organizacionId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ConsentimientoStaffVersion_organizacionId_id_key" ON "ConsentimientoStaffVersion"("organizacionId", "id");

-- CreateIndex
CREATE INDEX "ConsentimientoStaffFirma_organizacionId_usuarioId_idx" ON "ConsentimientoStaffFirma"("organizacionId", "usuarioId");

-- CreateIndex
CREATE UNIQUE INDEX "ConsentimientoStaffFirma_versionId_usuarioId_key" ON "ConsentimientoStaffFirma"("versionId", "usuarioId");

-- AddForeignKey
ALTER TABLE "ConsentimientoStaffVersion" ADD CONSTRAINT "ConsentimientoStaffVersion_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentimientoStaffFirma" ADD CONSTRAINT "ConsentimientoStaffFirma_organizacionId_versionId_fkey" FOREIGN KEY ("organizacionId", "versionId") REFERENCES "ConsentimientoStaffVersion"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentimientoStaffFirma" ADD CONSTRAINT "ConsentimientoStaffFirma_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reglas no expresables en schema.prisma.
ALTER TABLE "ConsentimientoStaffVersion" ADD CONSTRAINT "ConsentimientoStaffVersion_version_positiva" CHECK ("version" > 0);
ALTER TABLE "ConsentimientoStaffVersion" ADD CONSTRAINT "ConsentimientoStaffVersion_largos" CHECK (length("titulo") BETWEEN 1 AND 120 AND length("texto") BETWEEN 20 AND 20000);
-- La firma es un PNG (cabecera de 8 bytes) de hasta 200 KB, como valida el dominio.
ALTER TABLE "ConsentimientoStaffFirma" ADD CONSTRAINT "ConsentimientoStaffFirma_png" CHECK (substring("firma" from 1 for 8) = '\x89504e470d0a1a0a'::bytea AND octet_length("firma") <= 200000);

-- Textos publicados y firmas son evidencia: solo inserción (misma función que los consentimientos de clientas).
CREATE TRIGGER "ConsentimientoStaffVersion_inmutable" BEFORE UPDATE OR DELETE ON "ConsentimientoStaffVersion" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "ConsentimientoStaffFirma_inmutable" BEFORE UPDATE OR DELETE ON "ConsentimientoStaffFirma" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();

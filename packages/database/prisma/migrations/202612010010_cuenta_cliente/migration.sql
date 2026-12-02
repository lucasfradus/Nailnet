-- Cuenta de cliente en el portal (doc 33): acceso con código por email, sesiones de la clienta y plazo
-- para cancelar desde el portal. D5 sigue abierta: la cancelación online nunca devuelve la seña sola.

-- AlterTable
ALTER TABLE "ConfiguracionOrganizacion" ADD COLUMN     "cancelacionOnlineHoras" INTEGER;

-- CreateTable
CREATE TABLE "CodigoAccesoCliente" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "codigoHash" CHAR(64) NOT NULL,
    "intentos" INTEGER NOT NULL DEFAULT 0,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodigoAccesoCliente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SesionCliente" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "ultimoUsoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revocadaEn" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SesionCliente_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CodigoAccesoCliente_organizacionId_email_createdAt_idx" ON "CodigoAccesoCliente"("organizacionId", "email", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SesionCliente_tokenHash_key" ON "SesionCliente"("tokenHash");

-- CreateIndex
CREATE INDEX "SesionCliente_organizacionId_email_idx" ON "SesionCliente"("organizacionId", "email");

-- AddForeignKey
ALTER TABLE "CodigoAccesoCliente" ADD CONSTRAINT "CodigoAccesoCliente_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SesionCliente" ADD CONSTRAINT "SesionCliente_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Plazo razonable: de 0 (hasta el inicio del turno) a una semana antes.
ALTER TABLE "ConfiguracionOrganizacion" ADD CONSTRAINT "ConfiguracionOrganizacion_cancelacionOnlineHoras_check" CHECK ("cancelacionOnlineHoras" IS NULL OR "cancelacionOnlineHoras" BETWEEN 0 AND 168);
ALTER TABLE "CodigoAccesoCliente" ADD CONSTRAINT "CodigoAccesoCliente_intentos_check" CHECK ("intentos" >= 0);

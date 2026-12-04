-- Facturación electrónica con Facturante y recibos sin validez fiscal (doc 36). Factura C a consumidor final:
-- automática por cada cobro por Mercado Pago (se puede apagar por sede) y manual desde cualquier venta. La nota
-- de crédito revierte una factura al anular su venta.

-- CreateEnum
CREATE TYPE "ClaseComprobante" AS ENUM ('FACTURA', 'NOTA_CREDITO');
-- CreateEnum
CREATE TYPE "OrigenComprobante" AS ENUM ('AUTOMATICO', 'MANUAL', 'ANULACION');
-- CreateEnum
CREATE TYPE "EstadoComprobante" AS ENUM ('PENDIENTE', 'EMITIENDO', 'EN_PROCESO', 'AUTORIZADO', 'RECHAZADO', 'ERROR', 'INCIERTO', 'DESCARTADO');
-- AlterTable
ALTER TABLE "ConfiguracionSede" ADD COLUMN     "facturaAutomaticaMp" BOOLEAN;
-- CreateTable
CREATE TABLE "ComprobanteFiscal" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "clase" "ClaseComprobante" NOT NULL,
    "origen" "OrigenComprobante" NOT NULL,
    "estado" "EstadoComprobante" NOT NULL DEFAULT 'PENDIENTE',
    "ambiente" "Ambiente" NOT NULL,
    "cuit" VARCHAR(11) NOT NULL,
    "razonSocial" TEXT NOT NULL,
    "puntoVenta" INTEGER NOT NULL,
    "ventaId" UUID,
    "cobroVentaId" UUID,
    "pagoId" UUID,
    "asociadoId" UUID,
    "fecha" DATE NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "descripcion" TEXT NOT NULL,
    "condicionVenta" INTEGER NOT NULL,
    "receptorTipoDocumento" "TipoDocumento",
    "receptorDocumento" TEXT,
    "receptorNombre" TEXT,
    "receptorEmail" TEXT,
    "codigoExterno" TEXT NOT NULL,
    "intentos" INTEGER NOT NULL DEFAULT 0,
    "idExterno" TEXT,
    "numeroCompleto" TEXT,
    "numero" INTEGER,
    "prefijo" INTEGER,
    "cae" TEXT,
    "caeVence" DATE,
    "pdfUrl" TEXT,
    "observaciones" TEXT,
    "error" TEXT,
    "solicitadoPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "emitidoEn" TIMESTAMP(3),
    CONSTRAINT "ComprobanteFiscal_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "ReciboVenta" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "ventaId" UUID NOT NULL,
    "numero" INTEGER NOT NULL,
    "emitidoPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReciboVenta_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "ComprobanteFiscal_cobroVentaId_key" ON "ComprobanteFiscal"("cobroVentaId");
-- CreateIndex
CREATE UNIQUE INDEX "ComprobanteFiscal_asociadoId_key" ON "ComprobanteFiscal"("asociadoId");
-- CreateIndex
CREATE UNIQUE INDEX "ComprobanteFiscal_codigoExterno_key" ON "ComprobanteFiscal"("codigoExterno");
-- CreateIndex
CREATE INDEX "ComprobanteFiscal_ventaId_idx" ON "ComprobanteFiscal"("ventaId");
-- CreateIndex
CREATE INDEX "ComprobanteFiscal_pagoId_idx" ON "ComprobanteFiscal"("pagoId");
-- CreateIndex
CREATE INDEX "ComprobanteFiscal_estado_idx" ON "ComprobanteFiscal"("estado");
-- CreateIndex
CREATE INDEX "ComprobanteFiscal_sedeId_createdAt_idx" ON "ComprobanteFiscal"("sedeId", "createdAt");
-- CreateIndex
CREATE UNIQUE INDEX "ComprobanteFiscal_organizacionId_id_key" ON "ComprobanteFiscal"("organizacionId", "id");
-- CreateIndex
CREATE UNIQUE INDEX "ReciboVenta_ventaId_key" ON "ReciboVenta"("ventaId");
-- CreateIndex
CREATE UNIQUE INDEX "ReciboVenta_sedeId_numero_key" ON "ReciboVenta"("sedeId", "numero");
-- AddForeignKey
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_ventaId_fkey" FOREIGN KEY ("ventaId") REFERENCES "Venta"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_cobroVentaId_fkey" FOREIGN KEY ("cobroVentaId") REFERENCES "CobroVenta"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_pagoId_fkey" FOREIGN KEY ("pagoId") REFERENCES "Pago"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_asociadoId_fkey" FOREIGN KEY ("asociadoId") REFERENCES "ComprobanteFiscal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ReciboVenta" ADD CONSTRAINT "ReciboVenta_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ReciboVenta" ADD CONSTRAINT "ReciboVenta_ventaId_fkey" FOREIGN KEY ("ventaId") REFERENCES "Venta"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reglas que la aplicación ya respeta y la base asegura.
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_monto_positivo" CHECK ("monto" > 0);
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_puntoVenta_rango" CHECK ("puntoVenta" BETWEEN 1 AND 99999);
-- Una factura es de una venta o de una seña (pago sin venta); una nota de crédito revierte una factura.
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_destino" CHECK (
  ("clase" = 'FACTURA' AND "asociadoId" IS NULL AND (("ventaId" IS NOT NULL AND "pagoId" IS NULL) OR ("ventaId" IS NULL AND "pagoId" IS NOT NULL AND "cobroVentaId" IS NULL)))
  OR ("clase" = 'NOTA_CREDITO' AND "asociadoId" IS NOT NULL AND "cobroVentaId" IS NULL)
);
-- Autorizado implica número y CAE.
ALTER TABLE "ComprobanteFiscal" ADD CONSTRAINT "ComprobanteFiscal_autorizado_completo" CHECK ("estado" <> 'AUTORIZADO' OR ("numero" IS NOT NULL AND "cae" IS NOT NULL));
-- Una sola factura por seña.
CREATE UNIQUE INDEX "ComprobanteFiscal_factura_pago_unica" ON "ComprobanteFiscal"("pagoId") WHERE "clase" = 'FACTURA';
ALTER TABLE "ReciboVenta" ADD CONSTRAINT "ReciboVenta_numero_positivo" CHECK ("numero" > 0);

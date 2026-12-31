-- Reportes financieros (doc 70, D46): rubro de cada categoría de gasto y gastos previstos. Todo aditivo: la versión
-- anterior sigue andando mientras se aplica. Las categorías existentes quedan sin rubro y no se tocan.

-- CreateEnum
CREATE TYPE "RubroGasto" AS ENUM ('PERSONAL', 'ALQUILER', 'INSUMOS', 'SERVICIOS', 'IMPUESTOS', 'REGALIAS', 'OTROS');

-- AlterTable
ALTER TABLE "CategoriaGasto" ADD COLUMN     "rubro" "RubroGasto";

-- CreateTable
CREATE TABLE "GastoPrevisto" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "categoriaId" UUID NOT NULL,
    "fecha" DATE NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "descripcion" TEXT NOT NULL,
    "gastoId" UUID,
    "creadoPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "quitadoEn" TIMESTAMP(3),
    "quitadoPorId" UUID,

    CONSTRAINT "GastoPrevisto_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GastoPrevisto_sedeId_fecha_idx" ON "GastoPrevisto"("sedeId", "fecha");

-- CreateIndex
CREATE UNIQUE INDEX "GastoPrevisto_organizacionId_id_key" ON "GastoPrevisto"("organizacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "GastoPrevisto_organizacionId_gastoId_key" ON "GastoPrevisto"("organizacionId", "gastoId");

-- AddForeignKey
ALTER TABLE "GastoPrevisto" ADD CONSTRAINT "GastoPrevisto_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GastoPrevisto" ADD CONSTRAINT "GastoPrevisto_organizacionId_categoriaId_fkey" FOREIGN KEY ("organizacionId", "categoriaId") REFERENCES "CategoriaGasto"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GastoPrevisto" ADD CONSTRAINT "GastoPrevisto_organizacionId_gastoId_fkey" FOREIGN KEY ("organizacionId", "gastoId") REFERENCES "Gasto"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reglas que Prisma no expresa.
ALTER TABLE "GastoPrevisto" ADD CONSTRAINT "GastoPrevisto_valores" CHECK (COALESCE(
  "monto" > 0 AND length("descripcion") BETWEEN 3 AND 500 AND ("quitadoEn" IS NULL) = ("quitadoPorId" IS NULL), false));

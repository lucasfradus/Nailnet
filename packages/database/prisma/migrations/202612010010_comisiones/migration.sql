-- L01 · Comisiones de las profesionales (doc 33, D10; definido con el usuario el 2026-12-01).
-- Reglas por profesional y servicio (o categoría), base y porcentaje congelados en cada ítem de venta, y la
-- marca de servicio bonificado (no se le cobra a la clienta y no paga comisión).

-- CreateTable
CREATE TABLE "ReglaComision" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "servicioId" UUID,
    "categoriaId" UUID,
    "porcentaje" DECIMAL(5,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReglaComision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReglaComision_organizacionId_id_key" ON "ReglaComision"("organizacionId", "id");

-- CreateIndex
CREATE INDEX "ReglaComision_profesionalId_idx" ON "ReglaComision"("profesionalId");

-- AddForeignKey
ALTER TABLE "ReglaComision" ADD CONSTRAINT "ReglaComision_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReglaComision" ADD CONSTRAINT "ReglaComision_organizacionId_servicioId_fkey" FOREIGN KEY ("organizacionId", "servicioId") REFERENCES "Servicio"("organizacionId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReglaComision" ADD CONSTRAINT "ReglaComision_organizacionId_categoriaId_fkey" FOREIGN KEY ("organizacionId", "categoriaId") REFERENCES "CategoriaServicio"("organizacionId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Reglas no expresables en schema.prisma. COALESCE: un CHECK que evalúa a NULL se rechaza.
-- Exactamente uno de servicio o categoría; porcentaje mayor a 0 y hasta 100.
ALTER TABLE "ReglaComision" ADD CONSTRAINT "ReglaComision_forma" CHECK (COALESCE(
  ("servicioId" IS NULL) <> ("categoriaId" IS NULL) AND "porcentaje" > 0 AND "porcentaje" <= 100, false));
-- Una regla por profesional y servicio, y una por profesional y categoría.
CREATE UNIQUE INDEX "ReglaComision_profesional_servicio" ON "ReglaComision"("profesionalId", "servicioId") WHERE "servicioId" IS NOT NULL;
CREATE UNIQUE INDEX "ReglaComision_profesional_categoria" ON "ReglaComision"("profesionalId", "categoriaId") WHERE "categoriaId" IS NOT NULL;

-- AlterTable: se congelan al insertar el ítem (la tabla es de solo inserción). Los ítems anteriores quedan
-- sin base ni porcentaje: no van a comisión.
ALTER TABLE "VentaItem" ADD COLUMN "precioEfectivo" DECIMAL(12,2),
ADD COLUMN "comisionPct" DECIMAL(5,2),
ADD COLUMN "bonificado" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "motivoBonificacion" TEXT,
ADD COLUMN "bonificaProfesionalId" UUID;

-- CreateIndex
CREATE INDEX "VentaItem_profesionalId_idx" ON "VentaItem"("profesionalId");

-- AddForeignKey
ALTER TABLE "VentaItem" ADD CONSTRAINT "VentaItem_organizacionId_bonificaProfesionalId_fkey" FOREIGN KEY ("organizacionId", "bonificaProfesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Base y porcentaje solo en servicios; porcentaje entre 0 (excluido) y 100.
ALTER TABLE "VentaItem" ADD CONSTRAINT "VentaItem_comision" CHECK (COALESCE(
  ("tipo" = 'SERVICIO' OR ("precioEfectivo" IS NULL AND "comisionPct" IS NULL))
  AND ("precioEfectivo" IS NULL OR "precioEfectivo" >= 0)
  AND ("comisionPct" IS NULL OR ("comisionPct" > 0 AND "comisionPct" <= 100)), false));
-- Bonificado: un servicio a precio 0 con motivo. Sin bonificar, ni motivo ni profesional del trabajo original.
ALTER TABLE "VentaItem" ADD CONSTRAINT "VentaItem_bonificacion" CHECK (COALESCE(
  ("bonificado" AND "tipo" = 'SERVICIO' AND "precioUnitario" = 0 AND length(btrim("motivoBonificacion")) BETWEEN 3 AND 200)
  OR (NOT "bonificado" AND "motivoBonificacion" IS NULL AND "bonificaProfesionalId" IS NULL), false));

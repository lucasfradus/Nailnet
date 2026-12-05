-- L01 etapa 2 · Liquidación de comisiones (doc 33; definido con el usuario el 2026-12-05).
-- Una por profesional y sede, por fechas libres; se paga con un gasto «Comisiones» de la sede.

-- CreateEnum
CREATE TYPE "EstadoLiquidacion" AS ENUM ('CERRADA', 'PAGADA', 'ANULADA');

-- CreateEnum
CREATE TYPE "TipoLineaLiquidacion" AS ENUM ('COMISION', 'AJUSTE');

-- CreateTable
CREATE TABLE "LiquidacionComision" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "desde" DATE NOT NULL,
    "hasta" DATE NOT NULL,
    "estado" "EstadoLiquidacion" NOT NULL DEFAULT 'CERRADA',
    "total" DECIMAL(12,2) NOT NULL,
    "cerradaPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "pagadaEn" TIMESTAMP(3),
    "pagadaPorId" UUID,
    "medioPago" "MedioPagoGasto",
    "gastoId" UUID,
    "anuladaEn" TIMESTAMP(3),
    "anuladaPorId" UUID,
    "motivoAnulacion" TEXT,

    CONSTRAINT "LiquidacionComision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LineaLiquidacion" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "liquidacionId" UUID NOT NULL,
    "ventaItemId" UUID NOT NULL,
    "tipo" "TipoLineaLiquidacion" NOT NULL,
    "base" DECIMAL(12,2) NOT NULL,
    "porcentaje" DECIMAL(5,2) NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "vigente" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LineaLiquidacion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LiquidacionComision_gastoId_key" ON "LiquidacionComision"("gastoId");

-- CreateIndex
CREATE INDEX "LiquidacionComision_profesionalId_sedeId_hasta_idx" ON "LiquidacionComision"("profesionalId", "sedeId", "hasta");

-- CreateIndex
CREATE INDEX "LiquidacionComision_sedeId_createdAt_idx" ON "LiquidacionComision"("sedeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LiquidacionComision_organizacionId_id_key" ON "LiquidacionComision"("organizacionId", "id");

-- CreateIndex
CREATE INDEX "LineaLiquidacion_liquidacionId_idx" ON "LineaLiquidacion"("liquidacionId");

-- CreateIndex
CREATE INDEX "LineaLiquidacion_ventaItemId_idx" ON "LineaLiquidacion"("ventaItemId");

-- AddForeignKey
ALTER TABLE "LiquidacionComision" ADD CONSTRAINT "LiquidacionComision_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiquidacionComision" ADD CONSTRAINT "LiquidacionComision_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiquidacionComision" ADD CONSTRAINT "LiquidacionComision_gastoId_fkey" FOREIGN KEY ("gastoId") REFERENCES "Gasto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_organizacionId_liquidacionId_fkey" FOREIGN KEY ("organizacionId", "liquidacionId") REFERENCES "LiquidacionComision"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_ventaItemId_fkey" FOREIGN KEY ("ventaItemId") REFERENCES "VentaItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reglas no expresables en schema.prisma. COALESCE: un CHECK que evalúa a NULL se rechaza.
-- Período válido; total no negativo; cada estado con sus datos (pagada: cuándo, quién y el medio; anulada: cuándo,
-- quién y el motivo, y nunca después de pagada); el gasto solo en una pagada.
ALTER TABLE "LiquidacionComision" ADD CONSTRAINT "LiquidacionComision_forma" CHECK (COALESCE(
  "desde" <= "hasta" AND "total" >= 0
  AND (("estado" = 'PAGADA') = ("pagadaEn" IS NOT NULL AND "pagadaPorId" IS NOT NULL AND "medioPago" IS NOT NULL))
  AND (("estado" = 'ANULADA') = ("anuladaEn" IS NOT NULL AND "anuladaPorId" IS NOT NULL AND "motivoAnulacion" IS NOT NULL))
  AND ("gastoId" IS NULL OR "estado" = 'PAGADA'), false));

-- Una COMISION positiva y un AJUSTE negativo (que revierte una comisión), porcentaje de 0 a 100.
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_forma" CHECK (COALESCE(
  "base" >= 0 AND "porcentaje" > 0 AND "porcentaje" <= 100
  AND (("tipo" = 'COMISION' AND "monto" > 0) OR ("tipo" = 'AJUSTE' AND "monto" < 0)), false));

-- Un servicio se liquida una sola vez, y se ajusta una sola vez (entre las líneas vigentes).
CREATE UNIQUE INDEX "LineaLiquidacion_unica_vigente" ON "LineaLiquidacion"("ventaItemId", "tipo") WHERE "vigente";

-- Lo liquidado no se reescribe: de la liquidación solo cambian el estado y sus datos (CERRADA → PAGADA o
-- ANULADA); de una línea, solo `vigente` de true a false. Nada se borra.
CREATE FUNCTION liquidacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una liquidación no se borra: se anula'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."sedeId" IS DISTINCT FROM OLD."sedeId"
    OR NEW."profesionalId" IS DISTINCT FROM OLD."profesionalId" OR NEW."desde" IS DISTINCT FROM OLD."desde"
    OR NEW."hasta" IS DISTINCT FROM OLD."hasta" OR NEW."total" IS DISTINCT FROM OLD."total"
    OR NEW."cerradaPorId" IS DISTINCT FROM OLD."cerradaPorId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'Lo liquidado no cambia';
  END IF;
  IF OLD."estado" <> 'CERRADA' OR NEW."estado" = 'CERRADA' THEN
    RAISE EXCEPTION 'Solo una liquidación cerrada pasa a pagada o anulada';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "LiquidacionComision_inmutable" BEFORE UPDATE OR DELETE ON "LiquidacionComision"
  FOR EACH ROW EXECUTE FUNCTION liquidacion_inmutable();

CREATE FUNCTION linea_liquidacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una línea de liquidación no se borra'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."liquidacionId" IS DISTINCT FROM OLD."liquidacionId"
    OR NEW."ventaItemId" IS DISTINCT FROM OLD."ventaItemId" OR NEW."tipo" IS DISTINCT FROM OLD."tipo"
    OR NEW."base" IS DISTINCT FROM OLD."base" OR NEW."porcentaje" IS DISTINCT FROM OLD."porcentaje"
    OR NEW."monto" IS DISTINCT FROM OLD."monto" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR NOT (OLD."vigente" AND NOT NEW."vigente") THEN
    RAISE EXCEPTION 'De una línea de liquidación solo cambia vigente (de true a false, al anular)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "LineaLiquidacion_inmutable" BEFORE UPDATE OR DELETE ON "LineaLiquidacion"
  FOR EACH ROW EXECUTE FUNCTION linea_liquidacion_inmutable();

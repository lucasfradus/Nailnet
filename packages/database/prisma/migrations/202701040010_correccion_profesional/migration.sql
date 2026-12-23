-- Corregir quién hizo un servicio de una venta ya cobrada (doc 57, etapa 2). La venta no se edita: cada corrección es
-- un registro aparte, y la vigente dice a quién le corresponde el servicio y con qué porcentaje.

-- CreateTable
CREATE TABLE "CorreccionProfesional" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "ventaItemId" UUID NOT NULL,
    "numero" INTEGER NOT NULL,
    "deProfesionalId" UUID NOT NULL,
    "aProfesionalId" UUID NOT NULL,
    "comisionPct" DECIMAL(5,2),
    "motivo" TEXT NOT NULL,
    "corregidaPorId" UUID NOT NULL,
    "vigente" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorreccionProfesional_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "LineaLiquidacion" ADD COLUMN "correccionId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "CorreccionProfesional_ventaItemId_numero_key" ON "CorreccionProfesional"("ventaItemId", "numero");

-- CreateIndex
CREATE INDEX "CorreccionProfesional_organizacionId_sedeId_createdAt_idx" ON "CorreccionProfesional"("organizacionId", "sedeId", "createdAt");

-- CreateIndex
CREATE INDEX "CorreccionProfesional_aProfesionalId_idx" ON "CorreccionProfesional"("aProfesionalId");

-- CreateIndex
CREATE INDEX "CorreccionProfesional_deProfesionalId_idx" ON "CorreccionProfesional"("deProfesionalId");

-- CreateIndex
CREATE INDEX "LineaLiquidacion_correccionId_idx" ON "LineaLiquidacion"("correccionId");

-- AddForeignKey
ALTER TABLE "CorreccionProfesional" ADD CONSTRAINT "CorreccionProfesional_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorreccionProfesional" ADD CONSTRAINT "CorreccionProfesional_ventaItemId_fkey" FOREIGN KEY ("ventaItemId") REFERENCES "VentaItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorreccionProfesional" ADD CONSTRAINT "CorreccionProfesional_organizacionId_deProfesionalId_fkey" FOREIGN KEY ("organizacionId", "deProfesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorreccionProfesional" ADD CONSTRAINT "CorreccionProfesional_organizacionId_aProfesionalId_fkey" FOREIGN KEY ("organizacionId", "aProfesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_correccionId_fkey" FOREIGN KEY ("correccionId") REFERENCES "CorreccionProfesional"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reglas no expresables en schema.prisma. COALESCE: un CHECK que evalúa a NULL se rechaza.
ALTER TABLE "CorreccionProfesional" ADD CONSTRAINT "CorreccionProfesional_forma" CHECK (COALESCE(
  "deProfesionalId" <> "aProfesionalId" AND "numero" >= 1 AND char_length("motivo") BETWEEN 3 AND 200
  AND ("comisionPct" IS NULL OR ("comisionPct" > 0 AND "comisionPct" <= 100)), false));

-- Una sola corrección vigente por servicio vendido.
CREATE UNIQUE INDEX "CorreccionProfesional_unica_vigente" ON "CorreccionProfesional"("ventaItemId") WHERE "vigente";

-- Una corrección no se reescribe ni se borra: solo deja de estar vigente cuando otra la reemplaza.
CREATE FUNCTION correccion_profesional_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una corrección no se borra: se corrige de nuevo'; END IF;
  IF (to_jsonb(NEW) - 'vigente') IS DISTINCT FROM (to_jsonb(OLD) - 'vigente') OR NOT (OLD."vigente" AND NOT NEW."vigente") THEN
    RAISE EXCEPTION 'De una corrección solo cambia vigente (de true a false, al reemplazarla)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CorreccionProfesional_inmutable" BEFORE UPDATE OR DELETE ON "CorreccionProfesional"
  FOR EACH ROW EXECUTE FUNCTION correccion_profesional_inmutable();

-- Un servicio se liquida (y se ajusta) una sola vez POR ASIGNACIÓN: la original (sin corrección) y la de cada corrección.
DROP INDEX "LineaLiquidacion_unica_vigente";
CREATE UNIQUE INDEX "LineaLiquidacion_unica_vigente" ON "LineaLiquidacion"("ventaItemId", "tipo", COALESCE("correccionId", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "vigente";
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_correccion" CHECK ("correccionId" IS NULL OR "tipo"::text IN ('COMISION', 'AJUSTE'));

-- La corrección de una línea tampoco cambia.
CREATE OR REPLACE FUNCTION linea_liquidacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una línea de liquidación no se borra'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."liquidacionId" IS DISTINCT FROM OLD."liquidacionId"
    OR NEW."ventaItemId" IS DISTINCT FROM OLD."ventaItemId" OR NEW."adelantoId" IS DISTINCT FROM OLD."adelantoId"
    OR NEW."correccionId" IS DISTINCT FROM OLD."correccionId"
    OR NEW."tipo" IS DISTINCT FROM OLD."tipo"
    OR NEW."base" IS DISTINCT FROM OLD."base" OR NEW."porcentaje" IS DISTINCT FROM OLD."porcentaje"
    OR NEW."monto" IS DISTINCT FROM OLD."monto" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR NEW."desde" IS DISTINCT FROM OLD."desde" OR NEW."hasta" IS DISTINCT FROM OLD."hasta"
    OR NEW."cantidad" IS DISTINCT FROM OLD."cantidad" OR NEW."motivo" IS DISTINCT FROM OLD."motivo"
    OR NOT (OLD."vigente" AND NOT NEW."vigente") THEN
    RAISE EXCEPTION 'De una línea de liquidación solo cambia vigente (de true a false, al rechazar)';
  END IF;
  RETURN NEW;
END $$;

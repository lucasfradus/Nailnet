-- Aprobación de liquidaciones (doc 42, etapa 3; D28). Definido con el usuario el 2026-12-16:
--   la administración carga → PENDIENTE ─ el dueño aprueba → APROBADA ─ el dueño paga → PAGADA
--                                 └─ el dueño rechaza (con motivo) → RECHAZADA (también una aprobada sin pagar)
-- Lo ya cargado: CERRADA pasa a APROBADA (se aprueba con la fecha y la persona que la cerró) y ANULADA a RECHAZADA.

-- La forma y el trigger nombran los estados viejos: se sacan mientras cambia el tipo y se rehacen abajo.
ALTER TABLE "LiquidacionComision" DROP CONSTRAINT "LiquidacionComision_forma";
DROP TRIGGER "LiquidacionComision_inmutable" ON "LiquidacionComision";
ALTER TABLE "LiquidacionComision" ALTER COLUMN "estado" DROP DEFAULT;

-- Un tipo nuevo en vez de ADD VALUE: un valor agregado no se puede usar en la misma transacción.
ALTER TYPE "EstadoLiquidacion" RENAME TO "EstadoLiquidacion_viejo";
CREATE TYPE "EstadoLiquidacion" AS ENUM ('PENDIENTE', 'APROBADA', 'PAGADA', 'RECHAZADA');
ALTER TABLE "LiquidacionComision" ALTER COLUMN "estado" TYPE "EstadoLiquidacion" USING (
  CASE "estado"::text WHEN 'CERRADA' THEN 'APROBADA' WHEN 'ANULADA' THEN 'RECHAZADA' ELSE "estado"::text END
)::"EstadoLiquidacion";
ALTER TABLE "LiquidacionComision" ALTER COLUMN "estado" SET DEFAULT 'PENDIENTE';
DROP TYPE "EstadoLiquidacion_viejo";

ALTER TABLE "LiquidacionComision" RENAME COLUMN "cerradaPorId" TO "cargadaPorId";
ALTER TABLE "LiquidacionComision" RENAME COLUMN "anuladaEn" TO "rechazadaEn";
ALTER TABLE "LiquidacionComision" RENAME COLUMN "anuladaPorId" TO "rechazadaPorId";
ALTER TABLE "LiquidacionComision" RENAME COLUMN "motivoAnulacion" TO "motivoRechazo";
ALTER TABLE "LiquidacionComision" ADD COLUMN "aprobadaEn" TIMESTAMP(3), ADD COLUMN "aprobadaPorId" UUID;
UPDATE "LiquidacionComision" SET "aprobadaEn" = "createdAt", "aprobadaPorId" = "cargadaPorId" WHERE "estado" IN ('APROBADA', 'PAGADA');

-- La bandeja del dueño: las pendientes y las aprobadas sin pagar de sus sedes.
CREATE INDEX "LiquidacionComision_sedeId_estado_idx" ON "LiquidacionComision"("sedeId", "estado");

-- Cada estado con sus datos. Aprobada y pagada: cuándo y quién la aprobó (pendiente, nunca). Pagada: cuándo, quién
-- y el medio. Rechazada: cuándo, quién y el motivo (puede tener aprobación, si se rechazó aprobada). El gasto, solo
-- en una pagada.
ALTER TABLE "LiquidacionComision" ADD CONSTRAINT "LiquidacionComision_forma" CHECK (COALESCE(
  "desde" <= "hasta" AND "total" >= 0
  AND (("aprobadaEn" IS NULL) = ("aprobadaPorId" IS NULL))
  AND ("estado" NOT IN ('APROBADA', 'PAGADA') OR "aprobadaEn" IS NOT NULL)
  AND ("estado" <> 'PENDIENTE' OR "aprobadaEn" IS NULL)
  AND (("estado" = 'PAGADA') = ("pagadaEn" IS NOT NULL AND "pagadaPorId" IS NOT NULL AND "medioPago" IS NOT NULL))
  AND (("estado" = 'RECHAZADA') = ("rechazadaEn" IS NOT NULL AND "rechazadaPorId" IS NOT NULL AND "motivoRechazo" IS NOT NULL))
  AND ("gastoId" IS NULL OR "estado" = 'PAGADA'), false));

-- Lo liquidado no se reescribe. Solo cambian el estado y sus datos, por estos caminos:
-- PENDIENTE → APROBADA o RECHAZADA; APROBADA → PAGADA o RECHAZADA. Una aprobación no se reescribe. Nada se borra.
CREATE OR REPLACE FUNCTION liquidacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una liquidación no se borra: se rechaza'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."sedeId" IS DISTINCT FROM OLD."sedeId"
    OR NEW."profesionalId" IS DISTINCT FROM OLD."profesionalId" OR NEW."desde" IS DISTINCT FROM OLD."desde"
    OR NEW."hasta" IS DISTINCT FROM OLD."hasta" OR NEW."total" IS DISTINCT FROM OLD."total"
    OR NEW."cargadaPorId" IS DISTINCT FROM OLD."cargadaPorId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'Lo liquidado no cambia';
  END IF;
  IF OLD."aprobadaEn" IS NOT NULL AND (NEW."aprobadaEn" IS DISTINCT FROM OLD."aprobadaEn" OR NEW."aprobadaPorId" IS DISTINCT FROM OLD."aprobadaPorId") THEN
    RAISE EXCEPTION 'Una aprobación no cambia';
  END IF;
  IF NOT ((OLD."estado" = 'PENDIENTE' AND NEW."estado" IN ('APROBADA', 'RECHAZADA'))
       OR (OLD."estado" = 'APROBADA' AND NEW."estado" IN ('PAGADA', 'RECHAZADA'))) THEN
    RAISE EXCEPTION 'Una liquidación pendiente se aprueba o se rechaza; una aprobada se paga o se rechaza';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "LiquidacionComision_inmutable" BEFORE UPDATE OR DELETE ON "LiquidacionComision"
  FOR EACH ROW EXECUTE FUNCTION liquidacion_inmutable();

CREATE OR REPLACE FUNCTION linea_liquidacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una línea de liquidación no se borra'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."liquidacionId" IS DISTINCT FROM OLD."liquidacionId"
    OR NEW."ventaItemId" IS DISTINCT FROM OLD."ventaItemId" OR NEW."tipo" IS DISTINCT FROM OLD."tipo"
    OR NEW."base" IS DISTINCT FROM OLD."base" OR NEW."porcentaje" IS DISTINCT FROM OLD."porcentaje"
    OR NEW."monto" IS DISTINCT FROM OLD."monto" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR NOT (OLD."vigente" AND NOT NEW."vigente") THEN
    RAISE EXCEPTION 'De una línea de liquidación solo cambia vigente (de true a false, al rechazar)';
  END IF;
  RETURN NEW;
END $$;

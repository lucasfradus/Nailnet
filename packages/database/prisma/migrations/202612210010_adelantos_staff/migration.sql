-- Adelantos a cuenta de las comisiones (doc 42, etapa 4; D28, definido con el usuario el 2026-12-16).
-- La administración registra el adelanto (sale en el momento, con su gasto «Comisiones»); el staff confirma que lo
-- recibió o avisa que no. Solo los confirmados se descuentan en la liquidación, con líneas ADELANTO, hasta dejar el
-- total en 0: lo que no entra queda para la próxima.

CREATE TYPE "EstadoAdelanto" AS ENUM ('PENDIENTE', 'CONFIRMADO', 'NO_RECIBIDO', 'ANULADO');

CREATE TABLE "Adelanto" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "fecha" DATE NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "medioPago" "MedioPagoGasto" NOT NULL,
    "motivo" TEXT,
    "estado" "EstadoAdelanto" NOT NULL DEFAULT 'PENDIENTE',
    "gastoId" UUID NOT NULL,
    "entregadoPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "respondidoEn" TIMESTAMP(3),
    "anuladoEn" TIMESTAMP(3),
    "anuladoPorId" UUID,
    "motivoAnulacion" TEXT,

    CONSTRAINT "Adelanto_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Adelanto_gastoId_key" ON "Adelanto"("gastoId");
CREATE UNIQUE INDEX "Adelanto_organizacionId_id_key" ON "Adelanto"("organizacionId", "id");
CREATE INDEX "Adelanto_profesionalId_sedeId_fecha_idx" ON "Adelanto"("profesionalId", "sedeId", "fecha");
CREATE INDEX "Adelanto_sedeId_estado_idx" ON "Adelanto"("sedeId", "estado");

ALTER TABLE "Adelanto" ADD CONSTRAINT "Adelanto_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Adelanto" ADD CONSTRAINT "Adelanto_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Adelanto" ADD CONSTRAINT "Adelanto_gastoId_fkey" FOREIGN KEY ("gastoId") REFERENCES "Gasto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Monto positivo. Confirmado o «no lo recibí»: cuándo respondió el staff (pendiente, nunca). Anulado: cuándo, quién y
-- el motivo (puede haber respondido antes).
ALTER TABLE "Adelanto" ADD CONSTRAINT "Adelanto_forma" CHECK (COALESCE(
  "monto" > 0
  AND ("estado" NOT IN ('CONFIRMADO', 'NO_RECIBIDO') OR "respondidoEn" IS NOT NULL)
  AND ("estado" <> 'PENDIENTE' OR "respondidoEn" IS NULL)
  AND (("estado" = 'ANULADO') = ("anuladoEn" IS NOT NULL AND "anuladoPorId" IS NOT NULL AND "motivoAnulacion" IS NOT NULL)), false));

-- Lo entregado no cambia; solo el estado y sus datos, por estos caminos: PENDIENTE → CONFIRMADO, NO_RECIBIDO o
-- ANULADO; NO_RECIBIDO → CONFIRMADO o ANULADO; CONFIRMADO → ANULADO. Uno anulado no vuelve. Nada se borra.
CREATE FUNCTION adelanto_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un adelanto no se borra: se anula'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."sedeId" IS DISTINCT FROM OLD."sedeId"
    OR NEW."profesionalId" IS DISTINCT FROM OLD."profesionalId" OR NEW."fecha" IS DISTINCT FROM OLD."fecha"
    OR NEW."monto" IS DISTINCT FROM OLD."monto" OR NEW."medioPago" IS DISTINCT FROM OLD."medioPago"
    OR NEW."motivo" IS DISTINCT FROM OLD."motivo" OR NEW."gastoId" IS DISTINCT FROM OLD."gastoId"
    OR NEW."entregadoPorId" IS DISTINCT FROM OLD."entregadoPorId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'Lo entregado en un adelanto no cambia';
  END IF;
  IF NOT ((OLD."estado" = 'PENDIENTE' AND NEW."estado" IN ('CONFIRMADO', 'NO_RECIBIDO', 'ANULADO'))
       OR (OLD."estado" = 'NO_RECIBIDO' AND NEW."estado" IN ('CONFIRMADO', 'ANULADO'))
       OR (OLD."estado" = 'CONFIRMADO' AND NEW."estado" = 'ANULADO')) THEN
    RAISE EXCEPTION 'Ese cambio de estado del adelanto no está permitido';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Adelanto_inmutable" BEFORE UPDATE OR DELETE ON "Adelanto"
  FOR EACH ROW EXECUTE FUNCTION adelanto_inmutable();

-- Líneas ADELANTO en la liquidación. Un tipo nuevo en vez de ADD VALUE: un valor agregado no se puede usar en la
-- misma transacción (lo usa el CHECK de abajo).
ALTER TABLE "LineaLiquidacion" DROP CONSTRAINT "LineaLiquidacion_forma";
ALTER TYPE "TipoLineaLiquidacion" RENAME TO "TipoLineaLiquidacion_viejo";
CREATE TYPE "TipoLineaLiquidacion" AS ENUM ('COMISION', 'AJUSTE', 'ADELANTO');
ALTER TABLE "LineaLiquidacion" ALTER COLUMN "tipo" TYPE "TipoLineaLiquidacion" USING ("tipo"::text::"TipoLineaLiquidacion");
DROP TYPE "TipoLineaLiquidacion_viejo";

ALTER TABLE "LineaLiquidacion" ALTER COLUMN "ventaItemId" DROP NOT NULL, ALTER COLUMN "porcentaje" DROP NOT NULL, ADD COLUMN "adelantoId" UUID;
CREATE INDEX "LineaLiquidacion_adelantoId_idx" ON "LineaLiquidacion"("adelantoId");
CREATE UNIQUE INDEX "LineaLiquidacion_liquidacionId_adelantoId_key" ON "LineaLiquidacion"("liquidacionId", "adelantoId");
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_organizacionId_adelantoId_fkey" FOREIGN KEY ("organizacionId", "adelantoId") REFERENCES "Adelanto"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Una COMISION positiva y un AJUSTE negativo, de un servicio y con porcentaje de 0 a 100. Un ADELANTO, de un
-- adelanto: base = lo entregado, monto = la parte que se descuenta en esta liquidación (negativa, como mucho la base).
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_forma" CHECK (COALESCE(
  "base" >= 0 AND (
    ("tipo" IN ('COMISION', 'AJUSTE') AND "ventaItemId" IS NOT NULL AND "adelantoId" IS NULL
      AND "porcentaje" > 0 AND "porcentaje" <= 100
      AND (("tipo" = 'COMISION' AND "monto" > 0) OR ("tipo" = 'AJUSTE' AND "monto" < 0)))
    OR ("tipo" = 'ADELANTO' AND "adelantoId" IS NOT NULL AND "ventaItemId" IS NULL AND "porcentaje" IS NULL
      AND "monto" < 0 AND -"monto" <= "base")), false));

CREATE OR REPLACE FUNCTION linea_liquidacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una línea de liquidación no se borra'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."liquidacionId" IS DISTINCT FROM OLD."liquidacionId"
    OR NEW."ventaItemId" IS DISTINCT FROM OLD."ventaItemId" OR NEW."adelantoId" IS DISTINCT FROM OLD."adelantoId"
    OR NEW."tipo" IS DISTINCT FROM OLD."tipo"
    OR NEW."base" IS DISTINCT FROM OLD."base" OR NEW."porcentaje" IS DISTINCT FROM OLD."porcentaje"
    OR NEW."monto" IS DISTINCT FROM OLD."monto" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR NOT (OLD."vigente" AND NOT NEW."vigente") THEN
    RAISE EXCEPTION 'De una línea de liquidación solo cambia vigente (de true a false, al rechazar)';
  END IF;
  RETURN NEW;
END $$;

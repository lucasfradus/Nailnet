-- Sueldo mensual y por hora (doc 42, etapa 5; D28, definido con el usuario el 2026-12-16).
-- Cada persona del staff cobra en cada sede según su modalidad de pago vigente ese día: comisión (como hasta ahora,
-- también sin modalidad cargada), sueldo mensual (prorrateado por días), por hora (según las presencias del local)
-- o sueldo + comisión. La liquidación congela cada tramo en una línea SUELDO u HORAS, y admite un AJUSTE_MANUAL
-- (premio o descuento con motivo).

CREATE TYPE "TipoModalidadPago" AS ENUM ('COMISION', 'SUELDO', 'HORA', 'SUELDO_COMISION');

CREATE TABLE "ModalidadPagoStaff" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "tipo" "TipoModalidadPago" NOT NULL,
    "sueldoMensual" DECIMAL(12,2),
    "tarifaHora" DECIMAL(12,2),
    "desde" DATE NOT NULL,
    "creadaPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModalidadPagoStaff_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ModalidadPagoStaff_organizacionId_id_key" ON "ModalidadPagoStaff"("organizacionId", "id");
CREATE INDEX "ModalidadPagoStaff_profesionalId_sedeId_desde_idx" ON "ModalidadPagoStaff"("profesionalId", "sedeId", "desde");
ALTER TABLE "ModalidadPagoStaff" ADD CONSTRAINT "ModalidadPagoStaff_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ModalidadPagoStaff" ADD CONSTRAINT "ModalidadPagoStaff_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- El importe que corresponde al tipo, y ningún otro.
ALTER TABLE "ModalidadPagoStaff" ADD CONSTRAINT "ModalidadPagoStaff_forma" CHECK (COALESCE(
  ("tipo" = 'COMISION' AND "sueldoMensual" IS NULL AND "tarifaHora" IS NULL)
  OR ("tipo" IN ('SUELDO', 'SUELDO_COMISION') AND "sueldoMensual" > 0 AND "tarifaHora" IS NULL)
  OR ("tipo" = 'HORA' AND "tarifaHora" > 0 AND "sueldoMensual" IS NULL), false));

-- Un cambio de modalidad es una fila nueva con su fecha: lo cargado no se edita ni se borra.
CREATE FUNCTION modalidad_pago_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Una modalidad de pago no se edita ni se borra: se carga otra desde una fecha';
END $$;
CREATE TRIGGER "ModalidadPagoStaff_inmutable" BEFORE UPDATE OR DELETE ON "ModalidadPagoStaff"
  FOR EACH ROW EXECUTE FUNCTION modalidad_pago_inmutable();

-- Líneas SUELDO, HORAS y AJUSTE_MANUAL. Un tipo nuevo en vez de ADD VALUE: lo usa el CHECK de abajo.
ALTER TABLE "LineaLiquidacion" DROP CONSTRAINT "LineaLiquidacion_forma";
ALTER TYPE "TipoLineaLiquidacion" RENAME TO "TipoLineaLiquidacion_viejo";
CREATE TYPE "TipoLineaLiquidacion" AS ENUM ('COMISION', 'AJUSTE', 'ADELANTO', 'SUELDO', 'HORAS', 'AJUSTE_MANUAL');
ALTER TABLE "LineaLiquidacion" ALTER COLUMN "tipo" TYPE "TipoLineaLiquidacion" USING ("tipo"::text::"TipoLineaLiquidacion");
DROP TYPE "TipoLineaLiquidacion_viejo";

ALTER TABLE "LineaLiquidacion" ADD COLUMN "desde" DATE, ADD COLUMN "hasta" DATE, ADD COLUMN "cantidad" INTEGER, ADD COLUMN "motivo" TEXT;

-- COMISION, AJUSTE y ADELANTO como antes (sin los datos nuevos). SUELDO: un tramo de un mes (base = sueldo mensual,
-- cantidad = días, monto ≤ base). HORAS: un día (base = tarifa por hora, cantidad = minutos). AJUSTE_MANUAL: premio
-- (positivo) o descuento (negativo) con motivo; base = el importe sin signo.
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_forma" CHECK (COALESCE(
  "base" >= 0 AND (
    ("tipo" IN ('COMISION', 'AJUSTE', 'ADELANTO') AND "desde" IS NULL AND "hasta" IS NULL AND "cantidad" IS NULL AND "motivo" IS NULL AND (
      ("tipo" IN ('COMISION', 'AJUSTE') AND "ventaItemId" IS NOT NULL AND "adelantoId" IS NULL
        AND "porcentaje" > 0 AND "porcentaje" <= 100
        AND (("tipo" = 'COMISION' AND "monto" > 0) OR ("tipo" = 'AJUSTE' AND "monto" < 0)))
      OR ("tipo" = 'ADELANTO' AND "adelantoId" IS NOT NULL AND "ventaItemId" IS NULL AND "porcentaje" IS NULL
        AND "monto" < 0 AND -"monto" <= "base")))
    OR ("tipo" IN ('SUELDO', 'HORAS', 'AJUSTE_MANUAL') AND "ventaItemId" IS NULL AND "adelantoId" IS NULL AND "porcentaje" IS NULL AND (
      ("tipo" = 'SUELDO' AND "base" > 0 AND "desde" IS NOT NULL AND "hasta" >= "desde"
        AND date_trunc('month', "desde") = date_trunc('month', "hasta")
        AND "cantidad" = ("hasta" - "desde" + 1) AND "monto" > 0 AND "monto" <= "base" AND "motivo" IS NULL)
      OR ("tipo" = 'HORAS' AND "base" > 0 AND "desde" IS NOT NULL AND "hasta" = "desde" AND "cantidad" > 0
        AND "monto" >= 0 AND "motivo" IS NULL)
      OR ("tipo" = 'AJUSTE_MANUAL' AND "desde" IS NULL AND "hasta" IS NULL AND "cantidad" IS NULL
        AND "motivo" IS NOT NULL AND "monto" <> 0 AND "base" = abs("monto"))))), false));

CREATE OR REPLACE FUNCTION linea_liquidacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una línea de liquidación no se borra'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."liquidacionId" IS DISTINCT FROM OLD."liquidacionId"
    OR NEW."ventaItemId" IS DISTINCT FROM OLD."ventaItemId" OR NEW."adelantoId" IS DISTINCT FROM OLD."adelantoId"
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

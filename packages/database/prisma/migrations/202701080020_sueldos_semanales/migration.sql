-- Sueldos semanales (doc 62, D37; reunión del 2026-12-28): comisión con mínimo garantizado por semana, hora + comisión y
-- sueldo semanal; tolerancia por llegada tarde; arranque y frecuencia de la liquidación por sede; banco en el legajo.

ALTER TABLE "ModalidadPagoStaff" ADD COLUMN "importeSemanal" DECIMAL(12,2), ADD COLUMN "toleranciaMinutos" INTEGER, ADD COLUMN "hasta" DATE;

-- El importe que corresponde al tipo, y ningún otro. Tolerancia: solo si importa a qué hora llegó. Fin: solo el mínimo.
ALTER TABLE "ModalidadPagoStaff" DROP CONSTRAINT "ModalidadPagoStaff_forma";
ALTER TABLE "ModalidadPagoStaff" ADD CONSTRAINT "ModalidadPagoStaff_forma" CHECK (COALESCE(
  (
    ("tipo" = 'COMISION' AND "sueldoMensual" IS NULL AND "tarifaHora" IS NULL AND "importeSemanal" IS NULL)
    OR ("tipo" IN ('SUELDO', 'SUELDO_COMISION') AND "sueldoMensual" > 0 AND "tarifaHora" IS NULL AND "importeSemanal" IS NULL)
    OR ("tipo" IN ('HORA', 'HORA_COMISION') AND "tarifaHora" > 0 AND "sueldoMensual" IS NULL AND "importeSemanal" IS NULL)
    OR ("tipo" IN ('MINIMO_SEMANAL', 'SUELDO_SEMANAL') AND "importeSemanal" > 0 AND "sueldoMensual" IS NULL AND "tarifaHora" IS NULL)
  )
  AND ("toleranciaMinutos" IS NULL OR ("toleranciaMinutos" BETWEEN 1 AND 240 AND "tipo" IN ('HORA', 'HORA_COMISION', 'MINIMO_SEMANAL')))
  AND ("hasta" IS NULL OR ("hasta" >= "desde" AND "tipo" = 'MINIMO_SEMANAL')), false));

-- SUELDO_SEMANAL: un tramo de una semana (base = sueldo semanal, cantidad = días). MINIMO: la diferencia hasta el mínimo
-- de una semana (base = mínimo de esa semana, cantidad = minutos de jornada que faltaron, motivo = la cuenta). Es 0 si
-- ganaron las comisiones, y negativa si el mínimo ya había cubierto comisiones que se liquidan después. HORAS: puede
-- llevar una nota (la llegada tarde y si entró en la tolerancia).
ALTER TABLE "LineaLiquidacion" DROP CONSTRAINT "LineaLiquidacion_forma";
ALTER TABLE "LineaLiquidacion" ADD CONSTRAINT "LineaLiquidacion_forma" CHECK (COALESCE(
  "base" >= 0 AND (
    ("tipo" IN ('COMISION', 'AJUSTE', 'ADELANTO') AND "desde" IS NULL AND "hasta" IS NULL AND "cantidad" IS NULL AND "motivo" IS NULL AND (
      ("tipo" IN ('COMISION', 'AJUSTE') AND "ventaItemId" IS NOT NULL AND "adelantoId" IS NULL
        AND "porcentaje" > 0 AND "porcentaje" <= 100
        AND (("tipo" = 'COMISION' AND "monto" > 0) OR ("tipo" = 'AJUSTE' AND "monto" < 0)))
      OR ("tipo" = 'ADELANTO' AND "adelantoId" IS NOT NULL AND "ventaItemId" IS NULL AND "porcentaje" IS NULL
        AND "monto" < 0 AND -"monto" <= "base")))
    OR ("tipo" IN ('SUELDO', 'SUELDO_SEMANAL', 'MINIMO', 'HORAS', 'AJUSTE_MANUAL') AND "ventaItemId" IS NULL AND "adelantoId" IS NULL AND "porcentaje" IS NULL AND (
      ("tipo" = 'SUELDO' AND "base" > 0 AND "desde" IS NOT NULL AND "hasta" >= "desde"
        AND date_trunc('month', "desde") = date_trunc('month', "hasta")
        AND "cantidad" = ("hasta" - "desde" + 1) AND "monto" > 0 AND "monto" <= "base" AND "motivo" IS NULL)
      OR ("tipo" = 'SUELDO_SEMANAL' AND "base" > 0 AND "desde" IS NOT NULL AND "hasta" >= "desde"
        AND date_trunc('week', "desde") = date_trunc('week', "hasta")
        AND "cantidad" = ("hasta" - "desde" + 1) AND "monto" >= 0 AND "monto" <= "base" AND "motivo" IS NULL)
      OR ("tipo" = 'MINIMO' AND "desde" IS NOT NULL AND "hasta" >= "desde"
        AND date_trunc('week', "desde") = date_trunc('week', "hasta")
        AND "cantidad" >= 0 AND "monto" <= "base" AND "motivo" IS NOT NULL)
      OR ("tipo" = 'HORAS' AND "base" > 0 AND "desde" IS NOT NULL AND "hasta" = "desde" AND "cantidad" > 0
        AND "monto" >= 0)
      OR ("tipo" = 'AJUSTE_MANUAL' AND "desde" IS NULL AND "hasta" IS NULL AND "cantidad" IS NULL
        AND "motivo" IS NOT NULL AND "monto" <> 0 AND "base" = abs("monto"))))), false));

CREATE TYPE "FrecuenciaLiquidacion" AS ENUM ('SEMANAL', 'MENSUAL');
ALTER TABLE "ConfiguracionSede" ADD COLUMN "liquidacionDesde" DATE, ADD COLUMN "liquidacionFrecuencia" "FrecuenciaLiquidacion";

ALTER TABLE "LegajoStaff" ADD COLUMN "banco" TEXT;

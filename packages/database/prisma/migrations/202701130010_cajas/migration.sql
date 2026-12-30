-- Cajas de la sede (D42, doc 66): Oficina, Aportes y una por posnet o cuenta digital, con comisión del proveedor,
-- acreditación, cashback, pases, y el pago de una liquidación en partes. Aditiva: la caja de recepción no cambia.

-- CreateEnum
CREATE TYPE "TipoCuenta" AS ENUM ('RECEPCION', 'EFECTIVO', 'APORTES', 'DIGITAL');

-- CreateEnum
CREATE TYPE "TipoMovimientoCuenta" AS ENUM ('COBRO', 'COMISION', 'CASHBACK', 'GASTO', 'PASE', 'APORTE', 'AJUSTE', 'REVERSO');

-- CreateEnum
CREATE TYPE "CashbackSobre" AS ENUM ('SALIDAS', 'COBROS');

-- AlterTable
ALTER TABLE "MovimientoCaja" ADD COLUMN     "paseId" UUID;

-- CreateTable
CREATE TABLE "CuentaSede" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "nombre" TEXT NOT NULL,
    "tipo" "TipoCuenta" NOT NULL,
    "activa" BOOLEAN NOT NULL DEFAULT true,
    "orden" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CuentaSede_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CondicionCuenta" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "cuentaId" UUID NOT NULL,
    "desde" DATE NOT NULL,
    "cashbackPct" DECIMAL(5,2) NOT NULL,
    "cashbackSobre" "CashbackSobre" NOT NULL,
    "creadaPorId" UUID NOT NULL,
    "orden" SERIAL NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CondicionCuenta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CondicionMedioPago" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "medioPagoId" UUID NOT NULL,
    "cuentaId" UUID,
    "desde" DATE NOT NULL,
    "comisionPct" DECIMAL(5,2) NOT NULL,
    "acreditacionDias" INTEGER NOT NULL,
    "creadaPorId" UUID NOT NULL,
    "orden" SERIAL NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CondicionMedioPago_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaseCuenta" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "origenId" UUID NOT NULL,
    "destinoId" UUID NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "motivo" TEXT NOT NULL,
    "fecha" DATE NOT NULL,
    "revierteId" UUID,
    "registradoPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaseCuenta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MovimientoCuenta" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "cuentaId" UUID NOT NULL,
    "tipo" "TipoMovimientoCuenta" NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "fecha" DATE NOT NULL,
    "disponibleDesde" DATE NOT NULL,
    "porcentaje" DECIMAL(5,2),
    "motivo" TEXT,
    "aportante" TEXT,
    "cobroId" UUID,
    "pagoId" UUID,
    "gastoId" UUID,
    "paseId" UUID,
    "revierteId" UUID,
    "origenId" UUID,
    "registradoPorId" UUID NOT NULL,
    "orden" SERIAL NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MovimientoCuenta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PagoLiquidacion" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "liquidacionId" UUID NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "medioPago" "MedioPagoGasto" NOT NULL,
    "cuentaId" UUID,
    "gastoId" UUID NOT NULL,
    "registradoPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PagoLiquidacion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CuentaSede_sedeId_orden_idx" ON "CuentaSede"("sedeId", "orden");

-- CreateIndex
CREATE UNIQUE INDEX "CuentaSede_organizacionId_id_key" ON "CuentaSede"("organizacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CuentaSede_organizacionId_sedeId_id_key" ON "CuentaSede"("organizacionId", "sedeId", "id");

-- CreateIndex
CREATE INDEX "CondicionCuenta_cuentaId_desde_idx" ON "CondicionCuenta"("cuentaId", "desde");

-- CreateIndex
CREATE INDEX "CondicionMedioPago_medioPagoId_desde_idx" ON "CondicionMedioPago"("medioPagoId", "desde");

-- CreateIndex
CREATE INDEX "PaseCuenta_sedeId_createdAt_idx" ON "PaseCuenta"("sedeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaseCuenta_organizacionId_id_key" ON "PaseCuenta"("organizacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PaseCuenta_organizacionId_revierteId_key" ON "PaseCuenta"("organizacionId", "revierteId");

-- CreateIndex
CREATE INDEX "MovimientoCuenta_cuentaId_orden_idx" ON "MovimientoCuenta"("cuentaId", "orden");

-- CreateIndex
CREATE INDEX "MovimientoCuenta_origenId_idx" ON "MovimientoCuenta"("origenId");

-- CreateIndex
CREATE UNIQUE INDEX "MovimientoCuenta_organizacionId_id_key" ON "MovimientoCuenta"("organizacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MovimientoCuenta_organizacionId_cobroId_key" ON "MovimientoCuenta"("organizacionId", "cobroId");

-- CreateIndex
CREATE UNIQUE INDEX "MovimientoCuenta_pagoId_key" ON "MovimientoCuenta"("pagoId");

-- CreateIndex
CREATE UNIQUE INDEX "MovimientoCuenta_organizacionId_gastoId_key" ON "MovimientoCuenta"("organizacionId", "gastoId");

-- CreateIndex
CREATE UNIQUE INDEX "MovimientoCuenta_organizacionId_revierteId_key" ON "MovimientoCuenta"("organizacionId", "revierteId");

-- CreateIndex
CREATE INDEX "PagoLiquidacion_liquidacionId_idx" ON "PagoLiquidacion"("liquidacionId");

-- CreateIndex
CREATE UNIQUE INDEX "PagoLiquidacion_organizacionId_gastoId_key" ON "PagoLiquidacion"("organizacionId", "gastoId");

-- AddForeignKey
ALTER TABLE "MovimientoCaja" ADD CONSTRAINT "MovimientoCaja_organizacionId_paseId_fkey" FOREIGN KEY ("organizacionId", "paseId") REFERENCES "PaseCuenta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CuentaSede" ADD CONSTRAINT "CuentaSede_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CondicionCuenta" ADD CONSTRAINT "CondicionCuenta_organizacionId_cuentaId_fkey" FOREIGN KEY ("organizacionId", "cuentaId") REFERENCES "CuentaSede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CondicionMedioPago" ADD CONSTRAINT "CondicionMedioPago_organizacionId_sedeId_medioPagoId_fkey" FOREIGN KEY ("organizacionId", "sedeId", "medioPagoId") REFERENCES "MedioPagoSede"("organizacionId", "sedeId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CondicionMedioPago" ADD CONSTRAINT "CondicionMedioPago_organizacionId_sedeId_cuentaId_fkey" FOREIGN KEY ("organizacionId", "sedeId", "cuentaId") REFERENCES "CuentaSede"("organizacionId", "sedeId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaseCuenta" ADD CONSTRAINT "PaseCuenta_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaseCuenta" ADD CONSTRAINT "PaseCuenta_organizacionId_sedeId_origenId_fkey" FOREIGN KEY ("organizacionId", "sedeId", "origenId") REFERENCES "CuentaSede"("organizacionId", "sedeId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaseCuenta" ADD CONSTRAINT "PaseCuenta_organizacionId_sedeId_destinoId_fkey" FOREIGN KEY ("organizacionId", "sedeId", "destinoId") REFERENCES "CuentaSede"("organizacionId", "sedeId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaseCuenta" ADD CONSTRAINT "PaseCuenta_organizacionId_revierteId_fkey" FOREIGN KEY ("organizacionId", "revierteId") REFERENCES "PaseCuenta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_organizacionId_sedeId_cuentaId_fkey" FOREIGN KEY ("organizacionId", "sedeId", "cuentaId") REFERENCES "CuentaSede"("organizacionId", "sedeId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_organizacionId_cobroId_fkey" FOREIGN KEY ("organizacionId", "cobroId") REFERENCES "CobroVenta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_pagoId_fkey" FOREIGN KEY ("pagoId") REFERENCES "Pago"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_organizacionId_gastoId_fkey" FOREIGN KEY ("organizacionId", "gastoId") REFERENCES "Gasto"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_organizacionId_paseId_fkey" FOREIGN KEY ("organizacionId", "paseId") REFERENCES "PaseCuenta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_organizacionId_revierteId_fkey" FOREIGN KEY ("organizacionId", "revierteId") REFERENCES "MovimientoCuenta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_organizacionId_origenId_fkey" FOREIGN KEY ("organizacionId", "origenId") REFERENCES "MovimientoCuenta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PagoLiquidacion" ADD CONSTRAINT "PagoLiquidacion_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PagoLiquidacion" ADD CONSTRAINT "PagoLiquidacion_organizacionId_liquidacionId_fkey" FOREIGN KEY ("organizacionId", "liquidacionId") REFERENCES "LiquidacionComision"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PagoLiquidacion" ADD CONSTRAINT "PagoLiquidacion_organizacionId_sedeId_cuentaId_fkey" FOREIGN KEY ("organizacionId", "sedeId", "cuentaId") REFERENCES "CuentaSede"("organizacionId", "sedeId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PagoLiquidacion" ADD CONSTRAINT "PagoLiquidacion_organizacionId_gastoId_fkey" FOREIGN KEY ("organizacionId", "gastoId") REFERENCES "Gasto"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Reglas no expresables en schema.prisma. COALESCE: un CHECK que evalúa a NULL se rechaza. ───
CREATE UNIQUE INDEX "CuentaSede_sede_nombre" ON "CuentaSede"("sedeId", lower("nombre"));
CREATE UNIQUE INDEX "CuentaSede_una_recepcion" ON "CuentaSede"("sedeId") WHERE "tipo" = 'RECEPCION';
ALTER TABLE "CuentaSede" ADD CONSTRAINT "CuentaSede_valores" CHECK (COALESCE(
  length(btrim("nombre")) BETWEEN 1 AND 40 AND "orden" >= 0 AND ("activa" OR "tipo" <> 'RECEPCION'), false));
ALTER TABLE "CondicionCuenta" ADD CONSTRAINT "CondicionCuenta_valores" CHECK (COALESCE("cashbackPct" BETWEEN 0 AND 100, false));
ALTER TABLE "CondicionMedioPago" ADD CONSTRAINT "CondicionMedioPago_valores" CHECK (COALESCE(
  "comisionPct" BETWEEN 0 AND 100 AND "acreditacionDias" BETWEEN 0 AND 60, false));
ALTER TABLE "PaseCuenta" ADD CONSTRAINT "PaseCuenta_forma" CHECK (COALESCE(
  "monto" > 0 AND "origenId" <> "destinoId" AND length(btrim("motivo")) BETWEEN 5 AND 300, false));
ALTER TABLE "PagoLiquidacion" ADD CONSTRAINT "PagoLiquidacion_monto" CHECK (COALESCE("monto" > 0, false));

-- Una caja no se borra ni cambia de tipo o de sede: se desactiva.
CREATE FUNCTION "cuenta_estable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una caja no se borra: desactivala'; END IF;
  IF (NEW."tipo", NEW."sedeId", NEW."organizacionId") IS DISTINCT FROM (OLD."tipo", OLD."sedeId", OLD."organizacionId") THEN
    RAISE EXCEPTION 'El tipo y la sede de una caja no cambian';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CuentaSede_estable" BEFORE UPDATE OR DELETE ON "CuentaSede" FOR EACH ROW EXECUTE FUNCTION "cuenta_estable"();
CREATE TRIGGER "CondicionCuenta_inmutable" BEFORE UPDATE OR DELETE ON "CondicionCuenta" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "CondicionMedioPago_inmutable" BEFORE UPDATE OR DELETE ON "CondicionMedioPago" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "PaseCuenta_inmutable" BEFORE UPDATE OR DELETE ON "PaseCuenta" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "MovimientoCuenta_inmutable" BEFORE UPDATE OR DELETE ON "MovimientoCuenta" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "PagoLiquidacion_inmutable" BEFORE UPDATE OR DELETE ON "PagoLiquidacion" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();

-- Signo y origen según el tipo.
ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_forma" CHECK (COALESCE("disponibleDesde" >= "fecha"
  AND ("porcentaje" IS NOT NULL) = ("tipo" IN ('COMISION', 'CASHBACK'))
  AND ("aportante" IS NOT NULL) = ("tipo" = 'APORTE')
  AND ("revierteId" IS NOT NULL) = ("tipo" = 'REVERSO')
  AND CASE "tipo"
    WHEN 'COBRO' THEN "monto" > 0 AND num_nonnulls("cobroId", "pagoId") = 1 AND num_nonnulls("gastoId", "paseId", "origenId") = 0
    WHEN 'COMISION' THEN "monto" < 0 AND "origenId" IS NOT NULL AND num_nonnulls("cobroId", "pagoId", "gastoId", "paseId") = 0
    WHEN 'CASHBACK' THEN "monto" > 0 AND "origenId" IS NOT NULL AND num_nonnulls("cobroId", "pagoId", "gastoId", "paseId") = 0
    WHEN 'GASTO' THEN "monto" < 0 AND "gastoId" IS NOT NULL AND num_nonnulls("cobroId", "pagoId", "paseId", "origenId") = 0
    WHEN 'PASE' THEN "monto" <> 0 AND "paseId" IS NOT NULL AND num_nonnulls("cobroId", "pagoId", "gastoId", "origenId") = 0
    WHEN 'APORTE' THEN "monto" > 0 AND length(btrim("aportante")) BETWEEN 2 AND 80 AND num_nonnulls("cobroId", "pagoId", "gastoId", "paseId", "origenId") = 0
    WHEN 'AJUSTE' THEN "monto" <> 0 AND length(btrim("motivo")) BETWEEN 5 AND 300 AND num_nonnulls("cobroId", "pagoId", "gastoId", "paseId", "origenId") = 0
    WHEN 'REVERSO' THEN "monto" <> 0 AND length(btrim("motivo")) BETWEEN 5 AND 500
    ELSE false END, false));

-- La caja de recepción no tiene movimientos acá, el reverso niega al original en la misma caja, y una salida
-- (gasto o pase) no saca más de lo disponible. Bloquea la fila de la caja: dos salidas a la vez se serializan.
CREATE FUNCTION "movimiento_cuenta_coherente"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cuenta RECORD;
  original RECORD;
  disponible NUMERIC;
BEGIN
  IF NEW."tipo" IN ('GASTO', 'PASE') AND NEW."monto" < 0 THEN
    SELECT * INTO cuenta FROM "CuentaSede" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."cuentaId" FOR UPDATE;
    SELECT COALESCE(sum("monto"), 0) INTO disponible FROM "MovimientoCuenta" WHERE "cuentaId" = NEW."cuentaId" AND "disponibleDesde" <= NEW."fecha";
    IF disponible + NEW."monto" < 0 THEN RAISE EXCEPTION 'La caja no tiene saldo disponible suficiente'; END IF;
  ELSE
    SELECT * INTO cuenta FROM "CuentaSede" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."cuentaId";
  END IF;
  IF cuenta."tipo" = 'RECEPCION' THEN RAISE EXCEPTION 'El efectivo de recepción se registra en su caja'; END IF;
  IF NEW."tipo" = 'REVERSO' THEN
    SELECT * INTO original FROM "MovimientoCuenta" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."revierteId";
    IF NOT FOUND OR original."tipo" = 'REVERSO' OR original."cuentaId" <> NEW."cuentaId" OR original."monto" <> -NEW."monto" THEN
      RAISE EXCEPTION 'El reverso no corresponde al movimiento original';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "MovimientoCuenta_coherente" BEFORE INSERT ON "MovimientoCuenta" FOR EACH ROW EXECUTE FUNCTION "movimiento_cuenta_coherente"();

-- Al confirmar la transacción, un pase sacó de una caja exactamente lo que entró en la otra.
CREATE FUNCTION "pase_completo"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  patas RECORD;
BEGIN
  SELECT count(*) AS n, COALESCE(sum(m."monto"), 0) AS total, COALESCE(max(m."monto"), 0) AS entra INTO patas FROM (
    SELECT "monto" FROM "MovimientoCuenta" WHERE "organizacionId" = NEW."organizacionId" AND "paseId" = NEW."id"
    UNION ALL
    SELECT "monto" FROM "MovimientoCaja" WHERE "organizacionId" = NEW."organizacionId" AND "paseId" = NEW."id") AS m;
  IF patas.n <> 2 OR patas.total <> 0 OR patas.entra <> NEW."monto" THEN
    RAISE EXCEPTION 'El pase no tiene su salida y su entrada';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "PaseCuenta_completo" AFTER INSERT ON "PaseCuenta" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "pase_completo"();

-- Los pagos de una liquidación nunca superan su total. Uno cuyo gasto se anuló no cuenta.
CREATE FUNCTION "pago_liquidacion_coherente"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  liq RECORD;
  gasto RECORD;
  pagado NUMERIC;
BEGIN
  SELECT * INTO liq FROM "LiquidacionComision" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."liquidacionId" FOR UPDATE;
  IF NOT FOUND OR liq."sedeId" <> NEW."sedeId" OR liq."estado" <> 'APROBADA' THEN
    RAISE EXCEPTION 'Solo se paga una liquidación aprobada de la sede';
  END IF;
  SELECT * INTO gasto FROM "Gasto" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."gastoId";
  IF NOT FOUND OR gasto."sedeId" <> NEW."sedeId" OR gasto."tipo" <> 'GASTO' OR gasto."monto" <> NEW."monto" OR gasto."medioPago" <> NEW."medioPago" THEN
    RAISE EXCEPTION 'El pago no corresponde a su gasto';
  END IF;
  SELECT COALESCE(sum(p."monto"), 0) INTO pagado FROM "PagoLiquidacion" p
    WHERE p."liquidacionId" = NEW."liquidacionId" AND NOT EXISTS (SELECT 1 FROM "Gasto" r WHERE r."organizacionId" = p."organizacionId" AND r."revierteId" = p."gastoId");
  IF pagado + NEW."monto" > liq."total" THEN RAISE EXCEPTION 'Los pagos superan el total de la liquidación'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PagoLiquidacion_coherente" BEFORE INSERT ON "PagoLiquidacion" FOR EACH ROW EXECUTE FUNCTION "pago_liquidacion_coherente"();

-- Cada sede nace con sus tres cajas básicas. Las digitales se suman desde la pantalla.
CREATE FUNCTION "cuentas_iniciales"(org UUID, sede UUID) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "CuentaSede" ("id", "organizacionId", "sedeId", "nombre", "tipo", "orden", "updatedAt")
  SELECT gen_random_uuid(), org, sede, c.nombre, c.tipo::"TipoCuenta", c.orden, CURRENT_TIMESTAMP
  FROM (VALUES ('Recepción', 'RECEPCION', 0), ('Oficina', 'EFECTIVO', 1), ('Aportes', 'APORTES', 2)) AS c(nombre, tipo, orden);
$$;
CREATE FUNCTION "sede_cuentas"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "cuentas_iniciales"(NEW."organizacionId", NEW."id");
  RETURN NULL;
END;
$$;
CREATE TRIGGER "Sede_cuentas" AFTER INSERT ON "Sede" FOR EACH ROW EXECUTE FUNCTION "sede_cuentas"();
SELECT "cuentas_iniciales"(s."organizacionId", s."id") FROM "Sede" s;

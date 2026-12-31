-- Doc 68 (D44) · Cancelar desde el mail y saldo a favor de la clienta. Aditiva: la versión anterior sigue andando
-- mientras se publica la nueva.

-- El plazo pasa de horas a minutos sin perder lo cargado. La columna en horas queda sin uso.
ALTER TABLE "ConfiguracionOrganizacion" ADD COLUMN "cancelacionOnlineMinutos" INTEGER;
UPDATE "ConfiguracionOrganizacion" SET "cancelacionOnlineMinutos" = "cancelacionOnlineHoras" * 60 WHERE "cancelacionOnlineHoras" IS NOT NULL;
ALTER TABLE "ConfiguracionOrganizacion" ADD CONSTRAINT "ConfiguracionOrganizacion_cancelacion_minutos"
  CHECK ("cancelacionOnlineMinutos" IS NULL OR "cancelacionOnlineMinutos" BETWEEN 0 AND 10080);

-- Lo que la venta cobra con saldo a favor. No es un cobro: esa plata ya entró cuando se pagó la seña.
ALTER TABLE "Venta" ADD COLUMN "saldoAFavor" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "Venta" ADD CONSTRAINT "Venta_saldo_a_favor" CHECK ("saldoAFavor" >= 0 AND "anticipo" + "saldoAFavor" <= "total");

CREATE TYPE "TipoMovimientoSaldoFavor" AS ENUM ('ACREDITACION', 'USO', 'DEVOLUCION_USO', 'RETIRO');
CREATE TABLE "MovimientoSaldoFavor" (
  "id" UUID NOT NULL,
  "organizacionId" UUID NOT NULL,
  "sedeId" UUID NOT NULL,
  "clienteId" UUID NOT NULL,
  "tipo" "TipoMovimientoSaldoFavor" NOT NULL,
  "monto" DECIMAL(12,2) NOT NULL,
  "pagoId" UUID,
  "reservaId" UUID,
  "acreditacionId" UUID,
  "ventaId" UUID,
  "revierteId" UUID,
  "motivo" TEXT,
  "registradoPorId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MovimientoSaldoFavor_pkey" PRIMARY KEY ("id")
);
-- Una seña se acredita una sola vez y un uso se devuelve una sola vez.
CREATE UNIQUE INDEX "MovimientoSaldoFavor_pagoId_key" ON "MovimientoSaldoFavor"("pagoId");
CREATE UNIQUE INDEX "MovimientoSaldoFavor_revierteId_key" ON "MovimientoSaldoFavor"("revierteId");
CREATE INDEX "MovimientoSaldoFavor_clienteId_sedeId_idx" ON "MovimientoSaldoFavor"("clienteId", "sedeId");
CREATE INDEX "MovimientoSaldoFavor_acreditacionId_idx" ON "MovimientoSaldoFavor"("acreditacionId");
CREATE INDEX "MovimientoSaldoFavor_ventaId_idx" ON "MovimientoSaldoFavor"("ventaId");
CREATE INDEX "MovimientoSaldoFavor_reservaId_idx" ON "MovimientoSaldoFavor"("reservaId");
ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_organizacionId_clienteId_fkey" FOREIGN KEY ("organizacionId", "clienteId") REFERENCES "Cliente"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_pagoId_fkey" FOREIGN KEY ("pagoId") REFERENCES "Pago"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_organizacionId_reservaId_fkey" FOREIGN KEY ("organizacionId", "reservaId") REFERENCES "Reserva"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_acreditacionId_fkey" FOREIGN KEY ("acreditacionId") REFERENCES "MovimientoSaldoFavor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_organizacionId_ventaId_fkey" FOREIGN KEY ("organizacionId", "ventaId") REFERENCES "Venta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_revierteId_fkey" FOREIGN KEY ("revierteId") REFERENCES "MovimientoSaldoFavor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MovimientoSaldoFavor" ADD CONSTRAINT "MovimientoSaldoFavor_forma" CHECK (COALESCE(CASE "tipo"
  WHEN 'ACREDITACION' THEN "monto" > 0 AND "pagoId" IS NOT NULL AND "reservaId" IS NOT NULL AND num_nonnulls("acreditacionId", "ventaId", "revierteId") = 0
  WHEN 'USO' THEN "monto" < 0 AND "acreditacionId" IS NOT NULL AND "ventaId" IS NOT NULL AND num_nonnulls("pagoId", "reservaId", "revierteId") = 0
  WHEN 'DEVOLUCION_USO' THEN "monto" > 0 AND "acreditacionId" IS NOT NULL AND "ventaId" IS NOT NULL AND "revierteId" IS NOT NULL AND num_nonnulls("pagoId", "reservaId") = 0
  WHEN 'RETIRO' THEN "monto" < 0 AND "acreditacionId" IS NOT NULL AND length(btrim("motivo")) BETWEEN 5 AND 300 AND num_nonnulls("pagoId", "reservaId", "ventaId", "revierteId") = 0
  ELSE false END, false));
CREATE TRIGGER "MovimientoSaldoFavor_inmutable" BEFORE UPDATE OR DELETE ON "MovimientoSaldoFavor" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();

-- Cada seña acreditada es un saldo aparte y nunca queda en negativo. La fila de la acreditación se bloquea: dos
-- cobros a la vez se serializan y el segundo ve lo que dejó el primero.
CREATE FUNCTION "saldo_favor_coherente"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pago RECORD;
  credito RECORD;
  original RECORD;
  venta RECORD;
  resto NUMERIC;
BEGIN
  IF NEW."tipo" = 'ACREDITACION' THEN
    SELECT * INTO pago FROM "Pago" WHERE "id" = NEW."pagoId" FOR UPDATE;
    IF NOT FOUND OR pago."organizacionId" <> NEW."organizacionId" OR pago."sedeId" <> NEW."sedeId" OR pago."estado" <> 'APROBADO' OR pago."monto" <> NEW."monto" THEN
      RAISE EXCEPTION 'El saldo a favor no corresponde a una seña aprobada de la sede';
    END IF;
    IF EXISTS (SELECT 1 FROM "Venta" WHERE "pagoAnticipoId" = NEW."pagoId" AND "estado" <> 'ANULADA') THEN
      RAISE EXCEPTION 'La seña ya se aplicó a una venta';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "Reserva" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."reservaId" AND "clienteId" = NEW."clienteId" AND "sedeId" = NEW."sedeId") THEN
      RAISE EXCEPTION 'El turno cancelado no es de la clienta';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO credito FROM "MovimientoSaldoFavor" WHERE "id" = NEW."acreditacionId" FOR UPDATE;
  IF NOT FOUND OR credito."tipo" <> 'ACREDITACION' OR credito."organizacionId" <> NEW."organizacionId" OR credito."sedeId" <> NEW."sedeId" OR credito."clienteId" <> NEW."clienteId" THEN
    RAISE EXCEPTION 'El movimiento no corresponde a un saldo a favor de la clienta en la sede';
  END IF;
  IF NEW."tipo" = 'DEVOLUCION_USO' THEN
    SELECT * INTO original FROM "MovimientoSaldoFavor" WHERE "id" = NEW."revierteId";
    IF NOT FOUND OR original."tipo" <> 'USO' OR original."acreditacionId" <> NEW."acreditacionId" OR original."ventaId" <> NEW."ventaId" OR original."monto" <> -NEW."monto" THEN
      RAISE EXCEPTION 'La devolución no corresponde al uso original';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."tipo" = 'USO' THEN
    SELECT v."estado", v."sedeId", r."clienteId" INTO venta FROM "Venta" v LEFT JOIN "Reserva" r ON r."organizacionId" = v."organizacionId" AND r."id" = v."reservaId"
      WHERE v."organizacionId" = NEW."organizacionId" AND v."id" = NEW."ventaId";
    IF NOT FOUND OR venta."estado" <> 'PENDIENTE' OR venta."sedeId" <> NEW."sedeId" OR venta."clienteId" IS DISTINCT FROM NEW."clienteId" THEN
      RAISE EXCEPTION 'El saldo a favor solo se usa en una venta pendiente de la clienta en la sede';
    END IF;
  END IF;
  SELECT credito."monto" + COALESCE(sum("monto"), 0) INTO resto FROM "MovimientoSaldoFavor" WHERE "acreditacionId" = NEW."acreditacionId";
  IF resto + NEW."monto" < 0 THEN
    RAISE EXCEPTION 'El saldo a favor no alcanza';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "MovimientoSaldoFavor_coherente" BEFORE INSERT ON "MovimientoSaldoFavor" FOR EACH ROW EXECUTE FUNCTION "saldo_favor_coherente"();

-- Al confirmar la transacción, lo descontado del saldo es exactamente lo que dice la venta (cero si se anuló).
CREATE FUNCTION "venta_saldo_favor_completo"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  id_venta UUID;
  venta RECORD;
  usado NUMERIC;
BEGIN
  IF TG_TABLE_NAME = 'Venta' THEN id_venta := NEW."id"; ELSE id_venta := NEW."ventaId"; END IF;
  IF id_venta IS NULL THEN RETURN NULL; END IF;
  SELECT "estado", "saldoAFavor" INTO venta FROM "Venta" WHERE "id" = id_venta;
  SELECT COALESCE(-sum("monto"), 0) INTO usado FROM "MovimientoSaldoFavor" WHERE "ventaId" = id_venta;
  IF usado <> (CASE WHEN venta."estado" = 'ANULADA' THEN 0 ELSE venta."saldoAFavor" END) THEN
    RAISE EXCEPTION 'El saldo a favor de la venta no coincide con sus movimientos';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "Venta_saldo_favor_completo" AFTER INSERT OR UPDATE ON "Venta" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "venta_saldo_favor_completo"();
CREATE CONSTRAINT TRIGGER "MovimientoSaldoFavor_venta_completo" AFTER INSERT ON "MovimientoSaldoFavor" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "venta_saldo_favor_completo"();

-- Las reglas de la venta y del cobro (202610150010) suman el saldo a favor a lo ya cubierto. Una seña que pasó a
-- saldo a favor deja de servir como anticipo.
CREATE OR REPLACE FUNCTION "venta_alta"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pago RECORD;
BEGIN
  IF NEW."estado" <> 'PENDIENTE' THEN
    RAISE EXCEPTION 'Una venta nace pendiente';
  END IF;
  IF NEW."reservaId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Reserva" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."reservaId" AND "sedeId" = NEW."sedeId") THEN
    RAISE EXCEPTION 'La reserva es de otra sede';
  END IF;
  IF NEW."pagoAnticipoId" IS NOT NULL THEN
    SELECT * INTO pago FROM "Pago" WHERE "id" = NEW."pagoAnticipoId";
    IF NOT FOUND OR pago."organizacionId" <> NEW."organizacionId" OR pago."sedeId" <> NEW."sedeId" OR pago."estado" <> 'APROBADO' OR pago."monto" <> NEW."anticipo" THEN
      RAISE EXCEPTION 'El anticipo no corresponde a un pago aprobado de la sede';
    END IF;
    IF EXISTS (SELECT 1 FROM "MovimientoSaldoFavor" WHERE "pagoId" = NEW."pagoAnticipoId") THEN
      RAISE EXCEPTION 'La seña ya pasó a saldo a favor';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "venta_transicion"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cobrado NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una venta no se borra: se anula (solo inserción)';
  END IF;
  IF (NEW."id", NEW."organizacionId", NEW."sedeId", NEW."reservaId", NEW."fecha", NEW."subtotal", NEW."descuento", NEW."total", NEW."anticipo",
      NEW."pagoAnticipoId", NEW."saldoAFavor", NEW."claveIdempotencia", NEW."registradoPorId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."organizacionId", OLD."sedeId", OLD."reservaId", OLD."fecha", OLD."subtotal", OLD."descuento", OLD."total", OLD."anticipo",
      OLD."pagoAnticipoId", OLD."saldoAFavor", OLD."claveIdempotencia", OLD."registradoPorId", OLD."createdAt") THEN
    RAISE EXCEPTION 'Los datos de una venta no se editan (solo inserción)';
  END IF;
  IF NOT ((OLD."estado" = 'PENDIENTE' AND NEW."estado" IN ('COMPLETADA', 'ANULADA')) OR (OLD."estado" = 'COMPLETADA' AND NEW."estado" = 'ANULADA')) THEN
    RAISE EXCEPTION 'Transición de venta inválida: % → %', OLD."estado", NEW."estado";
  END IF;
  IF OLD."completadaEn" IS NOT NULL AND NEW."completadaEn" IS DISTINCT FROM OLD."completadaEn" THEN
    RAISE EXCEPTION 'La fecha de completada no cambia';
  END IF;
  IF NEW."estado" = 'COMPLETADA' THEN
    SELECT COALESCE(sum("monto"), 0) INTO cobrado FROM "CobroVenta" WHERE "organizacionId" = NEW."organizacionId" AND "ventaId" = NEW."id";
    IF NEW."anticipo" + NEW."saldoAFavor" + cobrado <> NEW."total" THEN
      RAISE EXCEPTION 'La venta no está cobrada por completo';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "cobro_coherente"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  venta RECORD;
  original RECORD;
  cobrado NUMERIC;
BEGIN
  SELECT * INTO venta FROM "Venta" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."ventaId" FOR UPDATE;
  IF NOT FOUND OR venta."sedeId" <> NEW."sedeId" THEN
    RAISE EXCEPTION 'El cobro no corresponde a una venta de la sede';
  END IF;
  IF NEW."tipo" = 'COBRO' THEN
    IF venta."estado" <> 'PENDIENTE' THEN
      RAISE EXCEPTION 'La venta no admite cobros (está %)', venta."estado";
    END IF;
    SELECT COALESCE(sum("monto"), 0) INTO cobrado FROM "CobroVenta" WHERE "organizacionId" = NEW."organizacionId" AND "ventaId" = NEW."ventaId";
    IF venta."anticipo" + venta."saldoAFavor" + cobrado + NEW."monto" > venta."total" THEN
      RAISE EXCEPTION 'El cobro supera el saldo de la venta';
    END IF;
  ELSE
    IF venta."estado" = 'ANULADA' THEN
      RAISE EXCEPTION 'La venta ya está anulada';
    END IF;
    SELECT * INTO original FROM "CobroVenta" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."revierteId";
    IF NOT FOUND OR original."tipo" <> 'COBRO' OR original."ventaId" <> NEW."ventaId" OR original."medio" <> NEW."medio" OR original."monto" <> -NEW."monto" THEN
      RAISE EXCEPTION 'El reverso no corresponde al cobro original';
    END IF;
  END IF;
  IF NEW."cajaId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Caja" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."cajaId" AND "sedeId" = NEW."sedeId" AND "estado" = 'ABIERTA') THEN
    RAISE EXCEPTION 'La caja del cobro no está abierta en la sede';
  END IF;
  RETURN NEW;
END;
$$;

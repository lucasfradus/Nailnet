-- Packs de sesiones (doc 69, D45): pagas y bonificadas de un servicio, personales, de la sede donde se compraron y
-- con vigencia desde el primer turno. Todo aditivo: la versión anterior sigue andando mientras se aplica.

-- CreateEnum
CREATE TYPE "EstadoSesionPack" AS ENUM ('RESERVADA', 'USADA', 'PERDIDA', 'LIBERADA');

-- AlterEnum
ALTER TYPE "TipoItemVenta" ADD VALUE 'PACK';

-- AlterTable
ALTER TABLE "CorreccionProfesional" ALTER COLUMN "deProfesionalId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "Pack" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "nombre" TEXT NOT NULL,
    "servicioId" UUID NOT NULL,
    "sesionesPagas" INTEGER NOT NULL,
    "sesionesBonificadas" INTEGER NOT NULL DEFAULT 0,
    "precio" DECIMAL(12,2) NOT NULL,
    "vigenciaDias" INTEGER NOT NULL,
    "comisionSesionPct" DECIMAL(5,2),
    "comisionVentaPct" DECIMAL(5,2),
    "reservableOnline" BOOLEAN NOT NULL DEFAULT false,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PackCliente" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "clienteId" UUID NOT NULL,
    "packId" UUID NOT NULL,
    "nombre" TEXT NOT NULL,
    "servicioId" UUID NOT NULL,
    "sesionesPagas" INTEGER NOT NULL,
    "sesionesBonificadas" INTEGER NOT NULL,
    "precio" DECIMAL(12,2) NOT NULL,
    "vigenciaDias" INTEGER NOT NULL,
    "comisionSesionPct" DECIMAL(5,2),
    "comisionVentaPct" DECIMAL(5,2),
    "desdePortal" BOOLEAN NOT NULL DEFAULT false,
    "ventaId" UUID,
    "creadoPorId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "anuladoEn" TIMESTAMP(3),
    "motivoAnulacion" TEXT,

    CONSTRAINT "PackCliente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SesionPack" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "packClienteId" UUID NOT NULL,
    "numero" INTEGER NOT NULL,
    "estado" "EstadoSesionPack" NOT NULL,
    "reservaId" UUID NOT NULL,
    "reservaItemId" UUID,
    "inicio" TIMESTAMP(3) NOT NULL,
    "ventaItemId" UUID,
    "motivo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SesionPack_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Pack_organizacionId_id_key" ON "Pack"("organizacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Pack_sedeId_nombre_key" ON "Pack"("sedeId", "nombre");

-- CreateIndex
CREATE INDEX "PackCliente_organizacionId_clienteId_idx" ON "PackCliente"("organizacionId", "clienteId");

-- CreateIndex
CREATE INDEX "PackCliente_sedeId_createdAt_idx" ON "PackCliente"("sedeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PackCliente_organizacionId_id_key" ON "PackCliente"("organizacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PackCliente_organizacionId_ventaId_key" ON "PackCliente"("organizacionId", "ventaId");

-- CreateIndex
CREATE UNIQUE INDEX "SesionPack_ventaItemId_key" ON "SesionPack"("ventaItemId");

-- CreateIndex
CREATE INDEX "SesionPack_packClienteId_idx" ON "SesionPack"("packClienteId");

-- CreateIndex
CREATE INDEX "SesionPack_reservaId_idx" ON "SesionPack"("reservaId");

-- AddForeignKey
ALTER TABLE "Pack" ADD CONSTRAINT "Pack_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pack" ADD CONSTRAINT "Pack_organizacionId_servicioId_fkey" FOREIGN KEY ("organizacionId", "servicioId") REFERENCES "Servicio"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackCliente" ADD CONSTRAINT "PackCliente_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackCliente" ADD CONSTRAINT "PackCliente_organizacionId_clienteId_fkey" FOREIGN KEY ("organizacionId", "clienteId") REFERENCES "Cliente"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackCliente" ADD CONSTRAINT "PackCliente_organizacionId_packId_fkey" FOREIGN KEY ("organizacionId", "packId") REFERENCES "Pack"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackCliente" ADD CONSTRAINT "PackCliente_organizacionId_servicioId_fkey" FOREIGN KEY ("organizacionId", "servicioId") REFERENCES "Servicio"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackCliente" ADD CONSTRAINT "PackCliente_organizacionId_ventaId_fkey" FOREIGN KEY ("organizacionId", "ventaId") REFERENCES "Venta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SesionPack" ADD CONSTRAINT "SesionPack_organizacionId_packClienteId_fkey" FOREIGN KEY ("organizacionId", "packClienteId") REFERENCES "PackCliente"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SesionPack" ADD CONSTRAINT "SesionPack_organizacionId_reservaId_fkey" FOREIGN KEY ("organizacionId", "reservaId") REFERENCES "Reserva"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SesionPack" ADD CONSTRAINT "SesionPack_reservaItemId_fkey" FOREIGN KEY ("reservaItemId") REFERENCES "ReservaItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SesionPack" ADD CONSTRAINT "SesionPack_ventaItemId_fkey" FOREIGN KEY ("ventaItemId") REFERENCES "VentaItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Reglas no expresables en schema.prisma. COALESCE: un CHECK que evalúa a NULL se rechaza.

-- El pack es un ítem más de la venta: sin turno, servicio ni producto. Con profesional, es quien cobra la comisión de
-- la venta. El valor nuevo del enum se compara como texto: no se puede usar en la migración que lo agrega.
ALTER TABLE "VentaItem" DROP CONSTRAINT "VentaItem_forma";
ALTER TABLE "VentaItem" ADD CONSTRAINT "VentaItem_forma" CHECK (COALESCE(
  (("tipo"::text = 'SERVICIO' AND "servicioId" IS NOT NULL AND "profesionalId" IS NOT NULL AND "productoId" IS NULL AND "cantidad" = 1)
    OR ("tipo"::text = 'PRODUCTO' AND "productoId" IS NOT NULL AND "reservaItemId" IS NULL AND "servicioId" IS NULL AND "profesionalId" IS NULL AND "cantidad" > 0)
    OR ("tipo"::text = 'GIFT_CARD' AND "productoId" IS NULL AND "reservaItemId" IS NULL AND "servicioId" IS NULL AND "profesionalId" IS NULL AND "cantidad" = 1)
    OR ("tipo"::text = 'PACK' AND "productoId" IS NULL AND "reservaItemId" IS NULL AND "servicioId" IS NULL AND "cantidad" = 1))
  AND ("precioLista" IS NULL OR "precioLista" >= 0)
  AND "precioUnitario" >= 0 AND "subtotal" >= 0 AND "posicion" >= 0 AND length(btrim("descripcion")) BETWEEN 1 AND 300, false));
ALTER TABLE "VentaItem" DROP CONSTRAINT "VentaItem_comision";
ALTER TABLE "VentaItem" ADD CONSTRAINT "VentaItem_comision" CHECK (COALESCE(
  ("tipo"::text IN ('SERVICIO', 'PACK') OR ("precioEfectivo" IS NULL AND "comisionPct" IS NULL))
  AND ("precioEfectivo" IS NULL OR "precioEfectivo" >= 0)
  AND ("comisionPct" IS NULL OR ("comisionPct" > 0 AND "comisionPct" <= 100)), false));

-- La venta de un pack puede no corresponderle a nadie: la administración la asigna después.
ALTER TABLE "CorreccionProfesional" DROP CONSTRAINT "CorreccionProfesional_forma";
ALTER TABLE "CorreccionProfesional" ADD CONSTRAINT "CorreccionProfesional_forma" CHECK (COALESCE(
  "deProfesionalId" IS DISTINCT FROM "aProfesionalId" AND "numero" >= 1 AND char_length("motivo") BETWEEN 3 AND 200
  AND ("comisionPct" IS NULL OR ("comisionPct" > 0 AND "comisionPct" <= 100)), false));

ALTER TABLE "Pack" ADD CONSTRAINT "Pack_forma" CHECK (COALESCE(
  length(btrim("nombre")) BETWEEN 1 AND 80 AND "sesionesPagas" BETWEEN 1 AND 50 AND "sesionesBonificadas" BETWEEN 0 AND 50
  AND "precio" > 0 AND "vigenciaDias" BETWEEN 1 AND 1095
  AND ("comisionSesionPct" IS NULL OR ("comisionSesionPct" > 0 AND "comisionSesionPct" <= 100))
  AND ("comisionVentaPct" IS NULL OR ("comisionVentaPct" > 0 AND "comisionVentaPct" <= 100)), false));

ALTER TABLE "PackCliente" ADD CONSTRAINT "PackCliente_forma" CHECK (COALESCE(
  "sesionesPagas" BETWEEN 1 AND 50 AND "sesionesBonificadas" BETWEEN 0 AND 50 AND "precio" > 0 AND "vigenciaDias" BETWEEN 1 AND 1095
  AND ("comisionSesionPct" IS NULL OR ("comisionSesionPct" > 0 AND "comisionSesionPct" <= 100))
  AND ("comisionVentaPct" IS NULL OR ("comisionVentaPct" > 0 AND "comisionVentaPct" <= 100))
  -- Sin cobrar solo puede estar el del portal (o uno anulado).
  AND ("ventaId" IS NOT NULL OR "desdePortal" OR "anuladoEn" IS NOT NULL)
  AND ("anuladoEn" IS NULL) = ("motivoAnulacion" IS NULL), false));
-- Un solo pack del portal sin pagar por clienta y sede.
CREATE UNIQUE INDEX "PackCliente_un_impago" ON "PackCliente"("sedeId", "clienteId") WHERE "ventaId" IS NULL AND "anuladoEn" IS NULL;

-- Las condiciones del pack comprado no cambian. Solo se cobra (o se descobra, al anular la venta) y se anula una vez.
CREATE FUNCTION pack_cliente_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un pack no se borra: se anula'; END IF;
  IF (to_jsonb(NEW) - 'ventaId' - 'anuladoEn' - 'motivoAnulacion') IS DISTINCT FROM (to_jsonb(OLD) - 'ventaId' - 'anuladoEn' - 'motivoAnulacion') THEN
    RAISE EXCEPTION 'Las condiciones de un pack comprado no cambian';
  END IF;
  IF OLD."anuladoEn" IS NOT NULL THEN RAISE EXCEPTION 'El pack está anulado'; END IF;
  IF OLD."ventaId" IS NOT NULL AND NEW."ventaId" IS NOT NULL AND OLD."ventaId" <> NEW."ventaId" THEN RAISE EXCEPTION 'El pack ya se cobró en otra venta'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PackCliente_inmutable" BEFORE UPDATE OR DELETE ON "PackCliente" FOR EACH ROW EXECUTE FUNCTION pack_cliente_inmutable();

-- No puede haber una sesión de más: cada número se usa una vez, y no pasa del total del pack (trigger).
CREATE UNIQUE INDEX "SesionPack_numero_unico" ON "SesionPack"("packClienteId", "numero") WHERE "estado" <> 'LIBERADA';
CREATE UNIQUE INDEX "SesionPack_turno_unico" ON "SesionPack"("reservaItemId") WHERE "estado" <> 'LIBERADA';
ALTER TABLE "SesionPack" ADD CONSTRAINT "SesionPack_forma" CHECK (COALESCE(
  "numero" >= 1 AND ("ventaItemId" IS NULL OR "estado" = 'USADA') AND ("motivo" IS NULL OR char_length("motivo") BETWEEN 3 AND 300), false));

CREATE FUNCTION sesion_pack_coherente() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "PackCliente"%ROWTYPE; r "Reserva"%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una sesión de pack no se borra: se libera'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (OLD."id", OLD."organizacionId", OLD."packClienteId", OLD."numero", OLD."createdAt") IS DISTINCT FROM (NEW."id", NEW."organizacionId", NEW."packClienteId", NEW."numero", NEW."createdAt") THEN
      RAISE EXCEPTION 'La sesión no cambia de pack ni de número';
    END IF;
    IF NEW."estado" <> OLD."estado" AND NOT (
      (OLD."estado" = 'RESERVADA' AND NEW."estado" IN ('USADA', 'PERDIDA', 'LIBERADA'))
      OR (OLD."estado" IN ('USADA', 'PERDIDA') AND NEW."estado" = 'LIBERADA')) THEN
      RAISE EXCEPTION 'Cambio de estado de sesión no permitido';
    END IF;
    -- Solo una sesión reservada se muda de turno (al reprogramar).
    IF NEW."reservaId" <> OLD."reservaId" AND OLD."estado" <> 'RESERVADA' THEN RAISE EXCEPTION 'Solo se muda una sesión reservada'; END IF;
  END IF;
  SELECT * INTO p FROM "PackCliente" WHERE "id" = NEW."packClienteId";
  IF NEW."numero" > p."sesionesPagas" + p."sesionesBonificadas" THEN RAISE EXCEPTION 'El pack no tiene tantas sesiones'; END IF;
  IF TG_OP = 'INSERT' OR NEW."reservaId" <> OLD."reservaId" THEN
    SELECT * INTO r FROM "Reserva" WHERE "id" = NEW."reservaId";
    -- Personal y solo en su sede.
    IF r."clienteId" IS DISTINCT FROM p."clienteId" OR r."sedeId" <> p."sedeId" THEN RAISE EXCEPTION 'El pack es personal y se usa en la sede donde se compró'; END IF;
    IF p."anuladoEn" IS NOT NULL THEN RAISE EXCEPTION 'El pack está anulado'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "SesionPack_coherente" BEFORE INSERT OR UPDATE OR DELETE ON "SesionPack" FOR EACH ROW EXECUTE FUNCTION sesion_pack_coherente();

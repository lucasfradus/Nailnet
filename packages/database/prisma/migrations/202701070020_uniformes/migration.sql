-- Doc 61 (D36): uniformes del staff sobre el Stock existente. Cada prenda y talle es un producto global.
CREATE TYPE "PrendaUniforme" AS ENUM ('AMBO', 'PANTALON');
CREATE TYPE "TalleUniforme" AS ENUM ('XS', 'S', 'M', 'L', 'XL', 'XXL');
CREATE TYPE "TipoBajaUniforme" AS ENUM ('DEVOLUCION', 'DESCARTE', 'ROTURA', 'PERDIDA');

-- ─── Prendas: productos con prenda y talle ───────────────────────────────────
ALTER TABLE "Producto" ADD COLUMN "prenda" "PrendaUniforme", ADD COLUMN "talle" "TalleUniforme";
ALTER TABLE "Producto" ADD CONSTRAINT "Producto_uniforme" CHECK (("prenda" IS NULL) = ("talle" IS NULL)
  AND ("prenda" IS NULL OR ("sedeId" IS NULL AND "unidad" = 'UNIDAD' AND NOT "vendible" AND "activo")));
CREATE UNIQUE INDEX "Producto_organizacionId_prenda_talle_key" ON "Producto"("organizacionId", "prenda", "talle");

CREATE FUNCTION "producto_prenda_fija"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."prenda" IS DISTINCT FROM OLD."prenda" OR NEW."talle" IS DISTINCT FROM OLD."talle" THEN
    RAISE EXCEPTION 'La prenda y el talle de un producto no cambian';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Producto_prenda_fija" BEFORE UPDATE ON "Producto" FOR EACH ROW EXECUTE FUNCTION "producto_prenda_fija"();

-- Crea las prendas que falten en una organización. Si el nombre ya lo usa otro producto, se distingue con un sufijo.
CREATE FUNCTION "asegurar_prendas_uniforme"(org UUID) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "Producto" ("id", "organizacionId", "nombre", "unidad", "vendible", "activo", "prenda", "talle", "updatedAt")
  SELECT gen_random_uuid(), org, CASE WHEN EXISTS (SELECT 1 FROM "Producto" x WHERE x."organizacionId" = org AND x."nombre" = v.nombre) THEN v.nombre || ' (uniforme)' ELSE v.nombre END,
    'UNIDAD', false, true, v.prenda, v.talle, CURRENT_TIMESTAMP
  FROM (SELECT p AS prenda, t AS talle, CASE p WHEN 'AMBO' THEN 'Ambo ' ELSE 'Pantalón ' END || t::text AS nombre
        FROM unnest(enum_range(NULL::"PrendaUniforme")) p, unnest(enum_range(NULL::"TalleUniforme")) t) v
  WHERE NOT EXISTS (SELECT 1 FROM "Producto" x WHERE x."organizacionId" = org AND x."prenda" = v.prenda AND x."talle" = v.talle)
  ON CONFLICT DO NOTHING
$$;
SELECT "asegurar_prendas_uniforme"("id") FROM "Organizacion";

-- ─── Entregas, anulaciones y bajas ───────────────────────────────────────────
CREATE TABLE "EntregaUniforme" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "fecha" DATE NOT NULL,
    "anterior" BOOLEAN NOT NULL DEFAULT false,
    "nota" TEXT,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EntregaUniforme_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EntregaUniforme_organizacionId_id_key" ON "EntregaUniforme"("organizacionId", "id");
CREATE INDEX "EntregaUniforme_profesionalId_fecha_idx" ON "EntregaUniforme"("profesionalId", "fecha");
CREATE INDEX "EntregaUniforme_sedeId_fecha_idx" ON "EntregaUniforme"("sedeId", "fecha");
ALTER TABLE "EntregaUniforme" ADD CONSTRAINT "EntregaUniforme_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EntregaUniforme" ADD CONSTRAINT "EntregaUniforme_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EntregaUniforme" ADD CONSTRAINT "EntregaUniforme_nota" CHECK ("nota" IS NULL OR char_length("nota") BETWEEN 1 AND 300);

CREATE TABLE "EntregaUniformeItem" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "entregaId" UUID NOT NULL,
    "productoId" UUID NOT NULL,
    "cantidad" INTEGER NOT NULL,

    CONSTRAINT "EntregaUniformeItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EntregaUniformeItem_organizacionId_id_key" ON "EntregaUniformeItem"("organizacionId", "id");
CREATE UNIQUE INDEX "EntregaUniformeItem_entregaId_productoId_key" ON "EntregaUniformeItem"("entregaId", "productoId");
ALTER TABLE "EntregaUniformeItem" ADD CONSTRAINT "EntregaUniformeItem_organizacionId_entregaId_fkey" FOREIGN KEY ("organizacionId", "entregaId") REFERENCES "EntregaUniforme"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EntregaUniformeItem" ADD CONSTRAINT "EntregaUniformeItem_organizacionId_productoId_fkey" FOREIGN KEY ("organizacionId", "productoId") REFERENCES "Producto"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EntregaUniformeItem" ADD CONSTRAINT "EntregaUniformeItem_cantidad" CHECK ("cantidad" BETWEEN 1 AND 20);

CREATE TABLE "AnulacionEntregaUniforme" (
    "entregaId" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "motivo" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnulacionEntregaUniforme_pkey" PRIMARY KEY ("entregaId")
);
CREATE UNIQUE INDEX "AnulacionEntregaUniforme_organizacionId_entregaId_key" ON "AnulacionEntregaUniforme"("organizacionId", "entregaId");
ALTER TABLE "AnulacionEntregaUniforme" ADD CONSTRAINT "AnulacionEntregaUniforme_organizacionId_entregaId_fkey" FOREIGN KEY ("organizacionId", "entregaId") REFERENCES "EntregaUniforme"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AnulacionEntregaUniforme" ADD CONSTRAINT "AnulacionEntregaUniforme_motivo" CHECK (char_length("motivo") BETWEEN 3 AND 300);

CREATE TABLE "BajaUniforme" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "entregaItemId" UUID NOT NULL,
    "tipo" "TipoBajaUniforme" NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "fecha" DATE NOT NULL,
    "motivo" TEXT,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BajaUniforme_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BajaUniforme_organizacionId_id_key" ON "BajaUniforme"("organizacionId", "id");
CREATE INDEX "BajaUniforme_entregaItemId_idx" ON "BajaUniforme"("entregaItemId");
ALTER TABLE "BajaUniforme" ADD CONSTRAINT "BajaUniforme_organizacionId_entregaItemId_fkey" FOREIGN KEY ("organizacionId", "entregaItemId") REFERENCES "EntregaUniformeItem"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BajaUniforme" ADD CONSTRAINT "BajaUniforme_forma" CHECK ("cantidad" > 0 AND ("motivo" IS NULL OR char_length("motivo") BETWEEN 3 AND 300)
  AND ("tipo" IN ('DEVOLUCION', 'DESCARTE') OR "motivo" IS NOT NULL));

-- Las entregas son de prendas.
CREATE FUNCTION "entrega_item_es_prenda"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Producto" WHERE "id" = NEW."productoId" AND "prenda" IS NOT NULL) THEN
    RAISE EXCEPTION 'Solo se entregan prendas de uniforme';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EntregaUniformeItem_prenda" BEFORE INSERT ON "EntregaUniformeItem" FOR EACH ROW EXECUTE FUNCTION "entrega_item_es_prenda"();

-- Respaldo del repositorio, bajo el lock de la entrega: no se da de baja más de lo entregado ni algo de una entrega
-- anulada, y no se anula una entrega con bajas.
CREATE FUNCTION "baja_uniforme_valida"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entrega UUID; entregadas INTEGER; bajas INTEGER;
BEGIN
  SELECT "entregaId", "cantidad" INTO entrega, entregadas FROM "EntregaUniformeItem" WHERE "id" = NEW."entregaItemId";
  PERFORM 1 FROM "EntregaUniforme" WHERE "id" = entrega FOR UPDATE;
  IF EXISTS (SELECT 1 FROM "AnulacionEntregaUniforme" WHERE "entregaId" = entrega) THEN
    RAISE EXCEPTION 'La entrega está anulada';
  END IF;
  SELECT COALESCE(SUM("cantidad"), 0) INTO bajas FROM "BajaUniforme" WHERE "entregaItemId" = NEW."entregaItemId";
  IF bajas + NEW."cantidad" > entregadas THEN RAISE EXCEPTION 'No se puede dar de baja más de lo entregado'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "BajaUniforme_valida" BEFORE INSERT ON "BajaUniforme" FOR EACH ROW EXECUTE FUNCTION "baja_uniforme_valida"();

CREATE FUNCTION "anulacion_uniforme_valida"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "EntregaUniforme" WHERE "id" = NEW."entregaId" FOR UPDATE;
  IF EXISTS (SELECT 1 FROM "BajaUniforme" b JOIN "EntregaUniformeItem" i ON i."id" = b."entregaItemId" WHERE i."entregaId" = NEW."entregaId") THEN
    RAISE EXCEPTION 'La entrega tiene prendas dadas de baja';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "AnulacionEntregaUniforme_valida" BEFORE INSERT ON "AnulacionEntregaUniforme" FOR EACH ROW EXECUTE FUNCTION "anulacion_uniforme_valida"();

CREATE TRIGGER "EntregaUniforme_inmutable" BEFORE UPDATE OR DELETE ON "EntregaUniforme" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "EntregaUniformeItem_inmutable" BEFORE UPDATE OR DELETE ON "EntregaUniformeItem" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "AnulacionEntregaUniforme_inmutable" BEFORE UPDATE OR DELETE ON "AnulacionEntregaUniforme" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();
CREATE TRIGGER "BajaUniforme_inmutable" BEFORE UPDATE OR DELETE ON "BajaUniforme" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();

-- ─── Movimientos de stock ────────────────────────────────────────────────────
ALTER TABLE "MovimientoStock" ADD COLUMN "entregaItemId" UUID, ADD COLUMN "bajaUniformeId" UUID;
CREATE UNIQUE INDEX "MovimientoStock_organizacionId_entregaItemId_key" ON "MovimientoStock"("organizacionId", "entregaItemId");
CREATE UNIQUE INDEX "MovimientoStock_organizacionId_bajaUniformeId_key" ON "MovimientoStock"("organizacionId", "bajaUniformeId");
ALTER TABLE "MovimientoStock" ADD CONSTRAINT "MovimientoStock_organizacionId_entregaItemId_fkey" FOREIGN KEY ("organizacionId", "entregaItemId") REFERENCES "EntregaUniformeItem"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoStock" ADD CONSTRAINT "MovimientoStock_organizacionId_bajaUniformeId_fkey" FOREIGN KEY ("organizacionId", "bajaUniformeId") REFERENCES "BajaUniforme"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MovimientoStock" ADD CONSTRAINT "MovimientoStock_uniforme" CHECK (
  ("tipo" = 'UNIFORME_ENTREGA') = ("entregaItemId" IS NOT NULL)
  AND ("tipo" = 'UNIFORME_DEVOLUCION') = ("bajaUniformeId" IS NOT NULL)
  AND ("tipo" <> 'UNIFORME_ENTREGA' OR "cantidad" < 0)
  AND ("tipo" <> 'UNIFORME_DEVOLUCION' OR "cantidad" > 0));

-- Una prenda se mueve de a una entera y solo sale por una entrega: ni venta ni consumo interno.
CREATE FUNCTION "movimiento_de_prenda"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Producto" WHERE "id" = NEW."productoId" AND "prenda" IS NOT NULL) THEN
    IF NEW."tipo" IN ('VENTA', 'CONSUMO_INTERNO') THEN RAISE EXCEPTION 'Un uniforme sale del stock solo por una entrega'; END IF;
    IF NEW."cantidad" <> trunc(NEW."cantidad") THEN RAISE EXCEPTION 'Los uniformes van en unidades enteras'; END IF;
  ELSIF NEW."tipo" IN ('UNIFORME_ENTREGA', 'UNIFORME_DEVOLUCION') THEN
    RAISE EXCEPTION 'El producto no es una prenda de uniforme';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "MovimientoStock_prenda" BEFORE INSERT ON "MovimientoStock" FOR EACH ROW EXECUTE FUNCTION "movimiento_de_prenda"();

-- ─── Recibo de la entrega (doc 60) ───────────────────────────────────────────
ALTER TABLE "ReciboStaff" ADD COLUMN "entregaId" UUID;
CREATE UNIQUE INDEX "ReciboStaff_entregaId_key" ON "ReciboStaff"("entregaId");
CREATE UNIQUE INDEX "ReciboStaff_organizacionId_entregaId_key" ON "ReciboStaff"("organizacionId", "entregaId");
ALTER TABLE "ReciboStaff" ADD CONSTRAINT "ReciboStaff_organizacionId_entregaId_fkey" FOREIGN KEY ("organizacionId", "entregaId") REFERENCES "EntregaUniforme"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReciboStaff" DROP CONSTRAINT "ReciboStaff_origen";
ALTER TABLE "ReciboStaff" ADD CONSTRAINT "ReciboStaff_origen" CHECK (("tipo" = 'PAGO') = ("liquidacionId" IS NOT NULL) AND ("tipo" = 'UNIFORME') = ("entregaId" IS NOT NULL));

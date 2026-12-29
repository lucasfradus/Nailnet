-- Doc 61 (D38): las prendas y los talles de uniforme se editan desde el panel. Antes eran dos tipos fijos (AMBO/PANTALON
-- por XS…XXL). Cada prenda y talle sigue siendo un producto global del Stock.
-- Aditiva: la versión anterior sigue atendiendo mientras corre la migración y lee "Producto"."prenda" y "talle" al cobrar
-- productos. Esas dos columnas y sus tipos quedan sin uso; se borran en una migración posterior.
CREATE TABLE "Prenda" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "nombre" TEXT NOT NULL,
    "porJuego" INTEGER NOT NULL DEFAULT 0,
    "posicion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Prenda_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Prenda_organizacionId_id_key" ON "Prenda"("organizacionId", "id");
CREATE UNIQUE INDEX "Prenda_nombre" ON "Prenda"("organizacionId", lower("nombre"));
ALTER TABLE "Prenda" ADD CONSTRAINT "Prenda_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Prenda" ADD CONSTRAINT "Prenda_forma" CHECK (char_length("nombre") BETWEEN 2 AND 40 AND "porJuego" BETWEEN 0 AND 20);

ALTER TABLE "Producto" ADD COLUMN "prendaId" UUID, ADD COLUMN "talleUniforme" TEXT;
ALTER TABLE "Producto" ADD CONSTRAINT "Producto_organizacionId_prendaId_fkey" FOREIGN KEY ("organizacionId", "prendaId") REFERENCES "Prenda"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Producto_organizacionId_prendaId_talleUniforme_key" ON "Producto"("organizacionId", "prendaId", "talleUniforme");
-- Un talle que no se usa más queda inactivo: antes no se podía.
ALTER TABLE "Producto" DROP CONSTRAINT "Producto_uniforme";
ALTER TABLE "Producto" ADD CONSTRAINT "Producto_uniforme" CHECK (("prendaId" IS NULL) = ("talleUniforme" IS NULL)
  AND ("prendaId" IS NULL OR ("sedeId" IS NULL AND "unidad" = 'UNIDAD' AND NOT "vendible" AND char_length("talleUniforme") BETWEEN 1 AND 10)));

-- Las prendas con las que arranca una organización: Chaqueta y Pantalón del 40 al 52, y Chomba con los talles a completar.
-- Si ya tiene alguna, no toca nada: lo que se editó, queda.
CREATE OR REPLACE FUNCTION "asegurar_prendas_uniforme"(org UUID) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  -- Serializa dos primeras veces a la vez.
  PERFORM 1 FROM "Organizacion" WHERE "id" = org FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM "Prenda" WHERE "organizacionId" = org) THEN RETURN; END IF;
  INSERT INTO "Prenda" ("id", "organizacionId", "nombre", "porJuego", "posicion", "updatedAt")
  VALUES (gen_random_uuid(), org, 'Chaqueta', 2, 1, CURRENT_TIMESTAMP), (gen_random_uuid(), org, 'Pantalón', 2, 2, CURRENT_TIMESTAMP), (gen_random_uuid(), org, 'Chomba', 0, 3, CURRENT_TIMESTAMP);
  -- Si el nombre ya lo usa otro producto, se distingue con un sufijo.
  INSERT INTO "Producto" ("id", "organizacionId", "nombre", "unidad", "vendible", "activo", "prendaId", "talleUniforme", "updatedAt")
  SELECT gen_random_uuid(), org, v.nombre || CASE WHEN EXISTS (SELECT 1 FROM "Producto" x WHERE x."organizacionId" = org AND x."nombre" = v.nombre) THEN ' (uniforme)' ELSE '' END,
    'UNIDAD', false, true, v.id, v.talle, CURRENT_TIMESTAMP
  FROM (SELECT p."id", t::text AS talle, p."nombre" || ' ' || t AS nombre FROM "Prenda" p, generate_series(40, 52, 2) t
        WHERE p."organizacionId" = org AND p."nombre" IN ('Chaqueta', 'Pantalón')) v;
END $$;
SELECT "asegurar_prendas_uniforme"("id") FROM "Organizacion";

-- ─── Reglas de la base, ahora sobre prendaId ─────────────────────────────────
DROP TRIGGER "Producto_prenda_fija" ON "Producto";
CREATE OR REPLACE FUNCTION "producto_prenda_fija"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."prendaId" IS DISTINCT FROM OLD."prendaId" OR NEW."talleUniforme" IS DISTINCT FROM OLD."talleUniforme" THEN
    RAISE EXCEPTION 'La prenda y el talle de un producto no cambian';
  END IF;
  RETURN NEW;
END $$;

-- Lo que ya existía: el ambo pasa a ser la chaqueta, con sus entregas y su stock. Los talles XS…XXL dejan de ofrecerse,
-- salvo los que tengan stock en alguna sede. Va antes de volver a poner el trigger, que no deja cambiar la prenda.
UPDATE "Producto" p SET "prendaId" = n."id", "talleUniforme" = p."talle"::text, "updatedAt" = CURRENT_TIMESTAMP,
  "nombre" = n."nombre" || ' ' || p."talle"::text || CASE WHEN EXISTS (SELECT 1 FROM "Producto" x WHERE x."organizacionId" = p."organizacionId" AND x."id" <> p."id" AND x."nombre" = n."nombre" || ' ' || p."talle"::text) THEN ' (uniforme)' ELSE '' END,
  "activo" = EXISTS (SELECT 1 FROM "StockSede" s WHERE s."productoId" = p."id" AND s."cantidad" <> 0)
FROM "Prenda" n
WHERE p."prenda" IS NOT NULL AND n."organizacionId" = p."organizacionId" AND n."nombre" = CASE p."prenda" WHEN 'AMBO' THEN 'Chaqueta' ELSE 'Pantalón' END;
CREATE TRIGGER "Producto_prenda_fija" BEFORE UPDATE ON "Producto" FOR EACH ROW EXECUTE FUNCTION "producto_prenda_fija"();

CREATE OR REPLACE FUNCTION "entrega_item_es_prenda"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Producto" WHERE "id" = NEW."productoId" AND "prendaId" IS NOT NULL) THEN
    RAISE EXCEPTION 'Solo se entregan prendas de uniforme';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION "movimiento_de_prenda"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Producto" WHERE "id" = NEW."productoId" AND "prendaId" IS NOT NULL) THEN
    IF NEW."tipo" IN ('VENTA', 'CONSUMO_INTERNO') THEN RAISE EXCEPTION 'Un uniforme sale del stock solo por una entrega'; END IF;
    IF NEW."cantidad" <> trunc(NEW."cantidad") THEN RAISE EXCEPTION 'Los uniformes van en unidades enteras'; END IF;
  ELSIF NEW."tipo" IN ('UNIFORME_ENTREGA', 'UNIFORME_DEVOLUCION') THEN
    RAISE EXCEPTION 'El producto no es una prenda de uniforme';
  END IF;
  RETURN NEW;
END $$;

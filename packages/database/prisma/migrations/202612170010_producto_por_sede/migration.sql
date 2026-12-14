-- Productos propios de sede (doc 39). Producto.sedeId: null = global (master), con valor = propio de esa
-- sede, que solo existe ahí. Mismo patrón que Servicio.sedeId (202612100010_catalogo_por_sede).
-- Aditiva: todos los productos existentes quedan globales.

ALTER TABLE "Producto" ADD COLUMN "sedeId" UUID;

ALTER TABLE "Producto" ADD CONSTRAINT "Producto_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "Producto_organizacionId_sedeId_idx" ON "Producto"("organizacionId", "sedeId");

-- Nombre y código únicos entre lo que ve cada sede: los globales entre sí, los propios dentro de su sede, y
-- un propio no repite el nombre ni el código de un global (ni al revés: lo controla el trigger).
DROP INDEX "Producto_organizacionId_nombre_key";
DROP INDEX "Producto_organizacionId_sku_key";
CREATE UNIQUE INDEX "Producto_nombre_global" ON "Producto"("organizacionId", "nombre") WHERE "sedeId" IS NULL;
CREATE UNIQUE INDEX "Producto_nombre_local" ON "Producto"("organizacionId", "sedeId", "nombre") WHERE "sedeId" IS NOT NULL;
CREATE UNIQUE INDEX "Producto_sku_global" ON "Producto"("organizacionId", "sku") WHERE "sedeId" IS NULL;
CREATE UNIQUE INDEX "Producto_sku_local" ON "Producto"("organizacionId", "sedeId", "sku") WHERE "sedeId" IS NOT NULL;

CREATE FUNCTION "producto_alcance"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."sedeId" IS DISTINCT FROM OLD."sedeId" THEN
    RAISE EXCEPTION 'Un producto no cambia de global a propio de sede (ni de sede)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Producto"
    WHERE "organizacionId" = NEW."organizacionId" AND "id" <> NEW."id"
      AND (CASE WHEN NEW."sedeId" IS NULL THEN "sedeId" IS NOT NULL ELSE "sedeId" IS NULL END)
      AND ("nombre" = NEW."nombre" OR ("sku" IS NOT NULL AND "sku" = NEW."sku"))
  ) THEN
    RAISE EXCEPTION 'Ya existe un producto con ese nombre o código' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Producto_alcance" BEFORE INSERT OR UPDATE OF "sedeId", "nombre", "sku" ON "Producto" FOR EACH ROW EXECUTE FUNCTION "producto_alcance"();

-- Un producto propio solo existe en su sede: ni precio, ni saldo, ni movimientos en otra. Con el saldo
-- alcanza para los movimientos y las compras (todos pasan por la fila de StockSede bajo lock), pero se
-- controla también en el movimiento por si alguien escribe sin pasar por src/stock.ts.
CREATE FUNCTION "producto_en_su_sede"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  propia UUID;
BEGIN
  SELECT "sedeId" INTO propia FROM "Producto" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."productoId";
  IF propia IS NOT NULL AND propia <> NEW."sedeId" THEN
    RAISE EXCEPTION 'El producto es propio de otra sede';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ProductoSede_en_su_sede" BEFORE INSERT OR UPDATE ON "ProductoSede" FOR EACH ROW EXECUTE FUNCTION "producto_en_su_sede"();
CREATE TRIGGER "StockSede_en_su_sede" BEFORE INSERT OR UPDATE ON "StockSede" FOR EACH ROW EXECUTE FUNCTION "producto_en_su_sede"();
CREATE TRIGGER "MovimientoStock_en_su_sede" BEFORE INSERT ON "MovimientoStock" FOR EACH ROW EXECUTE FUNCTION "producto_en_su_sede"();

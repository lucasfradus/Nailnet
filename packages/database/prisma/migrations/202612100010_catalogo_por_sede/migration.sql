-- Catálogo por sede (D23, doc 33). Servicio.sedeId: null = global (master), con valor = propio de esa sede.
-- Aditiva: todos los servicios existentes quedan globales.

ALTER TABLE "Servicio" ADD COLUMN "sedeId" UUID;

ALTER TABLE "Servicio" ADD CONSTRAINT "Servicio_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "Servicio_organizacionId_sedeId_idx" ON "Servicio"("organizacionId", "sedeId");

-- Nombre único entre lo que ve cada sede: los globales entre sí, los propios dentro de su sede, y un propio
-- no repite el nombre de un global (ni al revés: lo controla el trigger, que un índice no puede).
DROP INDEX "Servicio_organizacionId_nombre_key";
CREATE UNIQUE INDEX "Servicio_nombre_global" ON "Servicio"("organizacionId", "nombre") WHERE "sedeId" IS NULL;
CREATE UNIQUE INDEX "Servicio_nombre_local" ON "Servicio"("organizacionId", "sedeId", "nombre") WHERE "sedeId" IS NOT NULL;

CREATE FUNCTION "servicio_alcance"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."sedeId" IS DISTINCT FROM OLD."sedeId" THEN
    RAISE EXCEPTION 'Un servicio no cambia de global a propio de sede (ni de sede)';
  END IF;
  IF NEW."sedeId" IS NULL THEN
    IF EXISTS (SELECT 1 FROM "Servicio" WHERE "organizacionId" = NEW."organizacionId" AND "sedeId" IS NOT NULL AND "nombre" = NEW."nombre" AND "id" <> NEW."id") THEN
      RAISE EXCEPTION 'Ya existe un servicio de sede con ese nombre' USING ERRCODE = 'unique_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "Servicio" WHERE "organizacionId" = NEW."organizacionId" AND "sedeId" IS NULL AND "nombre" = NEW."nombre" AND "id" <> NEW."id") THEN
    RAISE EXCEPTION 'Ya existe un servicio global con ese nombre' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Servicio_alcance" BEFORE INSERT OR UPDATE OF "sedeId", "nombre" ON "Servicio" FOR EACH ROW EXECUTE FUNCTION "servicio_alcance"();

-- Un servicio propio solo existe en su sede: no se habilita, ni se le pone precio, en otra.
CREATE FUNCTION "servicio_sede_coherente"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  propia UUID;
BEGIN
  SELECT "sedeId" INTO propia FROM "Servicio" WHERE "organizacionId" = NEW."organizacionId" AND "id" = NEW."servicioId";
  IF propia IS NOT NULL AND propia <> NEW."sedeId" THEN
    RAISE EXCEPTION 'El servicio es propio de otra sede';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ServicioSede_coherente" BEFORE INSERT OR UPDATE ON "ServicioSede" FOR EACH ROW EXECUTE FUNCTION "servicio_sede_coherente"();

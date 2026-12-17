-- Staff que no atiende turnos (doc 42, etapa 5): administración, limpieza. No aparece en la agenda, la
-- grilla, el tablero de atención ni el portal; recepción igual le marca la entrada y la salida.
ALTER TABLE "Profesional" ADD COLUMN "atiendeTurnos" BOOLEAN NOT NULL DEFAULT true;

-- Respaldo del motor: un turno nuevo, o uno que cambia de profesional, no puede quedar a nombre de
-- alguien que no atiende turnos. Los turnos ya tomados no se tocan (la marca no se pone con turnos
-- por delante).
CREATE OR REPLACE FUNCTION reserva_item_atiende_turnos() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."profesionalId" = OLD."profesionalId" THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM "Profesional" WHERE id = NEW."profesionalId" AND NOT "atiendeTurnos") THEN
    RAISE EXCEPTION 'Esa persona del staff no atiende turnos';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ReservaItem_atiende_turnos" BEFORE INSERT OR UPDATE OF "profesionalId" ON "ReservaItem"
  FOR EACH ROW EXECUTE FUNCTION reserva_item_atiende_turnos();

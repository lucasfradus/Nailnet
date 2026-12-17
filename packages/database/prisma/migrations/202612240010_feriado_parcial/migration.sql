-- Feriado parcial (doc 15): «cerrado desde las HH:MM» o «cerrado hasta las HH:MM». Se guarda como tramo
-- cerrado que se resta del horario normal de la sede, no como un rango de apertura copiado: si después
-- cambia el horario semanal, el feriado sigue siendo correcto. Las filas existentes quedan como estaban
-- (cerrado todo el día, o rango especial de apertura).
ALTER TABLE "ExcepcionHorario" ADD COLUMN "cierreParcial" BOOLEAN NOT NULL DEFAULT false;
-- El tramo usa inicioMinutos/finMinutos (la forma ya exige rango cuando no es «cerrado»).
ALTER TABLE "ExcepcionHorario" ADD CONSTRAINT "ExcepcionHorario_cierre_parcial" CHECK (NOT "cierreParcial" OR NOT "cerrado");

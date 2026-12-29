-- Agenda y turnos (doc 63, D38; reunión del 2026-12-28).

-- «Viene con otra persona»: marca de recepción en el turno, sin nombre, edad ni ficha de quien viene.
ALTER TABLE "Reserva" ADD COLUMN "vieneConOtra" BOOLEAN NOT NULL DEFAULT false;

-- La lista de espera deja de tener el tope de 3 servicios: mismo máximo que un turno de recepción y que una comanda.
-- El resto de la regla no cambia.
ALTER TABLE "EsperaRecepcion" DROP CONSTRAINT "EsperaRecepcion_forma";
ALTER TABLE "EsperaRecepcion" ADD CONSTRAINT "EsperaRecepcion_forma" CHECK (COALESCE(
  length(btrim("nombre")) BETWEEN 1 AND 80
  AND cardinality("servicioIds") BETWEEN 1 AND 12
  AND (("estado" = 'ESPERANDO') = ("cerradaEn" IS NULL))
  AND (("cerradaEn" IS NULL) = ("cerradaPorId" IS NULL))
  AND (("estado" = 'ATENDIDA') = ("reservaId" IS NOT NULL))
  AND ("cerradaEn" IS NULL OR "cerradaEn" >= "llegada"), false));

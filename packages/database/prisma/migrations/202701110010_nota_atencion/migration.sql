-- Nota de lo que se le hizo a la clienta en un turno atendido (doc 65): tono, forma, diseño. Una por turno.
-- Es distinta de "Reserva"."notas", que es lo que se anota al tomar el turno.
CREATE TABLE "NotaAtencion" (
  "id" UUID NOT NULL,
  "organizacionId" UUID NOT NULL,
  "reservaId" UUID NOT NULL,
  "texto" TEXT NOT NULL,
  "autorId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotaAtencion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NotaAtencion_texto" CHECK (char_length("texto") <= 1000 AND btrim("texto") <> '')
);
CREATE UNIQUE INDEX "NotaAtencion_organizacionId_reservaId_key" ON "NotaAtencion"("organizacionId", "reservaId");
ALTER TABLE "NotaAtencion" ADD CONSTRAINT "NotaAtencion_organizacionId_reservaId_fkey" FOREIGN KEY ("organizacionId", "reservaId") REFERENCES "Reserva"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

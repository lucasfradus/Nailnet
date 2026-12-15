-- Preguntas por servicio al reservar online (doc 40): presión (masajes), ocasión y foto de referencia
-- (peinados, maquillaje). El servicio dice qué pregunta; las respuestas quedan en cada ítem del turno.
-- Aditiva: ningún servicio pregunta nada hasta que se configure en el catálogo.

CREATE TYPE "PreguntaServicio" AS ENUM ('PRESION', 'OCASION', 'FOTO_REFERENCIA');
CREATE TYPE "Presion" AS ENUM ('SUAVE', 'MEDIA', 'FUERTE');
CREATE TYPE "Ocasion" AS ENUM ('CASAMIENTO', 'EVENTO', 'OTRO');

ALTER TABLE "Servicio" ADD COLUMN "preguntas" "PreguntaServicio"[] NOT NULL DEFAULT ARRAY[]::"PreguntaServicio"[];

ALTER TABLE "ReservaItem" ADD COLUMN "presion" "Presion",
  ADD COLUMN "ocasion" "Ocasion",
  ADD COLUMN "ocasionDetalle" TEXT,
  ADD COLUMN "fotoReferenciaId" UUID;

-- El detalle solo acompaña a «otro», y es corto.
ALTER TABLE "ReservaItem" ADD CONSTRAINT "ReservaItem_ocasionDetalle_check"
  CHECK ("ocasionDetalle" IS NULL OR ("ocasion" = 'OTRO' AND char_length("ocasionDetalle") <= 120));

ALTER TABLE "ReservaItem" ADD CONSTRAINT "ReservaItem_organizacionId_fotoReferenciaId_fkey" FOREIGN KEY ("organizacionId", "fotoReferenciaId") REFERENCES "Imagen"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "ReservaItem_fotoReferenciaId_idx" ON "ReservaItem"("fotoReferenciaId") WHERE "fotoReferenciaId" IS NOT NULL;

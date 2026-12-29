-- Foto de portada de cada sede en el portal de reservas (doc 20). Null: la general del portal.
-- Aditiva: columna opcional, sin tocar filas existentes.

ALTER TABLE "Sede" ADD COLUMN "portadaId" UUID;

ALTER TABLE "Sede" ADD CONSTRAINT "Sede_organizacionId_portadaId_fkey" FOREIGN KEY ("organizacionId", "portadaId") REFERENCES "Imagen"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

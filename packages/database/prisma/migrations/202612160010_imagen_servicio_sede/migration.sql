-- D23 (doc 37, etapa 3): imagen propia de la sede para un servicio global. Null = hereda la del servicio.
-- Aditiva: ninguna fila cambia.
ALTER TABLE "ServicioSede" ADD COLUMN "imagenId" UUID;

-- CreateIndex
CREATE INDEX "ServicioSede_imagenId_idx" ON "ServicioSede"("imagenId");

-- AddForeignKey
ALTER TABLE "ServicioSede" ADD CONSTRAINT "ServicioSede_organizacionId_imagenId_fkey" FOREIGN KEY ("organizacionId", "imagenId") REFERENCES "Imagen"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

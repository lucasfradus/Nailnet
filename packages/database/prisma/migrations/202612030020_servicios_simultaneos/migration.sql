-- Servicios en simultáneo (reunión con Sicurella del 2026-12-02): pares de servicios que se pueden hacer a la
-- vez sobre la misma clienta, con dos profesionales. El portal solo ofrece «a la vez» para estos pares.

-- CreateTable
CREATE TABLE "ServicioSimultaneo" (
    "organizacionId" UUID NOT NULL,
    "servicioAId" UUID NOT NULL,
    "servicioBId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServicioSimultaneo_pkey" PRIMARY KEY ("servicioAId","servicioBId"),
    -- Un par sin orden se guarda una sola vez, y nunca un servicio consigo mismo.
    CONSTRAINT "ServicioSimultaneo_orden" CHECK ("servicioAId" < "servicioBId")
);

-- CreateIndex
CREATE INDEX "ServicioSimultaneo_organizacionId_idx" ON "ServicioSimultaneo"("organizacionId");

-- CreateIndex
CREATE INDEX "ServicioSimultaneo_servicioBId_idx" ON "ServicioSimultaneo"("servicioBId");

-- AddForeignKey
ALTER TABLE "ServicioSimultaneo" ADD CONSTRAINT "ServicioSimultaneo_organizacionId_servicioAId_fkey" FOREIGN KEY ("organizacionId", "servicioAId") REFERENCES "Servicio"("organizacionId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServicioSimultaneo" ADD CONSTRAINT "ServicioSimultaneo_organizacionId_servicioBId_fkey" FOREIGN KEY ("organizacionId", "servicioBId") REFERENCES "Servicio"("organizacionId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

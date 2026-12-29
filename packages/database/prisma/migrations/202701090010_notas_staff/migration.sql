-- Notas del staff a la administración (doc 63; D38, pedido del usuario el 2026-12-28). La nota es una fuente más de la
-- bandeja de incidencias (doc 28): acá queda qué se pidió, quién y cuándo; lo que se hizo con ella, en AccionIncidencia.
ALTER TYPE "FuenteIncidencia" ADD VALUE 'NOTA';

CREATE TABLE "NotaStaff" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "autorId" UUID NOT NULL,
    "texto" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotaStaff_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "NotaStaff_organizacionId_createdAt_idx" ON "NotaStaff"("organizacionId", "createdAt");
CREATE INDEX "NotaStaff_sedeId_createdAt_idx" ON "NotaStaff"("sedeId", "createdAt");
CREATE INDEX "NotaStaff_profesionalId_createdAt_idx" ON "NotaStaff"("profesionalId", "createdAt");

ALTER TABLE "NotaStaff" ADD CONSTRAINT "NotaStaff_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "NotaStaff" ADD CONSTRAINT "NotaStaff_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "NotaStaff" ADD CONSTRAINT "NotaStaff_texto" CHECK (length(btrim("texto")) BETWEEN 3 AND 500);

-- Lo pedido no se edita ni se borra (función creada en 202610010003_clientes).
CREATE TRIGGER "NotaStaff_inmutable" BEFORE UPDATE OR DELETE ON "NotaStaff" FOR EACH ROW EXECUTE FUNCTION "solo_insercion"();

-- Doc 56: ficha del personal. Puesto de cada persona del staff, su legajo (datos personales y laborales, aparte de
-- Profesional para que ninguna lectura de la agenda los arrastre) y las dos fotos de su DNI.
CREATE TYPE "PuestoStaff" AS ENUM ('MANICURA', 'MASAJISTA', 'COSMETOLOGA', 'RECEPCION', 'ADMINISTRACION', 'LIMPIEZA', 'OTRO');
CREATE TYPE "VinculoStaff" AS ENUM ('DEPENDENCIA', 'MONOTRIBUTO', 'OTRO');
CREATE TYPE "LadoDni" AS ENUM ('FRENTE', 'DORSO');

-- Sin puesto: todavía sin definir. No se completa solo.
ALTER TABLE "Profesional" ADD COLUMN "puesto" "PuestoStaff";

CREATE TABLE "LegajoStaff" (
    "profesionalId" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "dni" TEXT,
    "cuil" TEXT,
    "fechaNacimiento" DATE,
    "telefono" TEXT,
    "email" TEXT,
    "domicilio" TEXT,
    "emergenciaNombre" TEXT,
    "emergenciaTelefono" TEXT,
    "vinculo" "VinculoStaff",
    "ingreso" DATE,
    "egreso" DATE,
    "cuenta" TEXT,
    "notas" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LegajoStaff_pkey" PRIMARY KEY ("profesionalId")
);
CREATE UNIQUE INDEX "LegajoStaff_organizacionId_profesionalId_key" ON "LegajoStaff"("organizacionId", "profesionalId");
ALTER TABLE "LegajoStaff" ADD CONSTRAINT "LegajoStaff_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegajoStaff" ADD CONSTRAINT "LegajoStaff_fechas" CHECK ("egreso" IS NULL OR "ingreso" IS NULL OR "egreso" >= "ingreso");

-- Tabla propia y no «Imagen»: esa se sirve por la API pública.
CREATE TABLE "FotoDniStaff" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "lado" "LadoDni" NOT NULL,
    "datos" BYTEA NOT NULL,
    "subidaPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FotoDniStaff_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FotoDniStaff_profesionalId_lado_key" ON "FotoDniStaff"("profesionalId", "lado");
ALTER TABLE "FotoDniStaff" ADD CONSTRAINT "FotoDniStaff_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Siempre WebP (RIFF….WEBP): la versión procesada, sin metadatos.
ALTER TABLE "FotoDniStaff" ADD CONSTRAINT "FotoDniStaff_webp" CHECK (octet_length("datos") > 100 AND substring("datos" from 1 for 4) = '\x52494646'::bytea AND substring("datos" from 9 for 4) = '\x57454250'::bytea);

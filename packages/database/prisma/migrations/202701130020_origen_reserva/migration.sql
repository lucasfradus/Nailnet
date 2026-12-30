-- De dónde vino cada reserva web (doc 67). Las anteriores quedan sin fila: «sin datos».
CREATE TYPE "OrigenWeb" AS ENUM ('META_PAGO', 'ORGANICO', 'OTRO', 'SIN_IDENTIFICAR');
CREATE TYPE "TipoCliente" AS ENUM ('NUEVO', 'HABITUAL');

CREATE TABLE "OrigenReserva" (
  "reservaId" UUID NOT NULL,
  "organizacionId" UUID NOT NULL,
  "origen" "OrigenWeb" NOT NULL,
  "tipoCliente" "TipoCliente" NOT NULL,
  "utmSource" TEXT,
  "utmMedium" TEXT,
  "utmCampaign" TEXT,
  "utmContent" TEXT,
  "utmTerm" TEXT,
  "campaignId" TEXT,
  "adsetId" TEXT,
  "adId" TEXT,
  "fbclid" TEXT,
  "referrer" TEXT,
  "visitaEn" TIMESTAMP(3),
  "ultimaVisita" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrigenReserva_pkey" PRIMARY KEY ("reservaId")
);
CREATE UNIQUE INDEX "OrigenReserva_organizacionId_reservaId_key" ON "OrigenReserva"("organizacionId", "reservaId");
CREATE INDEX "OrigenReserva_createdAt_idx" ON "OrigenReserva"("createdAt");
ALTER TABLE "OrigenReserva" ADD CONSTRAINT "OrigenReserva_organizacionId_reservaId_fkey" FOREIGN KEY ("organizacionId", "reservaId") REFERENCES "Reserva"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Lo que informa Meta, cargado a mano por campaña y período para comparar.
CREATE TABLE "ReservasMeta" (
  "id" UUID NOT NULL,
  "organizacionId" UUID NOT NULL,
  "sedeId" UUID NOT NULL,
  "campana" TEXT NOT NULL,
  "nombre" TEXT NOT NULL,
  "desde" DATE NOT NULL,
  "hasta" DATE NOT NULL,
  "reservas" INTEGER NOT NULL,
  "cargadoPorId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReservasMeta_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ReservasMeta_valores" CHECK ("reservas" >= 0 AND "desde" <= "hasta")
);
CREATE UNIQUE INDEX "ReservasMeta_sedeId_desde_hasta_campana_key" ON "ReservasMeta"("sedeId", "desde", "hasta", "campana");
ALTER TABLE "ReservasMeta" ADD CONSTRAINT "ReservasMeta_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

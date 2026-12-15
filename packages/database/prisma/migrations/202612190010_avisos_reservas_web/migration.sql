-- Avisos de reservas web (doc 41). El aviso es el propio ReservaEvento que hizo la clienta en el portal
-- (actorId NULL, reserva con canal ONLINE); esta tabla solo registra que recepción ya lo vio.

CREATE TABLE "AvisoReservaVisto" (
    "reservaEventoId" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "vistoPor" UUID NOT NULL,
    "vistoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AvisoReservaVisto_pkey" PRIMARY KEY ("reservaEventoId")
);

ALTER TABLE "AvisoReservaVisto" ADD CONSTRAINT "AvisoReservaVisto_reservaEventoId_fkey" FOREIGN KEY ("reservaEventoId") REFERENCES "ReservaEvento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- La bandeja y el contador leen solo los eventos sin operador de los últimos días: índice parcial chico.
CREATE INDEX "ReservaEvento_avisos_web" ON "ReservaEvento"("organizacionId", "createdAt") WHERE "actorId" IS NULL AND "tipo" IN ('CREADA', 'CONFIRMADA', 'CANCELADA');

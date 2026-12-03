-- Preferencias al reservar (reunión con Sicurella del 2026-12-02): alergias y sensibilidades en la ficha,
-- y la preferencia de conversación en cada turno.

-- CreateEnum
CREATE TYPE "Conversacion" AS ENUM ('CONVERSAR', 'TRANQUILA');

-- AlterTable
ALTER TABLE "Cliente" ADD COLUMN     "alergias" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "alergiasDetalle" TEXT;

-- AlterTable
ALTER TABLE "Reserva" ADD COLUMN     "conversacion" "Conversacion";

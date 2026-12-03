-- Contacto de la sede en la confirmación del turno (portal y email): dirección del local y WhatsApp.

-- AlterTable
ALTER TABLE "Sede" ADD COLUMN     "direccion" TEXT,
ADD COLUMN     "whatsapp" TEXT;

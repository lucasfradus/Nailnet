-- Gift cards compradas online (doc 35, etapa 2): el checkout y el pago de Mercado Pago pueden ser de una reserva
-- (seña) o de una compra de gift card. Al aprobarse el pago se registra la venta de sistema y se emite la tarjeta.


-- CreateEnum
CREATE TYPE "EstadoCompraGiftCard" AS ENUM ('PENDIENTE', 'PAGADA');

-- AlterTable
ALTER TABLE "CheckoutPago" ADD COLUMN     "compraGiftCardId" UUID,
ALTER COLUMN "reservaId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Pago" ADD COLUMN     "compraGiftCardId" UUID,
ALTER COLUMN "reservaId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "CompraGiftCard" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "servicios" JSONB NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "compradorNombre" TEXT NOT NULL,
    "compradorEmail" TEXT NOT NULL,
    "destinatarioNombre" TEXT,
    "destinatarioEmail" TEXT,
    "mensaje" TEXT,
    "tokenHash" TEXT NOT NULL,
    "estado" "EstadoCompraGiftCard" NOT NULL DEFAULT 'PENDIENTE',
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "giftCardId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompraGiftCard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompraGiftCard_tokenHash_key" ON "CompraGiftCard"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "CompraGiftCard_giftCardId_key" ON "CompraGiftCard"("giftCardId");

-- CreateIndex
CREATE INDEX "CompraGiftCard_sedeId_createdAt_idx" ON "CompraGiftCard"("sedeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CompraGiftCard_organizacionId_id_key" ON "CompraGiftCard"("organizacionId", "id");

-- CreateIndex
CREATE INDEX "CheckoutPago_compraGiftCardId_idx" ON "CheckoutPago"("compraGiftCardId");

-- AddForeignKey
ALTER TABLE "CheckoutPago" ADD CONSTRAINT "CheckoutPago_organizacionId_compraGiftCardId_fkey" FOREIGN KEY ("organizacionId", "compraGiftCardId") REFERENCES "CompraGiftCard"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompraGiftCard" ADD CONSTRAINT "CompraGiftCard_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompraGiftCard" ADD CONSTRAINT "CompraGiftCard_giftCardId_fkey" FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pago" ADD CONSTRAINT "Pago_organizacionId_compraGiftCardId_fkey" FOREIGN KEY ("organizacionId", "compraGiftCardId") REFERENCES "CompraGiftCard"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Un checkout y un pago pagan una sola cosa: la seña de una reserva o una compra de gift card.
ALTER TABLE "CheckoutPago" ADD CONSTRAINT "CheckoutPago_objeto" CHECK (("reservaId" IS NULL) <> ("compraGiftCardId" IS NULL));
ALTER TABLE "Pago" ADD CONSTRAINT "Pago_objeto" CHECK (("reservaId" IS NULL) <> ("compraGiftCardId" IS NULL));
-- Como mucho un pago aplicado por compra: uno repetido queda A_DEVOLVER.
CREATE UNIQUE INDEX "Pago_un_aprobado_por_compra" ON "Pago"("compraGiftCardId") WHERE "estado" = 'APROBADO';
-- Pagada siempre con su tarjeta emitida; pendiente, sin.
ALTER TABLE "CompraGiftCard" ADD CONSTRAINT "CompraGiftCard_estado" CHECK (("estado" = 'PAGADA') = ("giftCardId" IS NOT NULL));
ALTER TABLE "CompraGiftCard" ADD CONSTRAINT "CompraGiftCard_total" CHECK ("total" > 0);

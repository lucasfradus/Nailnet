-- Gift cards (reunión con Sicurella del 2026-12-02, doc 35): regalan servicios de una sede, con código al
-- portador; se venden como un ítem de venta y cada servicio se canjea una vez en un cobro.


-- AlterEnum
ALTER TYPE "TipoItemVenta" ADD VALUE 'GIFT_CARD';

-- CreateTable
CREATE TABLE "GiftCard" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "codigo" TEXT NOT NULL,
    "ventaId" UUID NOT NULL,
    "compradorNombre" TEXT NOT NULL,
    "destinatarioNombre" TEXT,
    "destinatarioEmail" TEXT,
    "mensaje" TEXT,
    "emitidaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "venceEn" TIMESTAMP(3) NOT NULL,
    "anuladaEn" TIMESTAMP(3),

    CONSTRAINT "GiftCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GiftCardItem" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "giftCardId" UUID NOT NULL,
    "posicion" INTEGER NOT NULL,
    "servicioId" UUID NOT NULL,
    "servicioNombre" TEXT NOT NULL,
    "precio" DECIMAL(12,2) NOT NULL,
    "canjeadoEn" TIMESTAMP(3),
    "ventaItemId" UUID,

    CONSTRAINT "GiftCardItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GiftCard_sedeId_emitidaEn_idx" ON "GiftCard"("sedeId", "emitidaEn");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCard_organizacionId_id_key" ON "GiftCard"("organizacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCard_organizacionId_codigo_key" ON "GiftCard"("organizacionId", "codigo");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCard_organizacionId_ventaId_key" ON "GiftCard"("organizacionId", "ventaId");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCardItem_ventaItemId_key" ON "GiftCardItem"("ventaItemId");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCardItem_giftCardId_posicion_key" ON "GiftCardItem"("giftCardId", "posicion");

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_organizacionId_ventaId_fkey" FOREIGN KEY ("organizacionId", "ventaId") REFERENCES "Venta"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardItem" ADD CONSTRAINT "GiftCardItem_organizacionId_giftCardId_fkey" FOREIGN KEY ("organizacionId", "giftCardId") REFERENCES "GiftCard"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardItem" ADD CONSTRAINT "GiftCardItem_organizacionId_servicioId_fkey" FOREIGN KEY ("organizacionId", "servicioId") REFERENCES "Servicio"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardItem" ADD CONSTRAINT "GiftCardItem_ventaItemId_fkey" FOREIGN KEY ("ventaItemId") REFERENCES "VentaItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Forma de los ítems de venta: se suma la gift card (sin turno, servicio, profesional ni producto; una por
-- ítem). Se compara como texto: el valor nuevo del enum no se puede usar en la misma migración que lo agrega.
ALTER TABLE "VentaItem" DROP CONSTRAINT "VentaItem_forma";
ALTER TABLE "VentaItem" ADD CONSTRAINT "VentaItem_forma" CHECK (COALESCE(
  (("tipo"::text = 'SERVICIO' AND "servicioId" IS NOT NULL AND "profesionalId" IS NOT NULL AND "productoId" IS NULL AND "cantidad" = 1)
    OR ("tipo"::text = 'PRODUCTO' AND "productoId" IS NOT NULL AND "reservaItemId" IS NULL AND "servicioId" IS NULL AND "profesionalId" IS NULL AND "cantidad" > 0)
    OR ("tipo"::text = 'GIFT_CARD' AND "productoId" IS NULL AND "reservaItemId" IS NULL AND "servicioId" IS NULL AND "profesionalId" IS NULL AND "cantidad" = 1))
  AND ("precioLista" IS NULL OR "precioLista" >= 0)
  AND "precioUnitario" >= 0 AND "subtotal" >= 0 AND "posicion" >= 0 AND length(btrim("descripcion")) BETWEEN 1 AND 300, false));

-- Un canje va completo: la fecha y la línea del cobro que lo usó, juntas.
ALTER TABLE "GiftCardItem" ADD CONSTRAINT "GiftCardItem_canje" CHECK (("canjeadoEn" IS NULL) = ("ventaItemId" IS NULL));
-- Código SIC-XXXX-XXXX (alfabeto sin caracteres confundibles).
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_codigo" CHECK ("codigo" ~ '^SIC-[A-Z2-9]{4}-[A-Z2-9]{4}$');

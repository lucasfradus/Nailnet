-- Pedidos de adelanto (doc 55; D33, definido con el usuario el 2026-12-22). El staff lo pide desde su usuario (o lo
-- carga la administración por quien no tiene acceso), el dueño de la sede lo aprueba o lo rechaza, y la administración
-- lo paga: recién ahí nace el Adelanto con su gasto, como hasta ahora.

CREATE TYPE "EstadoSolicitudAdelanto" AS ENUM ('PENDIENTE', 'APROBADA', 'RECHAZADA', 'CANCELADA', 'PAGADA');

CREATE TABLE "SolicitudAdelanto" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "profesionalId" UUID NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "motivo" TEXT,
    "estado" "EstadoSolicitudAdelanto" NOT NULL DEFAULT 'PENDIENTE',
    "pedidaPorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "aprobadaEn" TIMESTAMP(3),
    "aprobadaPorId" UUID,
    "cerradaEn" TIMESTAMP(3),
    "cerradaPorId" UUID,
    "motivoRechazo" TEXT,
    "adelantoId" UUID,

    CONSTRAINT "SolicitudAdelanto_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SolicitudAdelanto_adelantoId_key" ON "SolicitudAdelanto"("adelantoId");
CREATE UNIQUE INDEX "SolicitudAdelanto_organizacionId_id_key" ON "SolicitudAdelanto"("organizacionId", "id");
CREATE INDEX "SolicitudAdelanto_sedeId_estado_idx" ON "SolicitudAdelanto"("sedeId", "estado");
CREATE INDEX "SolicitudAdelanto_profesionalId_createdAt_idx" ON "SolicitudAdelanto"("profesionalId", "createdAt");
-- Un solo pedido abierto por persona y sede: un doble clic no pide dos veces.
CREATE UNIQUE INDEX "SolicitudAdelanto_abierta_key" ON "SolicitudAdelanto"("profesionalId", "sedeId") WHERE "estado" IN ('PENDIENTE', 'APROBADA');

ALTER TABLE "SolicitudAdelanto" ADD CONSTRAINT "SolicitudAdelanto_organizacionId_sedeId_fkey" FOREIGN KEY ("organizacionId", "sedeId") REFERENCES "Sede"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SolicitudAdelanto" ADD CONSTRAINT "SolicitudAdelanto_organizacionId_profesionalId_fkey" FOREIGN KEY ("organizacionId", "profesionalId") REFERENCES "Profesional"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SolicitudAdelanto" ADD CONSTRAINT "SolicitudAdelanto_adelantoId_fkey" FOREIGN KEY ("adelantoId") REFERENCES "Adelanto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cada estado con sus datos: aprobada, quién y cuándo; cerrada (rechazada, cancelada o pagada), quién y cuándo; el
-- motivo es de la rechazada y el adelanto, de la pagada (que antes se aprobó).
ALTER TABLE "SolicitudAdelanto" ADD CONSTRAINT "SolicitudAdelanto_forma" CHECK (COALESCE(
  "monto" > 0
  AND (("aprobadaEn" IS NULL) = ("aprobadaPorId" IS NULL))
  AND (("cerradaEn" IS NULL) = ("cerradaPorId" IS NULL))
  AND ("estado" <> 'PENDIENTE' OR "aprobadaEn" IS NULL)
  AND ("estado" NOT IN ('APROBADA', 'PAGADA') OR "aprobadaEn" IS NOT NULL)
  AND (("estado" IN ('RECHAZADA', 'CANCELADA', 'PAGADA')) = ("cerradaEn" IS NOT NULL))
  AND (("estado" = 'RECHAZADA') = ("motivoRechazo" IS NOT NULL))
  AND (("estado" = 'PAGADA') = ("adelantoId" IS NOT NULL)), false));

-- Lo pedido no cambia. PENDIENTE → APROBADA, RECHAZADA o CANCELADA; APROBADA → PAGADA, RECHAZADA o CANCELADA.
CREATE FUNCTION solicitud_adelanto_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un pedido de adelanto no se borra'; END IF;
  IF NEW."organizacionId" IS DISTINCT FROM OLD."organizacionId" OR NEW."sedeId" IS DISTINCT FROM OLD."sedeId"
    OR NEW."profesionalId" IS DISTINCT FROM OLD."profesionalId" OR NEW."monto" IS DISTINCT FROM OLD."monto"
    OR NEW."motivo" IS DISTINCT FROM OLD."motivo" OR NEW."pedidaPorId" IS DISTINCT FROM OLD."pedidaPorId"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR (OLD."aprobadaEn" IS NOT NULL AND (NEW."aprobadaEn" IS DISTINCT FROM OLD."aprobadaEn" OR NEW."aprobadaPorId" IS DISTINCT FROM OLD."aprobadaPorId")) THEN
    RAISE EXCEPTION 'Lo pedido en un adelanto no cambia';
  END IF;
  IF NOT ((OLD."estado" = 'PENDIENTE' AND NEW."estado" IN ('APROBADA', 'RECHAZADA', 'CANCELADA'))
       OR (OLD."estado" = 'APROBADA' AND NEW."estado" IN ('PAGADA', 'RECHAZADA', 'CANCELADA'))) THEN
    RAISE EXCEPTION 'Ese cambio de estado del pedido de adelanto no está permitido';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "SolicitudAdelanto_inmutable" BEFORE UPDATE OR DELETE ON "SolicitudAdelanto"
  FOR EACH ROW EXECUTE FUNCTION solicitud_adelanto_inmutable();

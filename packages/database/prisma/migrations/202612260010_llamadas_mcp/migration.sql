-- Bitácora del conector MCP (doc 38, «Bitácora de llamadas»). Aditiva: una fila por cada llamada a una tool,
-- de lectura o de escritura, con su resultado. Solo inserción, como AuditLog.

CREATE TYPE "ResultadoLlamadaMcp" AS ENUM ('OK', 'RECHAZADA', 'INVALIDA', 'ERROR');

CREATE TABLE "LlamadaMcp" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "clienteId" UUID NOT NULL,
    "familia" UUID NOT NULL,
    "herramienta" TEXT NOT NULL,
    "argumentos" JSONB NOT NULL,
    "resultado" "ResultadoLlamadaMcp" NOT NULL,
    "detalle" TEXT,
    "caracteres" INTEGER NOT NULL,
    "duracionMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LlamadaMcp_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LlamadaMcp_organizacionId_createdAt_idx" ON "LlamadaMcp"("organizacionId", "createdAt");
CREATE INDEX "LlamadaMcp_usuarioId_createdAt_idx" ON "LlamadaMcp"("usuarioId", "createdAt");

ALTER TABLE "LlamadaMcp" ADD CONSTRAINT "LlamadaMcp_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Igual que AuditLog: la aplicación solo inserta.
CREATE FUNCTION "llamadamcp_inmutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'LlamadaMcp es inmutable';
END;
$$;
CREATE TRIGGER "LlamadaMcp_inmutable" BEFORE UPDATE OR DELETE ON "LlamadaMcp" FOR EACH ROW EXECUTE FUNCTION "llamadamcp_inmutable"();

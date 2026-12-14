-- CreateTable
CREATE TABLE "CambioPreciosMcp" (
    "id" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "sedeId" UUID NOT NULL,
    "descripcion" TEXT NOT NULL,
    "cambios" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "aplicadoEn" TIMESTAMP(3),

    CONSTRAINT "CambioPreciosMcp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CambioPreciosMcp_usuarioId_createdAt_idx" ON "CambioPreciosMcp"("usuarioId", "createdAt");

-- AddForeignKey
ALTER TABLE "CambioPreciosMcp" ADD CONSTRAINT "CambioPreciosMcp_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CambioPreciosMcp" ADD CONSTRAINT "CambioPreciosMcp_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Vista previa del conector MCP (doc 38, etapa 4): vence a los 10 minutos y nunca antes de crearse.
ALTER TABLE "CambioPreciosMcp" ADD CONSTRAINT "CambioPreciosMcp_vigencia" CHECK ("expiraEn" > "createdAt");
ALTER TABLE "CambioPreciosMcp" ADD CONSTRAINT "CambioPreciosMcp_cambios_lista" CHECK (jsonb_typeof("cambios") = 'array' AND jsonb_array_length("cambios") > 0);

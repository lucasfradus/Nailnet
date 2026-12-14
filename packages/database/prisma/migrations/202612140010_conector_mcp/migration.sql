-- Conector MCP para Claude, etapa 1 «Conexión» (D24, doc 38). Aditiva: tablas OAuth nuevas y el origen de
-- cada cambio auditado. Toda la auditoría existente queda con origen PANEL.

CREATE TYPE "OrigenAuditoria" AS ENUM ('PANEL', 'MCP');
CREATE TYPE "TipoTokenOAuth" AS ENUM ('ACCESO', 'RENOVACION');

-- Límites de intentos en /oauth/token y /oauth/registro, con el mismo registro que el login.
ALTER TYPE "TipoIntentoAcceso" ADD VALUE 'OAUTH_TOKEN';
ALTER TYPE "TipoIntentoAcceso" ADD VALUE 'OAUTH_REGISTRO';

ALTER TABLE "AuditLog" ADD COLUMN "origen" "OrigenAuditoria" NOT NULL DEFAULT 'PANEL';

CREATE TABLE "ClienteOAuth" (
    "id" UUID NOT NULL,
    "nombre" TEXT NOT NULL,
    "redirectUris" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClienteOAuth_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CodigoOAuth" (
    "id" UUID NOT NULL,
    "codigoHash" CHAR(64) NOT NULL,
    "usuarioId" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "clienteId" UUID NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "familia" UUID,

    CONSTRAINT "CodigoOAuth_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TokenOAuth" (
    "id" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "tipo" "TipoTokenOAuth" NOT NULL,
    "familia" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "organizacionId" UUID NOT NULL,
    "clienteId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "revocadoEn" TIMESTAMP(3),
    "ultimoUso" TIMESTAMP(3),

    CONSTRAINT "TokenOAuth_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CodigoOAuth_codigoHash_key" ON "CodigoOAuth"("codigoHash");
CREATE INDEX "CodigoOAuth_usuarioId_idx" ON "CodigoOAuth"("usuarioId");
CREATE UNIQUE INDEX "TokenOAuth_tokenHash_key" ON "TokenOAuth"("tokenHash");
CREATE INDEX "TokenOAuth_familia_idx" ON "TokenOAuth"("familia");
CREATE INDEX "TokenOAuth_usuarioId_tipo_idx" ON "TokenOAuth"("usuarioId", "tipo");

-- Igual que Sesion: solo hashes SHA-256 y vigencias con sentido.
ALTER TABLE "CodigoOAuth" ADD CONSTRAINT "CodigoOAuth_hash_formato" CHECK ("codigoHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "CodigoOAuth" ADD CONSTRAINT "CodigoOAuth_vigencia_valida" CHECK ("expiraEn" > "createdAt");
ALTER TABLE "TokenOAuth" ADD CONSTRAINT "TokenOAuth_hash_formato" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "TokenOAuth" ADD CONSTRAINT "TokenOAuth_vigencia_valida" CHECK ("expiraEn" > "createdAt");
-- Las redirect URIs se validan en el registro; la base garantiza al menos una.
ALTER TABLE "ClienteOAuth" ADD CONSTRAINT "ClienteOAuth_redirects" CHECK (cardinality("redirectUris") > 0);

ALTER TABLE "CodigoOAuth" ADD CONSTRAINT "CodigoOAuth_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CodigoOAuth" ADD CONSTRAINT "CodigoOAuth_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CodigoOAuth" ADD CONSTRAINT "CodigoOAuth_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "ClienteOAuth"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TokenOAuth" ADD CONSTRAINT "TokenOAuth_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TokenOAuth" ADD CONSTRAINT "TokenOAuth_organizacionId_fkey" FOREIGN KEY ("organizacionId") REFERENCES "Organizacion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TokenOAuth" ADD CONSTRAINT "TokenOAuth_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "ClienteOAuth"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

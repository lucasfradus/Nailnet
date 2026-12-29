-- Conversiones de Meta desde el servidor (doc 46, etapa 2).

-- Con qué navegador llegó la clienta que reservó en el portal y aceptó el aviso. Se borra a los 90 días.
CREATE TABLE "OrigenMeta" (
  "reservaId" UUID NOT NULL,
  "organizacionId" UUID NOT NULL,
  "fbp" TEXT,
  "fbc" TEXT,
  "userAgent" TEXT,
  "paginaUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrigenMeta_pkey" PRIMARY KEY ("reservaId")
);
CREATE UNIQUE INDEX "OrigenMeta_organizacionId_reservaId_key" ON "OrigenMeta"("organizacionId", "reservaId");
CREATE INDEX "OrigenMeta_createdAt_idx" ON "OrigenMeta"("createdAt");
ALTER TABLE "OrigenMeta" ADD CONSTRAINT "OrigenMeta_organizacionId_reservaId_fkey" FOREIGN KEY ("organizacionId", "reservaId") REFERENCES "Reserva"("organizacionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Aviso que se acepta al reservar, junto con los términos. Sin aceptarlo no se manda nada. Solo en las organizaciones que ya
-- publicaron términos; el texto se puede cambiar desde Consentimientos, con la misma clave.
INSERT INTO "ConsentimientoVersion" ("id", "organizacionId", "tipo", "clave", "version", "titulo", "texto")
SELECT gen_random_uuid(), o."id", 'TERMINOS', 'publicidad-meta', 1, 'Medición de nuestra publicidad',
  'Para saber qué anuncios funcionan, compartimos con Meta (Facebook e Instagram) tu email y tu teléfono convertidos en un código (hash), los identificadores de tu navegador y estos datos de tu turno: cuándo reservaste, qué servicios elegiste, en qué sede, si viniste y cuánto pagaste. Meta los usa para reconocer si viste un anuncio nuestro. No compartimos tu nombre ni tus alergias. Si no querés que lo hagamos, avisanos en el local o por WhatsApp y dejamos de compartir tu email, tu teléfono y los datos de tu visita.'
FROM "Organizacion" o
WHERE EXISTS (SELECT 1 FROM "ConsentimientoVersion" c WHERE c."organizacionId" = o."id" AND c."tipo" = 'TERMINOS')
  AND NOT EXISTS (SELECT 1 FROM "ConsentimientoVersion" c WHERE c."organizacionId" = o."id" AND c."clave" = 'publicidad-meta');

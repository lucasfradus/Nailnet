-- Comprobantes fiscales como fuente de incidencias (doc 28 y doc 36).
ALTER TYPE "FuenteIncidencia" ADD VALUE 'COMPROBANTE';

-- Reintentar vale para trabajos y, ahora, para comprobantes. Se compara como texto: un valor de enum recién
-- agregado no se puede usar como literal en la misma transacción.
ALTER TABLE "AccionIncidencia" DROP CONSTRAINT "AccionIncidencia_accion_fuente";
ALTER TABLE "AccionIncidencia" ADD CONSTRAINT "AccionIncidencia_accion_fuente" CHECK (
  ("accion" <> 'REINTENTADA' OR "fuente"::text IN ('TRABAJO', 'COMPROBANTE')) AND ("accion" <> 'DEVOLUCION_GESTIONADA' OR "fuente"::text = 'PAGO'));

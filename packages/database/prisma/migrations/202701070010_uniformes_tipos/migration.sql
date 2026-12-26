-- Doc 61 (D36): uniformes del staff. Los valores nuevos de tipos existentes van en su propia migración: PostgreSQL no
-- deja usarlos en la misma transacción que los agrega.
ALTER TYPE "TipoMovimientoStock" ADD VALUE 'UNIFORME_ENTREGA';
ALTER TYPE "TipoMovimientoStock" ADD VALUE 'UNIFORME_DEVOLUCION';
ALTER TYPE "TipoReciboStaff" ADD VALUE 'UNIFORME';
ALTER TYPE "TipoObservacionRecibo" ADD VALUE 'PRENDAS_NO_COINCIDEN';

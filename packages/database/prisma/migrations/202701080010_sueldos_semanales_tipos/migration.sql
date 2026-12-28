-- Sueldos semanales (doc 62). Los valores nuevos van en una migración aparte: PostgreSQL no permite usarlos en la misma
-- transacción que los agrega, y los CHECK de la siguiente los nombran.
ALTER TYPE "TipoModalidadPago" ADD VALUE 'MINIMO_SEMANAL';
ALTER TYPE "TipoModalidadPago" ADD VALUE 'HORA_COMISION';
ALTER TYPE "TipoModalidadPago" ADD VALUE 'SUELDO_SEMANAL';
ALTER TYPE "TipoLineaLiquidacion" ADD VALUE 'SUELDO_SEMANAL';
ALTER TYPE "TipoLineaLiquidacion" ADD VALUE 'MINIMO';

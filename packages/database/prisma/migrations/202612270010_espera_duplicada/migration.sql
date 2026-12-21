-- Doc 49: una espera anotada dos veces para la misma clienta se cierra como duplicada (no cuenta como «se fue»).
-- Aditiva: un valor nuevo del enum, sin tocar filas existentes.

ALTER TYPE "EstadoEspera" ADD VALUE 'DUPLICADA';

-- Doc 43: la clienta reservó con «cualquier profesional» (el motor eligió por menor carga). Los turnos
-- anteriores quedan en false: ese dato no se guardaba.
ALTER TABLE "ReservaItem" ADD COLUMN "eligioCualquiera" BOOLEAN NOT NULL DEFAULT false;

-- Doc 43: recepción cambió la profesional de un servicio sin moverlo de horario (no avisa a la clienta).
ALTER TYPE "TipoEventoReserva" ADD VALUE 'PROFESIONAL_CAMBIADA';

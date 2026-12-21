-- Doc 49: recepción cambió el servicio de un turno reservado, en el mismo horario (la clienta se equivocó al
-- reservar). No avisa a la clienta.
ALTER TYPE "TipoEventoReserva" ADD VALUE 'SERVICIO_CAMBIADO';

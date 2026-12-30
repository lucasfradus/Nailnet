# Origen de las reservas web · 2026-12-29

Pedido de Lucas del 2026-12-29: saber de dónde viene cada reserva del portal y compararlo con lo que informa Meta Ads. El pixel y los eventos están en el doc 46.

## Cómo se captura

Al abrir el portal se leen `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `campaign_id`, `adset_id`, `ad_id` y `fbclid`, más la página externa de la que vino (sin su consulta) y la hora. Quedan **7 días** en el `localStorage` del portal (`nailnet.origen`):

- Una visita con UTM reemplaza a la anterior. Una sin UTM no borra nada.
- Un anuncio (`utm_medium=paid`) solo lo reemplaza otro. Una visita posterior con otras UTM se guarda aparte, como última visita, y pasa a contar si el anuncio vence.
- Recargar o reabrir la dirección del anuncio es el mismo clic (mismo `fbclid`): no renueva los 7 días.
- Volver de Mercado Pago no es una visita nueva.
- Sin almacenamiento, el origen queda en memoria y sirve si se reserva en esa misma visita. Nada de esto puede impedir una reserva.

## Cómo se clasifica

Lo decide el servidor, que valida y recorta lo que manda el navegador y vuelve a controlar los 7 días.

| Origen | Cuándo |
|---|---|
| `META_PAGO` | `utm_source=meta` y `utm_medium=paid` |
| `ORGANICO` | `utm_medium=organic` |
| `OTRO` | Tiene otras UTM |
| `SIN_IDENTIFICAR` | No tiene UTM. Un `fbclid` solo no alcanza: Meta también lo agrega a los links orgánicos |
| Local | La cargó el personal. No se guarda: sale de `Reserva.canal` |
| Sin datos | Reserva web sin fila en `OrigenReserva`: anterior a esta medición, o falló el guardado |

**Nuevo o habitual**, al momento de reservar: habitual si ya tenía alguna reserva, web o del local, aunque la haya cancelado. No cuentan las que vencieron sin pagar la seña. Se busca por la ficha y por los últimos 10 números del teléfono, porque una ficha cargada en el local puede no tener email.

Se guarda después de tomar el turno, fuera de su transacción: si falla, la reserva queda hecha y el error va al log.

## Reporte

**Reportes → Origen de las reservas web** (`/reportes/origen`), con `reporte:leer`: master, franquiciado y administración de sede. Recepción no.

- Por **el día en que se hizo la reserva**, en la hora de la sede. Una reprogramada cuenta una vez, en su fecha original y con el estado del turno que quedó.
- Nuevos y habituales no incluyen canceladas ni vencidas sin seña, que van en su columna. La reserva cuenta desde que se crea, igual que `Schedule`.
- Las de Meta se agrupan por el id de campaña y de anuncio. Sin id, por el nombre.
- **Comparación:** el número de Meta se carga a mano por campaña y período exacto (`ReservasMeta`), y queda en la auditoría. Se compara con todas las reservas creadas, porque Meta también cuenta las que después se cancelan.

## Parámetros de los links

En cada anuncio, «Parámetros de URL»:

```
utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}&utm_term={{adset.name}}&campaign_id={{campaign.id}}&adset_id={{adset.id}}&ad_id={{ad.id}}
```

Fuera de los anuncios:

- Instagram: `https://turnos.sicurella57.ar/verdi?utm_source=instagram&utm_medium=organic&utm_campaign=bio`
- WhatsApp: `https://turnos.sicurella57.ar/verdi?utm_source=whatsapp&utm_medium=organic&utm_campaign=directo`
- Google: `https://turnos.sicurella57.ar/verdi?utm_source=google&utm_medium=organic&utm_campaign=perfil`

## Privacidad

`fbclid` y la página de origen se borran a los 90 días, como `OrigenMeta`. El resto no identifica a nadie y queda. Nada de esto se manda a Meta, salvo `tipo_cliente` en el `Schedule` del navegador (doc 46).

## Limitaciones

- El origen vive en un navegador. Quien toca el anuncio dentro de Instagram y reserva después en Safari o Chrome, o en otro aparato, queda sin identificar.
- Quien comparte la dirección con las UTM del anuncio lleva ese origen a la otra persona.
- Una clienta de antes de NailNet, sin reservas cargadas, figura como nueva.
- Dos personas con el mismo teléfono cuentan como la misma para «habitual».

## Código

- `apps/booking/src/origen.ts`: captura y reglas de reemplazo.
- `packages/contracts/src/publico.ts`: `validarOrigen`, con los largos máximos.
- `packages/domain/src/origen-reserva.ts`: clasificación.
- `packages/database/src/origen-reserva.ts`: guardado, reporte, número de Meta y limpieza.
- Migración `202701130020_origen_reserva`: tablas `OrigenReserva` y `ReservasMeta`. Solo agrega.

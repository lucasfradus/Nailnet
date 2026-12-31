/**
 * Saldo a favor de la clienta (doc 68). Cada seña de un turno cancelado es un crédito aparte: se sabe de qué pago
 * salió y cuánto queda. Importes en centavos.
 */
export type CreditoFavor = { id: string; disponible: bigint };

/** Reparte lo que se usa entre los créditos, del más viejo al más nuevo. Null si no alcanza. */
export function repartirSaldo(creditos: readonly CreditoFavor[], monto: bigint): { id: string; monto: bigint }[] | null {
  if (monto <= 0n) return monto === 0n ? [] : null;
  const usos: { id: string; monto: bigint }[] = [];
  let falta = monto;
  for (const c of creditos) {
    if (falta === 0n) break;
    if (c.disponible <= 0n) continue;
    const parte = c.disponible < falta ? c.disponible : falta;
    usos.push({ id: c.id, monto: parte });
    falta -= parte;
  }
  return falta === 0n ? usos : null;
}

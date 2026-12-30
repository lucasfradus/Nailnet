import { test } from "node:test";
import assert from "node:assert/strict";
import { atribuirReserva, clasificarVisita } from "../src/origen-reserva.ts";

const DIA = 86_400_000, VIDA = 7 * DIA;
const ahora = new Date("2026-12-29T15:00:00Z");
const visita = (utm: Partial<Record<"utmSource" | "utmMedium" | "utmCampaign", string>> = {}, dias = 0) =>
  ({ utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null, utmTerm: null, ...utm, visitaEn: new Date(ahora.getTime() - dias * DIA).toISOString() });
const META = { utmSource: "meta", utmMedium: "paid" }, BIO = { utmSource: "instagram", utmMedium: "organic" };

test("clasificación por UTM", () => {
  assert.equal(clasificarVisita(visita(META)), "META_PAGO");
  assert.equal(clasificarVisita(visita({ utmSource: "Meta", utmMedium: "PAID" })), "META_PAGO");
  assert.equal(clasificarVisita(visita(BIO)), "ORGANICO");
  assert.equal(clasificarVisita(visita({ utmSource: "google", utmMedium: "cpc" })), "OTRO");
  assert.equal(clasificarVisita(visita({ utmSource: "meta" })), "OTRO");
  assert.equal(clasificarVisita(visita({ utmCampaign: "volante" })), "OTRO");
  assert.equal(clasificarVisita({ ...visita(), fbclid: "abc" } as ReturnType<typeof visita>), "SIN_IDENTIFICAR", "fbclid solo no es pago");
  assert.equal(clasificarVisita(null), "SIN_IDENTIFICAR");
});

test("ventana de 7 días, también en el servidor", () => {
  const de = (principal: ReturnType<typeof visita>, ultima: ReturnType<typeof visita> | null = null) => atribuirReserva({ principal, ultima }, ahora, VIDA);
  assert.equal(de(visita(META, 3)).origen, "META_PAGO");
  assert.equal(de(visita(META, 7)).origen, "META_PAGO");
  assert.equal(de(visita(META, 8)).origen, "SIN_IDENTIFICAR");
  const dentro = de(visita(META, 3), visita(BIO, 1));
  assert.equal(dentro.origen, "META_PAGO");
  assert.equal(dentro.ultima?.utmSource, "instagram");
  const vencida = de(visita(META, 8), visita(BIO, 1));
  assert.deepEqual([vencida.origen, vencida.visita?.utmSource, vencida.ultima], ["ORGANICO", "instagram", null]);
  assert.equal(atribuirReserva(undefined, ahora, VIDA).origen, "SIN_IDENTIFICAR");
});

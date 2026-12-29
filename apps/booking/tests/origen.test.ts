import { test } from "node:test";
import assert from "node:assert/strict";
import { capturarOrigen, leerVisita, origenGuardado } from "../src/origen.ts";

// Origen de la visita (doc 67): qué se guarda en el navegador y por cuánto, sin navegador.

const BASE = "https://turnos.example/verdi";
const ANUNCIO = `${BASE}?utm_source=meta&utm_medium=paid&utm_campaign=Verano&utm_content=Video&campaign_id=120&adset_id=130&ad_id=140&fbclid=IwAR_1`;
const BIO = `${BASE}?utm_source=instagram&utm_medium=organic&utm_campaign=bio`;
const dia = (n: number) => new Date(Date.parse("2026-12-01T12:00:00Z") + n * 86_400_000);
function navegador() {
  const mapa = new Map<string, string>();
  const almacen = { getItem: (k: string) => mapa.get(k) ?? null, setItem: (k: string, v: string) => void mapa.set(k, v) };
  return { almacen, entrar: (url: string, n: number, referrer = "") => { capturarOrigen(url, referrer, dia(n), almacen); return origenGuardado(almacen)!; } };
}

test("lee los parámetros, el referrer externo sin consulta y la hora", () => {
  const v = leerVisita(new URL(ANUNCIO), "https://l.instagram.com/ruta?u=secreto", dia(0))!;
  assert.deepEqual(v, { utmSource: "meta", utmMedium: "paid", utmCampaign: "Verano", utmContent: "Video", utmTerm: null, campaignId: "120", adsetId: "130", adId: "140", fbclid: "IwAR_1", referrer: "https://l.instagram.com/ruta", visitaEn: dia(0).toISOString() });
  assert.equal(leerVisita(new URL(BASE), "https://turnos.example/otra", dia(0))!.referrer, null, "la propia página no es externa");
  assert.equal(leerVisita(new URL(`${BASE}?pago=retorno&payment_id=1`), "https://www.mercadopago.com.ar/", dia(0)), null, "volver de pagar no es otra visita");
});

test("volver sin UTM conserva el anuncio hasta 7 días", () => {
  const n = navegador();
  n.entrar(ANUNCIO, 0);
  assert.equal(n.entrar(BASE, 3, "https://www.google.com/").principal.utmSource, "meta");
  assert.equal(n.entrar(BASE, 3).principal.visitaEn, dia(0).toISOString(), "volver no renueva el plazo");
  assert.equal(n.entrar(BASE, 8).principal.utmSource, null);
});

test("recargar la dirección del anuncio no renueva el plazo; otro clic sí", () => {
  const n = navegador();
  n.entrar(ANUNCIO, 0);
  assert.equal(n.entrar(ANUNCIO, 5).principal.visitaEn, dia(0).toISOString());
  assert.equal(n.entrar(ANUNCIO, 8).principal.visitaEn, dia(0).toISOString(), "vencido, sigue vencido");
  assert.equal(n.entrar(ANUNCIO.replace("IwAR_1", "IwAR_2"), 8).principal.visitaEn, dia(8).toISOString());
});

test("un anuncio solo lo reemplaza otro; lo orgánico queda como última visita", () => {
  const n = navegador();
  assert.equal(n.entrar(BIO, 0).principal.utmSource, "instagram");
  assert.equal(n.entrar(ANUNCIO, 1).principal.utmSource, "meta", "el anuncio reemplaza a lo orgánico");
  const o = n.entrar(BIO, 2);
  assert.deepEqual([o.principal.utmSource, o.ultima?.utmSource], ["meta", "instagram"]);
  const otro = n.entrar(ANUNCIO.replace("Verano", "Otoño").replace("IwAR_1", "x2"), 3);
  assert.deepEqual([otro.principal.utmCampaign, otro.ultima], ["Otoño", null]);
  n.entrar(BIO, 9);
  assert.equal(n.entrar(BASE, 11).principal.utmSource, "instagram", "vencido el anuncio, queda la última");
});

test("sin almacenamiento, o con basura guardada, no se traba", () => {
  const roto = { getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("bloqueado"); } };
  capturarOrigen(ANUNCIO, "", dia(0), roto);
  assert.equal(origenGuardado(roto)?.principal.utmSource, "meta", "queda en memoria");
  const basura = { getItem: () => "{no es json", setItem: () => {} };
  capturarOrigen(BIO, "", dia(0), basura);
  assert.equal(origenGuardado(basura)?.principal.utmSource, "instagram");
  assert.doesNotThrow(() => capturarOrigen("no es una dirección", "", dia(0), basura));
});

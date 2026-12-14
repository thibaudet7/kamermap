// KamerMap — image Sentinel-2 à la demande (Copernicus Data Space Ecosystem, Sentinel Hub Process API).
// Entrée : { geometry: GeoJSON Polygon/MultiPolygon (WGS84), from: "AAAA-MM-JJ", to: "AAAA-MM-JJ",
//            maxCloud?: 0-100, mode?: "truecolor" | "falsecolor" | "ndvi" }
// Sortie : PNG découpé sur le polygone, pixel par pixel la date la plus récente sans nuage
//          (masque SCL : ombres, nuages, cirrus) ; en-tête x-bounds = "ouest,sud,est,nord".
// Secrets requis : SH_CLIENT_ID, SH_CLIENT_SECRET (client OAuth du tableau de bord Sentinel Hub du CDSE).
// Option : SH_PUBLIC = "true" pour ouvrir le service à tous ; sinon réservé aux administrateurs KamerMap.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "x-bounds, x-size",
};
const TOKEN_URL = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token";
const PROCESS_URL = "https://sh.dataspace.copernicus.eu/api/v1/process";
const MAX_KM2 = 2500;      // 50 km × 50 km environ
const MAX_DAYS = 120;
const MAX_PX = 1500;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

let cached: { token: string; exp: number } | null = null;
async function shToken(): Promise<string> {
  if (cached && Date.now() < cached.exp) return cached.token;
  const id = Deno.env.get("SH_CLIENT_ID"), secret = Deno.env.get("SH_CLIENT_SECRET");
  if (!id || !secret) throw new HttpError(503, "Sentinel Hub non configuré : ajoutez les secrets SH_CLIENT_ID et SH_CLIENT_SECRET dans Supabase.");
  const r = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
  });
  if (!r.ok) throw new HttpError(502, `Authentification Copernicus refusée (${r.status}). Vérifiez le client OAuth.`);
  const j = await r.json();
  cached = { token: j.access_token, exp: Date.now() + (Number(j.expires_in ?? 300) - 30) * 1000 };
  return cached.token;
}

function bbox(geom: { type: string; coordinates: unknown }) {
  let w = 180, s = 90, e = -180, n = -90;
  const walk = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === "number") {
      const [x, y] = c as number[];
      w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(geom.coordinates);
  return { w, s, e, n };
}

const BODY = {
  truecolor: "return [g(2.6*x.B04), g(2.6*x.B03), g(2.6*x.B02), 255];",
  falsecolor: "return [g(2.2*x.B08), g(2.6*x.B04), g(2.6*x.B03), 255];",
  ndvi: `const v = (x.B08 - x.B04) / (x.B08 + x.B04 + 1e-6);
    const c = colorBlend(v, [-0.2, 0, 0.2, 0.4, 0.6, 0.8],
      [[0.05,0.05,0.4],[0.75,0.75,0.75],[0.86,0.86,0.42],[0.55,0.75,0.33],[0.2,0.6,0.2],[0,0.35,0]]);
    return [255*c[0], 255*c[1], 255*c[2], 255];`,
};

function evalscript(mode: keyof typeof BODY) {
  return `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B02", "B03", "B04", "B08", "SCL", "dataMask"] }],
    output: { bands: 4, sampleType: "UINT8" },
    mosaicking: "ORBIT"
  };
}
// Classes SCL écartées : 0 sans donnée, 1 saturé, 3 ombre de nuage, 8-9 nuages, 10 cirrus
const BAD = [0, 1, 3, 8, 9, 10];
function g(v) { return Math.max(0, Math.min(255, 255 * Math.pow(Math.max(v, 0), 1 / 1.15))); }
function pick(samples) {
  for (let i = 0; i < samples.length; i++) {        // du plus récent au plus ancien
    const x = samples[i];
    if (x.dataMask === 1 && BAD.indexOf(x.SCL) < 0) return x;
  }
  for (let i = 0; i < samples.length; i++) if (samples[i].dataMask === 1) return samples[i];
  return null;
}
function evaluatePixel(samples) {
  const x = pick(samples);
  if (!x) return [0, 0, 0, 0];
  ${BODY[mode]}
}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { error: "Méthode non autorisée" });
  try {
    // Accès : administrateurs KamerMap (session vérifiée par OTP), sauf si SH_PUBLIC = "true"
    if (Deno.env.get("SH_PUBLIC") !== "true") {
      const auth = req.headers.get("Authorization") ?? "";
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
        global: { headers: { Authorization: auth } },
      });
      const { data, error } = await sb.rpc("km_is_admin");
      if (error || data !== true) throw new HttpError(403, "Service réservé aux administrateurs KamerMap connectés (avec code OTP).");
    }

    const p = await req.json();
    const geom = p.geometry;
    if (!geom || !["Polygon", "MultiPolygon"].includes(geom.type)) throw new HttpError(400, "Géométrie attendue : polygone GeoJSON (WGS84).");
    const from = String(p.from ?? ""), to = String(p.to ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new HttpError(400, "Dates attendues au format AAAA-MM-JJ.");
    const days = (Date.parse(to) - Date.parse(from)) / 86400000;
    if (!(days >= 0)) throw new HttpError(400, "La date de fin doit suivre la date de début.");
    if (days > MAX_DAYS) throw new HttpError(400, `Période limitée à ${MAX_DAYS} jours (quota Copernicus).`);
    const mode = (["truecolor", "falsecolor", "ndvi"].includes(p.mode) ? p.mode : "truecolor") as keyof typeof BODY;
    const maxCloud = Math.max(0, Math.min(100, Number(p.maxCloud ?? 60)));

    const b = bbox(geom);
    const lat = (b.s + b.n) / 2;
    const wKm = (b.e - b.w) * 111.32 * Math.cos(lat * Math.PI / 180), hKm = (b.n - b.s) * 110.57;
    if (wKm * hKm > MAX_KM2) throw new HttpError(400, `Zone trop grande (${Math.round(wKm * hKm)} km²). Maximum : ${MAX_KM2} km².`);
    // Résolution native de 10 m, plafonnée à MAX_PX pixels sur le plus grand côté
    const k = Math.min(1, MAX_PX / Math.max(wKm * 100, hKm * 100));
    const width = Math.max(32, Math.round(wKm * 100 * k)), height = Math.max(32, Math.round(hKm * 100 * k));

    const r = await fetch(PROCESS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "image/png", Authorization: `Bearer ${await shToken()}` },
      body: JSON.stringify({
        input: {
          bounds: { geometry: geom, properties: { crs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84" } },
          data: [{
            type: "sentinel-2-l2a",
            dataFilter: { timeRange: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` }, maxCloudCoverage: maxCloud },
          }],
        },
        output: { width, height, responses: [{ identifier: "default", format: { type: "image/png" } }] },
        evalscript: evalscript(mode),
      }),
    });
    if (!r.ok) {
      const t = await r.text();
      let m = t;
      try { m = JSON.parse(t)?.error?.message ?? t; } catch { /* texte brut */ }
      throw new HttpError(r.status === 429 ? 429 : 502, `Sentinel Hub (${r.status}) : ${m}`.slice(0, 400));
    }
    return new Response(await r.arrayBuffer(), {
      headers: { ...CORS, "Content-Type": "image/png", "x-bounds": `${b.w},${b.s},${b.e},${b.n}`, "x-size": `${width}x${height}` },
    });
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    return json(500, { error: String(e) });
  }
});

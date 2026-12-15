// KamerMap — paiement des cartes hors ligne par Flutterwave (flux « Standard »).
//
// Actions (paramètre ?action=…) :
//   init     POST {area, tok, email?, phone?, name?, lang?} → crée le paiement et renvoie le lien de paiement Flutterwave
//   return   GET  (redirection de Flutterwave après paiement) → vérifie, enregistre la licence, renvoie vers l'application
//   status   POST {tx_ref, tok} → revérifie un paiement auprès de Flutterwave et renvoie son état
//   webhook  POST (notification de Flutterwave, en-tête verif-hash) → vérifie et enregistre la licence
//
// Secrets à créer dans Supabase (Edge Functions > Secrets) :
//   FLW_SECRET_KEY     clé secrète Flutterwave (FLWSECK-…)
//   FLW_WEBHOOK_HASH   « secret hash » saisi dans Flutterwave > Settings > Webhooks
//   FLW_DEFAULT_EMAIL  (facultatif) e-mail utilisé quand le client n'en donne pas
// SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont fournis automatiquement.
//
// Aucun montant ni aucune licence ne vient de l'application : le prix est lu dans km_offline_areas
// et chaque paiement est revérifié auprès de l'API Flutterwave avant d'ouvrir l'accès.

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const FLW_KEY = Deno.env.get("FLW_SECRET_KEY") ?? "";
const FLW_HASH = Deno.env.get("FLW_WEBHOOK_HASH") ?? "";
const DEF_EMAIL = Deno.env.get("FLW_DEFAULT_EMAIL") ?? "clients@kamermap.app";
const FLW = "https://api.flutterwave.com/v3";
const APP_RETURN = "kamermap://pay-callback";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

async function sb(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Base ${r.status}: ${t}`);
  return t ? JSON.parse(t) : null;
}
const rpc = (fn: string, args: unknown) => sb(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function txRef() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = crypto.getRandomValues(new Uint8Array(14));
  return "KM-" + [...b].map((x) => A[x % A.length]).join("");
}

async function flw(path: string, init: RequestInit = {}) {
  const r = await fetch(`${FLW}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${FLW_KEY}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  return { ok: r.ok, body: b as Record<string, any> };
}

/** Revérifie une transaction auprès de Flutterwave puis l'enregistre (licence si réussie). */
async function verifyAndGrant(opts: { id?: string | number | null; txRef?: string | null }) {
  let r;
  if (opts.id) r = await flw(`/transactions/${encodeURIComponent(String(opts.id))}/verify`);
  else if (opts.txRef) r = await flw(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(opts.txRef)}`);
  else return "unknown";
  const d = r.body?.data;
  if (!r.ok || r.body?.status !== "success" || !d) return "pending";
  if (opts.txRef && d.tx_ref !== opts.txRef) return "mismatch";
  return await rpc("km_pay_grant", {
    p_tx_ref: d.tx_ref, p_flw_id: d.id, p_amount: d.amount, p_currency: d.currency,
    p_status: d.status, p_type: d.payment_type ?? null, p_raw: {
      id: d.id, tx_ref: d.tx_ref, flw_ref: d.flw_ref, amount: d.amount, charged_amount: d.charged_amount,
      currency: d.currency, status: d.status, payment_type: d.payment_type, created_at: d.created_at,
      customer: { email: d.customer?.email, phone: d.customer?.phone_number },
    },
  });
}

function returnPage(status: string, tx: string) {
  const ok = status === "successful";
  const url = `${APP_RETURN}?tx_ref=${encodeURIComponent(tx)}&status=${encodeURIComponent(status)}`;
  const t = ok
    ? ["Paiement confirmé", "Payment confirmed", "Votre carte hors ligne est débloquée. Retournez dans KamerMap pour la télécharger.", "Your offline map is unlocked. Go back to KamerMap to download it."]
    : status === "pending"
    ? ["Paiement en cours de confirmation", "Payment being confirmed", "Validez le paiement sur votre téléphone si on vous le demande, puis retournez dans KamerMap.", "Approve the payment on your phone if asked, then go back to KamerMap."]
    : ["Paiement non abouti", "Payment not completed", "Aucun montant n'a été débloqué pour cette carte. Vous pouvez réessayer depuis KamerMap.", "Nothing was charged for this map. You can try again from KamerMap."];
  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KamerMap</title><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f3ee;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1f2933}
.c{background:#fff;border-radius:20px;box-shadow:0 10px 40px rgba(0,0,0,.08);padding:32px 26px;max-width:380px;margin:20px;text-align:center;animation:in .5s ease}
@keyframes in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
.i{width:64px;height:64px;border-radius:50%;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;font-size:30px;background:${ok ? "#e5f6ec" : status === "pending" ? "#fff4dd" : "#fde8e8"}}
h1{font-size:19px;margin:0 0 4px}h2{font-size:13px;color:#7b8794;font-weight:500;margin:0 0 14px}p{margin:6px 0;color:#52606d}
a.b{display:inline-block;margin-top:18px;background:#1d6b4f;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600}
small{display:block;margin-top:16px;color:#9aa5b1;font-size:12px}</style></head><body><div class="c">
<div class="i">${ok ? "✓" : status === "pending" ? "⏳" : "✕"}</div><h1>${t[0]}</h1><h2>${t[1]}</h2><p>${t[2]}</p><p><i>${t[3]}</i></p>
<a class="b" href="${url}">Retourner dans KamerMap · Back to KamerMap</a><small>Réf. ${tx.replace(/[^A-Z0-9-]/gi, "")}</small></div>
<script>setTimeout(function(){location.href=${JSON.stringify(url)}},1200)</script></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const action = u.searchParams.get("action") ?? "";
  try {
    if (!FLW_KEY && action !== "webhook") return json({ error: "Paiement non configuré : secret FLW_SECRET_KEY absent." }, 503);

    if (action === "init" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const area = Number(b.area), tok = String(b.tok ?? "");
      if (!Number.isInteger(area) || tok.length < 32) return json({ error: "Requête invalide." }, 400);
      const a = (await sb(`km_offline_areas?id=eq.${area}&enabled=is.true&select=id,label,price_xaf`))?.[0];
      if (!a) return json({ error: "Zone inconnue." }, 404);
      if (a.price_xaf <= 0) return json({ error: "Cette zone est gratuite." }, 400);
      if (await rpc("km_offline_access", { area, tok })) return json({ error: "Déjà acheté sur ce téléphone.", owned: true }, 409);
      const hash = await sha256(tok);
      const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email ?? "")) ? String(b.email) : DEF_EMAIL;
      const phone = String(b.phone ?? "").replace(/[^\d+]/g, "").slice(0, 16) || undefined;
      const name = String(b.name ?? "").trim().slice(0, 80) || "Client KamerMap";
      const tx = txRef();
      await sb("km_payments", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ tx_ref: tx, area_id: area, device_hash: hash, amount: a.price_xaf, currency: "XAF", customer_email: email === DEF_EMAIL ? null : email, customer_phone: phone ?? null }),
      });
      const en = b.lang === "en";
      const r = await flw("/payments", {
        method: "POST",
        body: JSON.stringify({
          tx_ref: tx, amount: a.price_xaf, currency: "XAF",
          redirect_url: `${SB_URL}/functions/v1/kamermap-pay?action=return`,
          payment_options: "mobilemoneyfranco, card, ussd, banktransfer, account",
          customer: { email, phonenumber: phone, name },
          customizations: {
            title: "KamerMap",
            description: en ? `Offline map — ${a.label} Subdivision` : `Carte hors ligne — Arrondissement de ${a.label}`,
          },
          meta: { area, device: hash.slice(0, 16) },
          configurations: { session_duration: 30, max_retry_attempt: 5 },
        }),
      });
      if (!r.ok || r.body?.status !== "success") return json({ error: "Flutterwave : " + (r.body?.message ?? "erreur") }, 502);
      return json({ link: r.body.data.link, tx_ref: tx, amount: a.price_xaf, currency: "XAF" });
    }

    if (action === "return") {
      const tx = u.searchParams.get("tx_ref") ?? "";
      const id = u.searchParams.get("transaction_id");
      const st = u.searchParams.get("status") ?? "";
      let res = st === "cancelled" ? "cancelled" : "pending";
      if (tx && st !== "cancelled") res = await verifyAndGrant({ id, txRef: tx });
      if (tx && st === "cancelled") await rpc("km_pay_grant", { p_tx_ref: tx, p_flw_id: null, p_amount: 0, p_currency: "XAF", p_status: "cancelled", p_type: null, p_raw: {} });
      return returnPage(res, tx);
    }

    if (action === "status" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const tx = String(b.tx_ref ?? ""), tok = String(b.tok ?? "");
      if (!/^KM-[A-Z0-9]{8,}$/.test(tx) || tok.length < 32) return json({ error: "Requête invalide." }, 400);
      const p = (await sb(`km_payments?tx_ref=eq.${tx}&select=status,area_id,device_hash`))?.[0];
      if (!p || p.device_hash !== await sha256(tok)) return json({ error: "Paiement inconnu." }, 404);
      const s = p.status === "successful" ? "successful" : await verifyAndGrant({ txRef: tx });
      return json({ status: s, area: p.area_id });
    }

    if (action === "webhook" && req.method === "POST") {
      if (!FLW_HASH || req.headers.get("verif-hash") !== FLW_HASH) return json({ error: "Signature invalide." }, 401);
      const b = await req.json().catch(() => ({}));
      const d = b?.data ?? b;
      if (d?.id && d?.tx_ref?.startsWith?.("KM-")) await verifyAndGrant({ id: d.id, txRef: d.tx_ref });
      return json({ ok: true });
    }

    return json({ error: "Action inconnue." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Erreur serveur." }, 500);
  }
});

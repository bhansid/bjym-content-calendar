// Receives the /join form and adds a row to the Google Sheet (via its Apps Script web app).
// Every submission is also kept in Netlify Blobs as a backup, so nothing is lost if Google is down.
import { getStore } from "@netlify/blobs";
import { env } from "../lib/core.mjs";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

export default async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  let d;
  try { d = await req.json(); } catch (_) { return json({ ok: false, error: "bad_json" }, 400); }
  if (d.website) return json({ ok: true });                       // spam bot filled the hidden field

  const row = {
    name: clip(d.name, 80), mobile: clip(d.mobile, 10).replace(/\D/g, ""), dob: clip(d.dob, 10),
    current: clip(d.current, 120), previous: clip(d.previous, 160), district: clip(d.district, 40),
    assembly: clip(d.assembly, 80), message: clip(d.message, 1000), source: clip(d.source, 200),
  };
  if (!row.name || !/^[6-9]\d{9}$/.test(row.mobile) || !/^\d{4}-\d{2}-\d{2}$/.test(row.dob)) return json({ ok: false, error: "invalid" }, 400);

  const at = new Date().toISOString();
  const id = `${at}-${row.mobile}`;
  try { await getStore("join-submissions").setJSON(id, { ...row, at }); } catch (e) { console.error("backup failed", e); }

  const url = env("JOIN_SHEET_URL");
  if (!url) { console.error("JOIN_SHEET_URL not set – kept in backup only"); return json({ ok: true, stored: "backup" }); }
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "text/plain;charset=utf-8" }, body: JSON.stringify({ ...row, token: env("JOIN_SHEET_TOKEN") }), redirect: "follow" });
    const j = await r.json().catch(() => null);
    if (!j?.ok) { console.error("sheet said", r.status, j); return json({ ok: true, stored: "backup" }); }
    return json({ ok: true });
  } catch (e) {
    console.error("sheet error", e);
    return json({ ok: true, stored: "backup" });
  }
};

export const config = { path: "/api/join", method: "POST" };

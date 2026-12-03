// Yuva Samvad (video questions answered by Arun) and Karyakarta of the Week.
// Videos and photos are uploaded in 4 MB pieces (Netlify's per-request limit is ~6 MB) and
// stored in Netlify Blobs. Nothing is public until the team approves it in /admin.
import { getStore } from "@netlify/blobs";
import { createHmac, randomBytes } from "node:crypto";
import { env, listDocs, mutate, readSession } from "../lib/core.mjs";

const CHUNK = 4 * 1024 * 1024;
const LIMITS = { video: 200 * 1024 * 1024, photo: 12 * 1024 * 1024 };
const media = () => getStore({ name: "samvad-media", consistency: "strong" });
const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...h } });
const fail = (m, s = 400) => json({ ok: false, error: m }, s);
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const secret = () => env("SESSION_SECRET") || ("cal:" + env("EDITOR_PASSWORD"));
const tok = (fid) => createHmac("sha256", secret()).update("up:" + fid).digest("base64url").slice(0, 32);
const FID = /^[a-z0-9]{20}$/;
const newId = () => Date.now().toString(36) + randomBytes(5).toString("hex");

async function meta(fid) { return FID.test(fid) ? await media().get(`${fid}/meta`, { type: "json" }) : null; }
async function setPublic(fid, on) {
  const m = await meta(fid); if (!m) return;
  m.public = !!on; await media().setJSON(`${fid}/meta`, m);
}
function pub(q) { // fields safe to show on the public wall (no phone numbers)
  return { id: q.id, name: q.name, district: q.district, assembly: q.assembly || "", place: q.place, group: q.group, groupSize: q.groupSize,
    topic: q.topic, text: q.text, video: q.fid || "", at: q.at,
    answer: q.status === "answered" ? { video: q.answerFid || "", link: q.answerLink || "", text: q.answerText || "", at: q.answeredAt } : null };
}
function pubK(k) {
  return { id: k.id, name: k.name, district: k.district, assembly: k.assembly || "", mandal: k.mandal, role: k.role, story: k.featuredStory || k.story,
    photo: k.photo || "", week: k.week || "" };
}

// Stream a stored file, honouring Range requests so phones can seek in videos.
async function serve(req, fid, admin) {
  const m = await meta(fid);
  if (!m || !m.done || (!m.public && !admin)) return new Response("Not found", { status: 404 });
  const size = m.size, total = m.chunks;
  let start = 0, end = size - 1, status = 200;
  const range = req.headers.get("range");
  if (range) {
    const r = /bytes=(\d*)-(\d*)/.exec(range);
    if (r) {
      if (r[1] === "" && r[2]) { start = Math.max(0, size - +r[2]); }
      else { start = +r[1] || 0; if (r[2]) end = Math.min(+r[2], size - 1); }
      if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      // keep each response to at most 2 pieces so the function stays fast
      end = Math.min(end, (Math.floor(start / CHUNK) + 2) * CHUNK - 1, size - 1);
      status = 206;
    }
  }
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
  const parts = [];
  for (let i = first; i <= last && i < total; i++) {
    const buf = new Uint8Array(await media().get(`${fid}/${i}`, { type: "arrayBuffer" }));
    const from = i === first ? start - i * CHUNK : 0;
    const to = i === last ? end - i * CHUNK + 1 : buf.length;
    parts.push(buf.subarray(from, to));
  }
  const body = new Blob(parts);
  const h = { "content-type": m.type || "application/octet-stream", "accept-ranges": "bytes", "content-length": String(body.size),
    "cache-control": m.public ? "public, max-age=86400" : "private, no-store" };
  if (status === 206) h["content-range"] = `bytes ${start}-${end}/${size}`;
  return new Response(body, { status, headers: h });
}

export default async (req) => {
  const url = new URL(req.url);
  const a = url.searchParams.get("a") || "";
  const admin = readSession(req) === "editor";
  const body = async () => { try { return await req.json(); } catch (_) { return {}; } };

  try {
    switch (a) {
      // ---------- uploads ----------
      case "init": {
        if (req.method !== "POST") return fail("method", 405);
        const { kind, size, type } = await body();
        if (!LIMITS[kind]) return fail("kind");
        if (!(size > 0) || size > LIMITS[kind]) return fail(kind === "video" ? "Video is too large (max 200 MB)" : "Photo is too large (max 12 MB)");
        const okType = kind === "video" ? /^video\//.test(type) : /^image\//.test(type);
        if (!okType) return fail("Wrong file type");
        const fid = randomBytes(10).toString("hex");
        await media().setJSON(`${fid}/meta`, { kind, size, type: clip(type, 60), chunks: Math.ceil(size / CHUNK), done: false, public: false, at: new Date().toISOString() });
        return json({ ok: true, fid, token: tok(fid), chunk: CHUNK });
      }
      case "chunk": {
        if (req.method !== "PUT") return fail("method", 405);
        const fid = url.searchParams.get("fid") || "", i = +url.searchParams.get("i");
        if (!FID.test(fid) || url.searchParams.get("t") !== tok(fid)) return fail("forbidden", 403);
        const m = await meta(fid); if (!m || m.done) return fail("upload closed", 409);
        if (!Number.isInteger(i) || i < 0 || i >= m.chunks) return fail("bad piece");
        const buf = await req.arrayBuffer();
        const expect = i === m.chunks - 1 ? m.size - i * CHUNK : CHUNK;
        if (buf.byteLength !== expect) return fail("piece size mismatch");
        await media().set(`${fid}/${i}`, buf);
        return json({ ok: true });
      }
      case "finish": {
        const { fid, token } = await body();
        if (!FID.test(fid || "") || token !== tok(fid)) return fail("forbidden", 403);
        const m = await meta(fid); if (!m) return fail("missing");
        const { blobs } = await media().list({ prefix: `${fid}/` });
        const have = new Set(blobs.map(b => b.key));
        for (let i = 0; i < m.chunks; i++) if (!have.has(`${fid}/${i}`)) return fail("upload incomplete");
        m.done = true; await media().setJSON(`${fid}/meta`, m);
        return json({ ok: true });
      }
      case "file":
        return serve(req, url.searchParams.get("fid") || "", admin);

      // ---------- public submissions ----------
      case "ask": {
        if (req.method !== "POST") return fail("method", 405);
        const d = await body();
        if (d.website) return json({ ok: true });
        const q = {
          name: clip(d.name, 80), mobile: clip(d.mobile, 10).replace(/\D/g, ""), district: clip(d.district, 40),
          assembly: clip(d.assembly, 80), place: clip(d.place, 120), group: !!d.group, groupSize: clip(d.groupSize, 10), topic: clip(d.topic, 60),
          text: clip(d.text, 600), fid: FID.test(d.fid || "") ? d.fid : "", status: "pending", at: new Date().toISOString(),
        };
        const lat = +d.lat, lng = +d.lng;
        if (d.lat !== "" && d.lat != null && isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) { q.lat = lat; q.lng = lng; q.acc = Math.round(+d.acc) || null; }
        if (!q.name || !/^[6-9]\d{9}$/.test(q.mobile)) return fail("Please enter your name and a valid mobile number");
        if (!q.district || !q.assembly) return fail("Please enter your Zila and Vidhan Sabha");
        if (!q.fid && q.text.length < 5) return fail("Please record a video or type your question");
        if (q.fid) { const m = await meta(q.fid); if (!m?.done || m.kind !== "video" || d.token !== tok(q.fid)) return fail("Video upload not finished"); }
        const id = newId();
        await mutate("samvad", docs => { docs[id] = q; });
        return json({ ok: true });
      }
      case "wall": {
        const qs = (await listDocs("samvad")).map(({ id, data }) => ({ id, ...data }))
          .filter(q => q.status === "approved" || q.status === "answered")
          .sort((x, y) => (y.answeredAt || y.at).localeCompare(x.answeredAt || x.at)).slice(0, 60).map(pub);
        const ks = (await listDocs("karyakarta")).map(({ id, data }) => ({ id, ...data }))
          .filter(k => k.status === "featured").sort((x, y) => (y.featuredAt || "").localeCompare(x.featuredAt || "")).map(pubK);
        return json({ ok: true, questions: qs, karyakarta: ks }, 200, { "cache-control": "public, max-age=15" });
      }

      // ---------- team (logged in as editor) ----------
      case "admin": {
        if (!admin) return fail("login", 401);
        const qs = (await listDocs("samvad")).map(({ id, data }) => ({ id, ...data })).sort((x, y) => y.at.localeCompare(x.at));
        const ks = (await listDocs("karyakarta")).map(({ id, data }) => ({ id, ...data })).sort((x, y) => y.at.localeCompare(x.at));
        return json({ ok: true, questions: qs, karyakarta: ks });
      }
      case "q": {
        if (!admin) return fail("login", 401);
        const d = await body();
        let item;
        await mutate("samvad", docs => {
          const q = docs[d.id]; if (!q) return;
          if (d.delete) { item = { ...q, deleted: true }; delete docs[d.id]; return; }
          if (["pending", "approved", "answered", "rejected"].includes(d.status)) q.status = d.status;
          if ("answerLink" in d) { const l = clip(d.answerLink, 300); q.answerLink = /^https?:\/\//i.test(l) ? l : ""; }
          if ("answerText" in d) q.answerText = clip(d.answerText, 1000);
          if ("answerFid" in d) q.answerFid = FID.test(d.answerFid || "") ? d.answerFid : "";
          if (q.status === "answered" && !q.answeredAt) q.answeredAt = new Date().toISOString();
          item = { ...q };
        });
        if (!item) return fail("not found", 404);
        const show = !item.deleted && (item.status === "approved" || item.status === "answered");
        if (item.fid) await setPublic(item.fid, show);
        if (item.answerFid) await setPublic(item.answerFid, show && item.status === "answered");
        return json({ ok: true });
      }
      case "kadd": {
        if (!admin) return fail("login", 401);
        const d = await body();
        const k = {
          name: clip(d.name, 80), mobile: clip(d.mobile, 10).replace(/\D/g, ""), district: clip(d.district, 40),
          assembly: clip(d.assembly, 80), mandal: clip(d.mandal, 80), role: clip(d.role, 100), story: clip(d.story, 1500),
          photo: FID.test(d.photo || "") ? d.photo : "", week: clip(d.week, 40),
          status: d.publish ? "featured" : "draft", at: new Date().toISOString(),
        };
        if (d.publish) k.featuredAt = k.at;
        if (!k.name || !k.district || !k.story) return fail("Name, Zila and the story are needed");
        if (k.photo) { const m = await meta(k.photo); if (!m?.done || m.kind !== "photo") return fail("Photo upload not finished"); }
        const id = newId();
        await mutate("karyakarta", docs => { docs[id] = k; });
        if (k.photo) await setPublic(k.photo, k.status === "featured");
        return json({ ok: true, id });
      }
      case "k": {
        if (!admin) return fail("login", 401);
        const d = await body();
        let item;
        await mutate("karyakarta", docs => {
          const k = docs[d.id]; if (!k) return;
          if (d.delete) { item = { ...k, deleted: true }; delete docs[d.id]; return; }
          for (const [f, n] of [["name", 80], ["mobile", 10], ["district", 40], ["assembly", 80], ["mandal", 80], ["role", 100], ["story", 1500]])
            if (f in d) k[f] = clip(d[f], n);
          if ("photo" in d && FID.test(d.photo || "")) k.photo = d.photo;
          if (["draft", "featured", "removed", "pending", "shortlisted", "rejected"].includes(d.status)) {
            if (d.status === "featured" && k.status !== "featured") k.featuredAt = new Date().toISOString();
            k.status = d.status;
          }
          if ("week" in d) k.week = clip(d.week, 40);
          if ("featuredStory" in d) k.featuredStory = clip(d.featuredStory, 1500);
          item = { ...k };
        });
        if (!item) return fail("not found", 404);
        if (item.photo) await setPublic(item.photo, !item.deleted && item.status === "featured");
        return json({ ok: true });
      }
    }
    return fail("unknown action", 404);
  } catch (e) {
    console.error(e);
    return fail("Server busy, please try again", 500);
  }
};

export const config = { path: "/api/samvad" };

// Yuva Samvad (video questions answered by Arun) and Karyakarta of the Week.
// Videos and photos are uploaded in 4 MB pieces (Netlify's per-request limit is ~6 MB) and
// stored in Netlify Blobs. Nothing is public until the team approves it in /admin.
import { getStore } from "@netlify/blobs";
import { createHmac, randomBytes } from "node:crypto";
import { env, listDocs, mutate, readSession } from "../lib/core.mjs";
import { NEWS_SEED } from "../lib/news-seed.mjs";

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
const LIVE = (q) => q.status === "live" || q.status === "approved" || q.status === "answered";
const STAGES = ["received", "review", "working", "resolved"];
function pub(q) { // what the public wall may show: no names, no phone numbers
  const showVideo = q.feature && q.fid;
  return { id: q.id, district: q.district, assembly: q.assembly || "", place: q.place || "", group: !!q.group, groupSize: q.groupSize || "",
    topic: q.topic || "", title: q.summary || (q.feature ? q.text : "") || "", stage: q.stage || "received",
    assignee: q.assignee || "", update: q.update || "", updatedAt: q.updatedAt || q.at, at: q.at,
    video: showVideo ? q.fid : "",
    answer: (q.answerFid || q.answerLink || q.answerText) ? { video: q.answerFid || "", link: q.answerLink || "", text: q.answerText || "" } : null };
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


// ---------- link preview (news) ----------
const UA = "Mozilla/5.0 (compatible; facebookexternalhit/1.1; +http://www.facebook.com/externalhit_uatext.php)";
const ytId = (u) => (u.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/))([\w-]{11})/) || [])[1];
const decode = (t) => String(t || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).trim();
function metaTag(html, ...names) {
  for (const n of names) {
    const re1 = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${n}["'][^>]*content=["']([^"']*)["']`, "i");
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']${n}["']`, "i");
    const m = html.match(re1) || html.match(re2);
    if (m && m[1]) return decode(m[1]);
  }
  return "";
}
async function storeImage(url) {
  try {
    const r = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(8000) });
    const type = (r.headers.get("content-type") || "").split(";")[0];
    if (!r.ok || !type.startsWith("image/")) return "";
    const buf = await r.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > LIMITS.photo) return "";
    const fid = randomBytes(10).toString("hex"), chunks = Math.ceil(buf.byteLength / CHUNK);
    for (let i = 0; i < chunks; i++) await media().set(`${fid}/${i}`, buf.slice(i * CHUNK, (i + 1) * CHUNK));
    await media().setJSON(`${fid}/meta`, { kind: "photo", size: buf.byteLength, type, chunks, done: true, public: false, at: new Date().toISOString(), from: url });
    return fid;
  } catch (_) { return ""; }
}
async function linkPreview(url) {
  const out = { link: url, title: "", source: "", summary: "", date: "", type: "Digital", image: "", imageUrl: "" };
  const host = new URL(url).hostname.replace(/^www\.|^m\./, "");
  out.source = { "youtube.com": "YouTube", "youtu.be": "YouTube", "instagram.com": "Instagram", "facebook.com": "Facebook", "fb.watch": "Facebook", "x.com": "X", "twitter.com": "X" }[host] || "";
  const yt = ytId(url);
  if (yt) {
    out.type = "TV";
    try { const o = await (await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(8000) })).json();
      out.title = o.title || ""; out.source = o.author_name || "YouTube"; } catch (_) {}
    out.imageUrl = `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`;
  }
  if (!yt || !out.title) {
    try {
      const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en-IN,en;q=0.9,hi;q=0.8" }, redirect: "follow", signal: AbortSignal.timeout(9000) });
      const html = (await r.text()).slice(0, 600000);
      out.title = out.title || metaTag(html, "og:title", "twitter:title") || decode((html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]);
      out.summary = metaTag(html, "og:description", "twitter:description", "description");
      out.source = out.source || metaTag(html, "og:site_name", "application-name") || host;
      out.imageUrl = out.imageUrl || metaTag(html, "og:image:secure_url", "og:image", "twitter:image", "twitter:image:src");
      const icon = (html.match(/<link[^>]+rel=["'](?:apple-touch-icon(?:-precomposed)?)["'][^>]*>/i) || html.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]*>/i) || [""])[0];
      out.logoUrl = decode((icon.match(/href=["']([^"']+)["']/i) || [])[1] || "");
      const d = metaTag(html, "article:published_time", "datePublished", "publish-date", "pubdate", "og:updated_time") || (html.match(/"datePublished"\s*:\s*"([^"]+)"/) || [])[1] || "";
      if (/^\d{4}-\d{2}-\d{2}/.test(d)) out.date = d.slice(0, 10);
      if (!out.source || out.source === host) out.source = out.source || host;
    } catch (_) {}
  }
  if (/instagram|facebook|fb\.watch|x\.com|twitter/.test(host) || yt) out.type = yt ? "TV" : "Digital";
  if (out.imageUrl) { try { out.imageUrl = new URL(out.imageUrl, url).href; } catch (_) {} out.image = await storeImage(out.imageUrl); }
  if (out.logoUrl && !yt) { try { out.logo = await storeImage(new URL(out.logoUrl, url).href); } catch (_) {} }
  out.title = out.title.slice(0, 200); out.summary = out.summary.slice(0, 600);
  return out;
}

// First run: load the starting news list. Afterwards, fill missing pictures/dates from each link in the background.
async function ensureNewsSeed() {
  const flags = Object.fromEntries((await listDocs("flags")).map(({ id, data }) => [id, data]));
  const done = new Set(flags.newsSeedLinks?.links || []);
  if (NEWS_SEED.every(n => done.has(n.link))) return;
  const news = await listDocs("news");
  if (flags.newsSeeded && !flags.newsSeedLinks) news.forEach(({ data }) => data.link && done.add(data.link)); // first version already seeded these
  const add = NEWS_SEED.filter(n => !done.has(n.link));
  if (!add.length && flags.newsSeedLinks) return;
  let mine = false;
  await mutate("flags", docs => {
    const cur = new Set(docs.newsSeedLinks?.links || []);
    if (add.every(n => cur.has(n.link)) && docs.newsSeedLinks) return;
    docs.newsSeedLinks = { links: [...new Set([...cur, ...done, ...add.map(n => n.link)])] }; mine = true;
  });
  if (!mine || !add.length) return;
  const base = Date.now();
  await mutate("news", docs => {
    add.forEach((n, i) => { docs["s" + createHmac("sha1", "x").update(n.link).digest("hex").slice(0, 12)] = { ...n, image: "", status: "published", needsPreview: true, tries: 0, at: new Date(base - i * 1000).toISOString() }; });
  });
}
async function fillPreviews(limit = 3) {
  const todo = (await listDocs("news")).filter(({ data }) => data.needsPreview && (data.tries || 0) < 3 && data.link).slice(0, limit);
  await Promise.all(todo.map(async ({ id, data }) => {
    let pv = null;
    try { pv = await Promise.race([linkPreview(data.link), new Promise(r => setTimeout(() => r(null), 12000))]); } catch (_) {}
    await mutate("news", docs => {
      const n = docs[id]; if (!n) return;
      n.tries = (n.tries || 0) + 1;
      if (pv) {
        if (pv.image && (!n.image || n.force)) n.image = pv.image;
        if (pv.logo && !n.logo) n.logo = pv.logo;
        if (pv.date && (!n.date || n.force)) n.date = pv.date;
        if (!n.title && pv.title) n.title = pv.title;
        if (!n.summary && pv.summary) n.summary = pv.summary;
      }
      n.force = false;
      if ((n.image && n.date) || n.tries >= 3) n.needsPreview = false;
    });
    if (pv?.image) await setPublic(pv.image, true);
    if (pv?.logo) await setPublic(pv.logo, true);
  }));
}

export default async (req, context) => {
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
          text: clip(d.text, 600), fid: FID.test(d.fid || "") ? d.fid : "", feature: !!d.feature, status: "pending", stage: "received", at: new Date().toISOString(),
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
      case "fill": {
        if (req.method !== "POST") return fail("method", 405);
        await fillPreviews(4);
        const left = (await listDocs("news")).filter(({ data }) => data.status === "published" && data.needsPreview && (data.tries || 0) < 3).length;
        return json({ ok: true, left });
      }
      case "wall": {
        await ensureNewsSeed();
        const qs = (await listDocs("samvad")).map(({ id, data }) => ({ id, ...data }))
          .filter(LIVE).sort((x, y) => (y.updatedAt || y.at).localeCompare(x.updatedAt || x.at)).slice(0, 120).map(pub);
        const ks = (await listDocs("karyakarta")).map(({ id, data }) => ({ id, ...data }))
          .filter(k => k.status === "featured").sort((x, y) => (y.featuredAt || "").localeCompare(x.featuredAt || "")).map(pubK);
        const ns = (await listDocs("news")).map(({ id, data }) => ({ id, ...data })).filter(n => n.status === "published")
          .sort((x, y) => (y.date || "").localeCompare(x.date || "") || y.at.localeCompare(x.at))
          .map(n => ({ id: n.id, title: n.title, source: n.source, type: n.type, date: n.date, link: n.link, summary: n.summary, image: n.image || "", logo: n.logo || "", pending: !!(n.needsPreview && (n.tries || 0) < 3) }));
        const pending = (await listDocs("news")).some(({ data }) => data.needsPreview && (data.tries || 0) < 3);
        if (pending && context?.waitUntil) context.waitUntil(fillPreviews(3).catch(e => console.error("previews", e)));
        return json({ ok: true, questions: qs, karyakarta: ks, news: ns }, 200, { "cache-control": "public, max-age=15" });
      }

      // ---------- team (logged in as editor) ----------
      case "admin": {
        if (!admin) return fail("login", 401);
        const qs = (await listDocs("samvad")).map(({ id, data }) => ({ id, ...data })).sort((x, y) => y.at.localeCompare(x.at));
        const ks = (await listDocs("karyakarta")).map(({ id, data }) => ({ id, ...data })).sort((x, y) => y.at.localeCompare(x.at));
        await ensureNewsSeed();
        const ns = (await listDocs("news")).map(({ id, data }) => ({ id, ...data })).sort((x, y) => (y.date || "").localeCompare(x.date || "") || y.at.localeCompare(x.at));
        return json({ ok: true, questions: qs, karyakarta: ks, news: ns });
      }
      case "preview": {
        if (!admin) return fail("login", 401);
        const { url: u } = await body();
        let link; try { link = new URL(String(u || "").trim()); } catch (_) { return fail("Please paste a full link starting with https://"); }
        if (!/^https?:$/.test(link.protocol)) return fail("Please paste a full link starting with https://");
        return json({ ok: true, preview: await linkPreview(link.href) });
      }
      case "n": {
        if (!admin) return fail("login", 401);
        const d = await body();
        const fields = (n) => {
          for (const [f, l] of [["title", 200], ["source", 80], ["summary", 600]]) if (f in d) n[f] = clip(d[f], l);
          if ("type" in d) n.type = ["Print", "TV", "Digital"].includes(d.type) ? d.type : "Print";
          if ("date" in d) n.date = /^\d{4}-\d{2}-\d{2}$/.test(d.date || "") ? d.date : "";
          if ("link" in d) { const l = clip(d.link, 400); n.link = /^https?:\/\//i.test(l) ? l : ""; }
          if ("image" in d && FID.test(d.image || "")) n.image = d.image;
          if (d.removeImage) n.image = "";
          if (d.refresh) { n.needsPreview = true; n.tries = 0; n.force = true; }
          if (["published", "draft"].includes(d.status)) n.status = d.status;
        };
        let item, id = d.id;
        if (!id) {
          const n = { at: new Date().toISOString(), status: "published" }; fields(n);
          if (!n.title) return fail("Please add a headline");
          id = newId(); item = n;
          await mutate("news", docs => { docs[id] = n; });
        } else {
          await mutate("news", docs => {
            const n = docs[id]; if (!n) return;
            if (d.delete) { item = { ...n, deleted: true }; delete docs[id]; return; }
            fields(n); item = { ...n };
          });
          if (!item) return fail("not found", 404);
        }
        if (item.image) await setPublic(item.image, !item.deleted && item.status === "published");
        if (d.refresh) await fillPreviews(1);
        return json({ ok: true, id });
      }
      case "q": {
        if (!admin) return fail("login", 401);
        const d = await body();
        let item;
        await mutate("samvad", docs => {
          const q = docs[d.id]; if (!q) return;
          if (d.delete) { item = { ...q, deleted: true }; delete docs[d.id]; return; }
          const now = new Date().toISOString();
          if (["pending", "live", "rejected"].includes(d.status)) q.status = d.status;
          if (STAGES.includes(d.stage) && d.stage !== q.stage) { q.stage = d.stage; q.updatedAt = now; }
          if ("summary" in d) q.summary = clip(d.summary, 160);
          if ("assignee" in d) q.assignee = clip(d.assignee, 120);
          if ("update" in d && clip(d.update, 400) !== (q.update || "")) { q.update = clip(d.update, 400); q.updatedAt = now; }
          if ("answerLink" in d) { const l = clip(d.answerLink, 300); q.answerLink = /^https?:\/\//i.test(l) ? l : ""; }
          if ("answerText" in d) q.answerText = clip(d.answerText, 1000);
          if ("answerFid" in d && FID.test(d.answerFid || "")) { q.answerFid = d.answerFid; q.updatedAt = now; }
          if (q.status === "live" && !q.liveAt) { q.liveAt = now; q.updatedAt = q.updatedAt || now; }
          item = { ...q };
        });
        if (!item) return fail("not found", 404);
        const live = !item.deleted && LIVE(item);
        if (item.fid) await setPublic(item.fid, live && !!item.feature);
        if (item.answerFid) await setPublic(item.answerFid, live);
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

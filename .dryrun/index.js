var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/access.js
var certs = { keys: null, fetched: 0 };
function b64urlToBytes(s) {
  return Uint8Array.from(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
}
__name(b64urlToBytes, "b64urlToBytes");
async function getKeys(team) {
  if (certs.keys && Date.now() - certs.fetched < 36e5) return certs.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs HTTP ${res.status}`);
  certs = { keys: (await res.json()).keys, fetched: Date.now() };
  return certs.keys;
}
__name(getKeys, "getKeys");
async function verifyAccess(request, env, aud) {
  const team = env.ACCESS_TEAM_DOMAIN;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !aud || !token) return null;
  try {
    const [h, p, s] = token.split(".");
    const header = JSON.parse(Buffer.from(b64urlToBytes(h)).toString());
    const payload = JSON.parse(Buffer.from(b64urlToBytes(p)).toString());
    const jwk = (await getKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk || header.alg !== "RS256") return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
    if (!valid) return null;
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const now = Date.now() / 1e3;
    return auds.includes(aud) && payload.exp > now && payload.iss === `https://${team}` ? payload : null;
  } catch {
    return null;
  }
}
__name(verifyAccess, "verifyAccess");

// public/photo-picker/rules.js
function limits(target, total) {
  const need = Math.min(target, total);
  return { need, l1: Math.min(need * 4, total), l2: Math.min(need * 2, total), l3: need };
}
__name(limits, "limits");
var inRange = /* @__PURE__ */ __name((round, counts2, lim) => counts2[`l${round}`] >= lim.need && counts2[`l${round}`] <= lim[`l${round}`], "inRange");
function notReadyMessage(r, counts2, lim) {
  const n = counts2[`l${r}`];
  return n < lim.need ? `Round ${r} has only ${n}. It needs at least ${lim.need} before you move on.` : `Round ${r} has ${n}, over its limit of ${lim[`l${r}`]}. Remove ${n - lim[`l${r}`]} before you move on.`;
}
__name(notReadyMessage, "notReadyMessage");
function cantFinish(counts2, lim) {
  if (counts2.l3 !== lim.need) return `Pick exactly ${lim.need} in round 3 to finish. You have ${counts2.l3}.`;
  for (const r of [1, 2]) if (counts2[`l${r}`] > lim[`l${r}`]) return notReadyMessage(r, counts2, lim);
  return null;
}
__name(cantFinish, "cantFinish");
var canFinish = /* @__PURE__ */ __name((counts2, lim) => cantFinish(counts2, lim) === null, "canFinish");

// src/picks.js
var MAX_TABS = 12;
var DAILY_UPLOADS = 2e3;
var MAX_VIEW_BYTES = 25e5;
var MAX_THUMB_BYTES = 3e5;
var json = /* @__PURE__ */ __name((data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" } }), "json");
var names = /* @__PURE__ */ __name((env) => String(env.PICKS_NAMES || "Alex,Sam").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 2), "names");
var otherOf = /* @__PURE__ */ __name((env, me) => names(env).find((v) => v !== me), "otherOf");
var slugify = /* @__PURE__ */ __name((s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40), "slugify");
function voterFor(env, email) {
  for (const pair of String(env.PICKS_VOTERS || "").split(",")) {
    const [address, name] = pair.split(":").map((s) => s.trim());
    if (address && address.toLowerCase() === email.toLowerCase() && names(env).includes(name)) return name;
  }
  return null;
}
__name(voterFor, "voterFor");
async function identify(request, env) {
  if (env.PICKS_LOCAL_BYPASS === "1" && !env.PICKS_ACCESS_AUD) {
    const as = decodeURIComponent((request.headers.get("Cookie") || "").match(/(?:^|;\s*)picks_as=([^;]+)/)?.[1] || "");
    return { me: names(env).includes(as) ? as : names(env)[0], local: true };
  }
  const payload = await verifyAccess(request, env, env.PICKS_ACCESS_AUD);
  const me = payload?.email ? voterFor(env, payload.email) : null;
  return me ? { me, local: false } : null;
}
__name(identify, "identify");
var LIVE = "p.removed_at IS NULL";
var COUNT_AT = /* @__PURE__ */ __name((n) => `(SELECT COUNT(*) FROM picks_votes v JOIN picks_photos p ON p.collection = v.collection AND p.id = v.photo_id AND ${LIVE}
     WHERE v.collection = ?1 AND v.voter = ?2 AND v.level >= ${n})`, "COUNT_AT");
async function counts(env, slug, voter) {
  return env.PICKS_DB.prepare(
    `SELECT COUNT(*) AS viewed, COALESCE(SUM(v.level >= 1), 0) AS l1, COALESCE(SUM(v.level >= 2), 0) AS l2,
            COALESCE(SUM(v.level >= 3), 0) AS l3
       FROM picks_votes v JOIN picks_photos p ON p.collection = v.collection AND p.id = v.photo_id AND ${LIVE}
      WHERE v.collection = ? AND v.voter = ?`
  ).bind(slug, voter).first();
}
__name(counts, "counts");
var getCollection = /* @__PURE__ */ __name((env, slug) => env.PICKS_DB.prepare(
  `SELECT slug, name, target, (SELECT COUNT(*) FROM picks_photos p WHERE p.collection = c.slug AND ${LIVE}) AS total
       FROM picks_collections c WHERE slug = ?`
).bind(slug).first(), "getCollection");
var limitsOf = /* @__PURE__ */ __name((collection) => limits(collection.target, collection.total), "limitsOf");
async function finishers(env, collection) {
  const { results: results2 } = await env.PICKS_DB.prepare("SELECT voter FROM picks_done WHERE collection = ?").bind(collection.slug).all();
  const done = /* @__PURE__ */ new Set();
  for (const { voter } of results2) {
    if (collection.total && canFinish(await counts(env, collection.slug, voter), limitsOf(collection))) done.add(voter);
    else await env.PICKS_DB.prepare("DELETE FROM picks_done WHERE collection = ? AND voter = ?").bind(collection.slug, voter).run();
  }
  return done;
}
__name(finishers, "finishers");
async function myState(env, collection, me) {
  const done = await finishers(env, collection);
  const other = otherOf(env, me);
  return {
    collection,
    limits: limitsOf(collection),
    counts: await counts(env, collection.slug, me),
    done: done.has(me),
    otherDone: done.has(other),
    revealed: done.has(me) && done.has(other)
  };
}
__name(myState, "myState");
async function home(env, me, local) {
  const { results: results2 } = await env.PICKS_DB.prepare(
    `SELECT c.slug, c.name, c.target, (SELECT COUNT(*) FROM picks_photos p WHERE p.collection = c.slug AND ${LIVE}) AS total
       FROM picks_collections c ORDER BY c.position, c.name`
  ).all();
  return json({ me, other: otherOf(env, me), names: names(env), local, collections: results2 });
}
__name(home, "home");
async function collectionPage(env, me, collection) {
  const { results: results2 } = await env.PICKS_DB.prepare(
    `SELECT p.id, p.album, p.title, p.taken_at AS takenAt, p.tagged_both AS both, p.width AS w, p.height AS h,
            p.source_name AS file, p.added_by AS addedBy, v.level
       FROM picks_photos p
       LEFT JOIN picks_votes v ON v.collection = p.collection AND v.photo_id = p.id AND v.voter = ?
      WHERE p.collection = ? AND ${LIVE}
      ORDER BY p.taken_at IS NULL, p.taken_at, p.source_name, p.id`
  ).bind(me, collection.slug).all();
  return json({ ...await myState(env, collection, me), photos: results2 });
}
__name(collectionPage, "collectionPage");
async function results(env, me, collection) {
  const done = await finishers(env, collection);
  const other = otherOf(env, me);
  if (!done.has(me) || !done.has(other)) return json({ error: "Hidden until you've both finished this tab." }, 403);
  const { results: rows } = await env.PICKS_DB.prepare(
    `SELECT p.id, COALESCE(a.level, 0) AS mine, COALESCE(b.level, 0) AS theirs
       FROM picks_photos p
       LEFT JOIN picks_votes a ON a.collection = p.collection AND a.photo_id = p.id AND a.voter = ?1
       LEFT JOIN picks_votes b ON b.collection = p.collection AND b.photo_id = p.id AND b.voter = ?2
      WHERE p.collection = ?3 AND ${LIVE} AND (a.level >= 1 OR b.level >= 1)
      ORDER BY COALESCE(a.level, 0) + COALESCE(b.level, 0) DESC, p.taken_at, p.source_name`
  ).bind(me, other, collection.slug).all();
  return json({ items: rows.map((r) => ({ id: r.id, mine: r.mine, theirs: r.theirs })) });
}
__name(results, "results");
async function vote(env, me, collection, body) {
  const { id, level } = body;
  if (typeof id !== "string" || !Number.isInteger(level) || level < 0 || level > 3) return json({ error: "Bad request." }, 400);
  const slug = collection.slug;
  const photo = await env.PICKS_DB.prepare("SELECT 1 FROM picks_photos p WHERE collection = ? AND id = ? AND " + LIVE).bind(slug, id).first();
  if (!photo) return json({ error: "Not found" }, 404);
  const row = await env.PICKS_DB.prepare("SELECT level FROM picks_votes WHERE collection = ? AND voter = ? AND photo_id = ?").bind(slug, me, id).first();
  const current = row?.level ?? 0;
  if (level > current + 1) return json({ error: "Hearts are added one round at a time." }, 400);
  const lim = limitsOf(collection);
  if (level > current && level >= 2) {
    const extra = level === 3 ? ` AND ${COUNT_AT(3)} < ?5` : "";
    const res = await env.PICKS_DB.prepare(
      `UPDATE picks_votes SET level = ${level}, updated_at = ?4
        WHERE collection = ?1 AND voter = ?2 AND photo_id = ?3
          AND ${COUNT_AT(level - 1)} BETWEEN ?5 AND ?6${extra}`
    ).bind(slug, me, id, Date.now(), lim.need, lim[`l${level - 1}`]).run();
    if (!res.meta.changes) {
      const c = await counts(env, slug, me);
      if (!inRange(level - 1, c, lim)) return json({ error: notReadyMessage(level - 1, c, lim) }, 409);
      return json({ error: `You've picked all ${lim.need}. Remove one to add another.` }, 409);
    }
  } else {
    await env.PICKS_DB.prepare(
      `INSERT INTO picks_votes (collection, voter, photo_id, level, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (collection, voter, photo_id) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at`
    ).bind(slug, me, id, level, Date.now()).run();
  }
  return json(await myState(env, collection, me));
}
__name(vote, "vote");
async function promote(env, me, collection, body) {
  const { level } = body;
  if (level !== 2 && level !== 3) return json({ error: "Bad request." }, 400);
  const lim = limitsOf(collection);
  const n = (await counts(env, collection.slug, me))[`l${level - 1}`];
  if (n !== lim.need) return json({ error: `That only works with exactly ${lim.need} photos. You have ${n}.` }, 409);
  await env.PICKS_DB.prepare(
    `UPDATE picks_votes SET level = ?, updated_at = ? WHERE collection = ? AND voter = ? AND level = ?
        AND photo_id IN (SELECT id FROM picks_photos WHERE collection = ? AND removed_at IS NULL)`
  ).bind(level, Date.now(), collection.slug, me, level - 1, collection.slug).run();
  return json(await myState(env, collection, me));
}
__name(promote, "promote");
async function seen(env, me, slug, body) {
  const ids = Array.isArray(body.ids) ? body.ids.filter((s) => typeof s === "string").slice(0, 100) : [];
  if (ids.length) {
    const insert = env.PICKS_DB.prepare(
      `INSERT OR IGNORE INTO picks_votes (collection, voter, photo_id, level, updated_at)
       SELECT collection, ?1, id, 0, ?2 FROM picks_photos WHERE collection = ?3 AND id = ?4 AND removed_at IS NULL`
    );
    await env.PICKS_DB.batch(ids.map((id) => insert.bind(me, Date.now(), slug, id)));
  }
  return json({ ok: true });
}
__name(seen, "seen");
async function finish(env, me, collection, body) {
  if (body.done === false) {
    await env.PICKS_DB.prepare("DELETE FROM picks_done WHERE collection = ? AND voter = ?").bind(collection.slug, me).run();
  } else {
    if (body.done !== true) return json({ error: "Bad request." }, 400);
    const why = cantFinish(await counts(env, collection.slug, me), limitsOf(collection));
    if (why || !collection.total) return json({ error: why || "There are no photos in this tab." }, 409);
    await env.PICKS_DB.prepare(
      `INSERT INTO picks_done (collection, voter, done_at) VALUES (?, ?, ?)
       ON CONFLICT (collection, voter) DO UPDATE SET done_at = excluded.done_at`
    ).bind(collection.slug, me, Date.now()).run();
  }
  return json(await myState(env, collection, me));
}
__name(finish, "finish");
async function setTarget(env, me, collection, body) {
  const { target } = body;
  if (!Number.isInteger(target) || target < 1 || target > 2e3) return json({ error: "Pick a number from 1 to 2000." }, 400);
  await env.PICKS_DB.prepare("UPDATE picks_collections SET target = ? WHERE slug = ?").bind(target, collection.slug).run();
  return json(await myState(env, { ...collection, target }, me));
}
__name(setTarget, "setTarget");
async function remove(env, me, collection, body) {
  const row = await env.PICKS_DB.prepare("SELECT added_by FROM picks_photos WHERE collection = ? AND id = ? AND removed_at IS NULL").bind(collection.slug, String(body.id)).first();
  if (!row) return json({ error: "Not found" }, 404);
  if (row.added_by !== me) return json({ error: `Only ${row.added_by || "the person who added it"} can remove this photo.` }, 403);
  await env.PICKS_DB.prepare("UPDATE picks_photos SET removed_at = ? WHERE collection = ? AND id = ?").bind(Date.now(), collection.slug, String(body.id)).run();
  return json(await myState(env, await getCollection(env, collection.slug), me));
}
__name(remove, "remove");
async function exists(env, body) {
  const slug = slugify(String(body.collection || ""));
  const ids = (Array.isArray(body.ids) ? body.ids : []).filter((s) => /^[0-9a-f]{24}$/.test(s)).slice(0, 100);
  if (!slug || !ids.length) return json({ have: [] });
  const { results: results2 } = await env.PICKS_DB.prepare(
    `SELECT id FROM picks_photos WHERE collection = ? AND removed_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`
  ).bind(slug, ...ids).all();
  return json({ have: results2.map((r) => r.id) });
}
__name(exists, "exists");
var isJpeg = /* @__PURE__ */ __name(async (file) => {
  const b = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  return b[0] === 255 && b[1] === 216 && b[2] === 255;
}, "isJpeg");
async function upload(request, env, me) {
  let form;
  let meta;
  try {
    form = await request.formData();
    meta = JSON.parse(String(form.get("meta")));
  } catch {
    return json({ error: "Bad request." }, 400);
  }
  const view = form.get("view");
  const thumb = form.get("thumb");
  const text = /* @__PURE__ */ __name((v, max) => typeof v === "string" && v.length <= max ? v.trim() : null, "text");
  const dim = /* @__PURE__ */ __name((v) => Number.isInteger(v) && v >= 1 && v <= 4096, "dim");
  const tab = text(meta.tab, 40);
  const album = text(meta.album ?? "", 80);
  const title = meta.title == null ? null : text(meta.title, 120);
  const file = text(meta.file, 200);
  const takenAt = meta.takenAt == null ? null : /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(meta.takenAt) ? meta.takenAt : false;
  if (!tab || !slugify(tab) || album === null || !file || takenAt === false || !/^[0-9a-f]{24}$/.test(String(meta.id)) || !dim(meta.width) || !dim(meta.height) || !(view instanceof File) || !(thumb instanceof File)) {
    return json({ error: "Bad request." }, 400);
  }
  if (view.size > MAX_VIEW_BYTES || thumb.size > MAX_THUMB_BYTES || !await isJpeg(view) || !await isJpeg(thumb)) {
    return json({ error: "That file isn't a photo the site accepts." }, 400);
  }
  const slug = slugify(tab);
  const id = meta.id;
  const db = env.PICKS_DB;
  const dayStart = (/* @__PURE__ */ new Date()).setUTCHours(0, 0, 0, 0);
  const today = await db.prepare("SELECT COUNT(*) AS n FROM picks_photos WHERE added_by = ? AND added_at >= ?").bind(me, dayStart).first();
  if (today.n >= DAILY_UPLOADS) return json({ error: `That's ${DAILY_UPLOADS} photos today. Carry on tomorrow.` }, 429);
  const used = await db.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM picks_photos").first();
  if (used.n >= Number(env.PICKS_MAX_BYTES || 9e9)) return json({ error: "The site's photo storage is full." }, 507);
  const existing = await db.prepare("SELECT removed_at FROM picks_photos WHERE collection = ? AND id = ?").bind(slug, id).first();
  if (existing && existing.removed_at === null) return json({ status: "exists" });
  if (!await db.prepare("SELECT 1 FROM picks_collections WHERE slug = ?").bind(slug).first()) {
    const tabs = await db.prepare("SELECT COUNT(*) AS n FROM picks_collections").first();
    if (tabs.n >= MAX_TABS) return json({ error: `There are already ${MAX_TABS} tabs.` }, 409);
    await db.prepare("INSERT OR IGNORE INTO picks_collections (slug, name) VALUES (?, ?)").bind(slug, tab).run();
  }
  if (existing) {
    await db.prepare("UPDATE picks_photos SET removed_at = NULL WHERE collection = ? AND id = ?").bind(slug, id).run();
    return json({ status: "restored" });
  }
  const jpeg = { httpMetadata: { contentType: "image/jpeg" } };
  await env.PHOTOS.put(`v/${id}.jpg`, await view.arrayBuffer(), jpeg);
  await env.PHOTOS.put(`t/${id}.jpg`, await thumb.arrayBuffer(), jpeg);
  await db.prepare(
    `INSERT OR IGNORE INTO picks_photos (collection, id, album, title, taken_at, tagged_both, width, height, bytes, source_name, added_by, added_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(slug, id, album, title, takenAt, meta.both ? 1 : 0, meta.width, meta.height, view.size + thumb.size, file, me, Date.now()).run();
  return json({ status: "added" });
}
__name(upload, "upload");
async function image(env, size, id) {
  const obj = await env.PHOTOS.get(`${size}/${id}.jpg`);
  if (!obj) return new Response("Not found", { status: 404 });
  return new Response(obj.body, {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable", "X-Robots-Tag": "noindex" }
  });
}
__name(image, "image");
async function handle(request, env, url) {
  const who = await identify(request, env);
  if (!who) return new Response("Forbidden", { status: 403 });
  const { me, local } = who;
  const path = url.pathname;
  const method = request.method;
  let m = path.match(/^\/picks\/img\/(t|v)\/([0-9a-f]{24})\.jpg$/);
  if (m && method === "GET") return image(env, m[1], m[2]);
  if (path.startsWith("/picks/api/")) {
    if (path === "/picks/api/home" && method === "GET") return home(env, me, local);
    if (path === "/picks/api/upload" && method === "POST") return upload(request, env, me);
    if (path === "/picks/api/exists" && method === "POST") {
      if (!(request.headers.get("Content-Type") || "").includes("application/json")) return json({ error: "JSON only" }, 415);
      return exists(env, await request.json().catch(() => ({})));
    }
    m = path.match(/^\/picks\/api\/c\/([a-z0-9-]{1,40})(?:\/(results|vote|promote|seen|done|target|remove))?$/);
    if (!m) return json({ error: "Not found" }, 404);
    const collection = await getCollection(env, m[1]);
    if (!collection) return json({ error: "Not found" }, 404);
    const action = m[2];
    if (method === "GET") {
      if (!action) return collectionPage(env, me, collection);
      if (action === "results") return results(env, me, collection);
    }
    if (method === "POST" && action) {
      if (!(request.headers.get("Content-Type") || "").includes("application/json")) return json({ error: "JSON only" }, 415);
      let body;
      try {
        body = await request.json() || {};
      } catch {
        return json({ error: "Bad request." }, 400);
      }
      if (action === "vote") return vote(env, me, collection, body);
      if (action === "promote") return promote(env, me, collection, body);
      if (action === "seen") return seen(env, me, collection.slug, body);
      if (action === "done") return finish(env, me, collection, body);
      if (action === "target") return setTarget(env, me, collection, body);
      if (action === "remove") return remove(env, me, collection, body);
    }
    return json({ error: "Not found" }, 404);
  }
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", "private, no-store");
  out.headers.set("X-Robots-Tag", "noindex");
  return out;
}
__name(handle, "handle");

// src/index.js
var index_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/picks" || url.pathname.startsWith("/picks/")) return handle(request, env, url);
    return env.ASSETS.fetch(request);
  }
};
export {
  index_default as default
};
//# sourceMappingURL=index.js.map

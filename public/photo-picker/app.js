// The photo picker page. The private site (/picks/) and the public demo (/photo-picker/) both run this file;
// each sets window.PICKS_CONFIG first to say where photos and data come from.
import * as rules from "./rules.js";

const CFG = window.PICKS_CONFIG || {};
const imgUrl = CFG.img || ((size, id) => `/picks/img/${size}/${id}.jpg`);
const PAGE = 120;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const hearts = (n) => "♥".repeat(n);

let home = null; // { me, other, local, collections }
let data = null; // the open tab: { collection, limits, counts, done, otherDone, revealed, photos }
let byId = new Map();
let round = 1; // 1, 2, 3 or "compare"
let filters = { album: "", unviewed: false, mine: false, both: false };
let list = []; // photos currently on screen, in order
let shown = 0;
let results = null; // compare view
let loadSeq = 0;
let index = 0; // position in the viewer

// ---------- server ----------

async function fetchApi(path, body) {
  let res;
  try {
    res = await fetch(`/picks/api/${path}`, body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }
      : undefined);
  } catch {
    // Also what an expired Cloudflare Access session looks like to fetch.
    throw new Error("Couldn't reach the site. Reload the page to sign in again.");
  }
  const out = await res.json().catch(() => null);
  if (!res.ok || !out) {
    throw new Error(out?.error || (res.status === 403 || res.ok ? "Your sign-in expired. Reload the page." : `Something went wrong (${res.status}).`));
  }
  return out;
}
const api = CFG.api || fetchApi;

// Writes go one at a time so quick taps arrive in order.
let queue = Promise.resolve();
const enqueue = (fn) => (queue = queue.then(fn, fn));

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  // The viewer is a modal dialog, so the message has to sit inside it to be visible.
  ($("viewer").open ? $("viewer") : document.body).append($("toast"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 4000);
}

function applyState(state) {
  if (!data || state.collection.slug !== data.collection.slug) return;
  const wasRevealed = data.revealed;
  Object.assign(data, state);
  if (wasRevealed !== data.revealed) results = null;
  renderRounds();
  renderStatus();
}

// ---------- hearts ----------

const level = (p) => p.level ?? 0;

function localCounts() {
  const c = { viewed: 0, l1: 0, l2: 0, l3: 0 };
  for (const p of data.photos) {
    if (p.level !== null) c.viewed++;
    for (const n of [1, 2, 3]) if (level(p) >= n) c[`l${n}`]++;
  }
  return c;
}

function toggle(photo, r) {
  const next = level(photo) >= r ? r - 1 : r;
  const L = data.limits;
  if (next > level(photo)) {
    // Adding a heart needs the round before it in range, and round 3 stops at the final number.
    if (r >= 2 && !rules.inRange(r - 1, data.counts, L)) return toast(rules.notReadyMessage(r - 1, data.counts, L));
    if (r === 3 && data.counts.l3 >= L.need) return toast(`You've picked all ${L.need}. Remove one to add another.`);
  }
  // Un-hearting from an earlier round also drops the later hearts, so check first.
  if (level(photo) > r && !confirm(`Remove this photo from round ${r}? It loses its later hearts too.`)) return;
  const before = photo.level;
  const slug = data.collection.slug;
  photo.level = next;
  data.counts = localCounts();
  paint(photo);
  renderRounds();
  renderStatus();
  enqueue(async () => {
    try {
      applyState(await api(`c/${slug}/vote`, { id: photo.id, level: next }));
    } catch (e) {
      photo.level = before;
      toast(e.message);
      if (data?.collection.slug === slug) {
        data.counts = localCounts();
        paint(photo);
        renderRounds();
        renderStatus();
      }
    }
  });
}

// ---------- viewed tracking ----------

let seenIds = [];
let seenSlug = null;
let seenTimer;
function flushSeen() {
  clearTimeout(seenTimer);
  if (!seenIds.length) return;
  const ids = seenIds.splice(0);
  const slug = seenSlug;
  enqueue(() => api(`c/${slug}/seen`, { ids }).catch((e) => toast(e.message)));
}
function markSeen(photo) {
  if (photo.level !== null) return;
  photo.level = 0;
  data.counts.viewed++;
  seenSlug = data.collection.slug;
  seenIds.push(photo.id);
  clearTimeout(seenTimer);
  if (seenIds.length >= 10) flushSeen();
  else seenTimer = setTimeout(flushSeen, 1200);
}
addEventListener("pagehide", flushSeen);

// ---------- rendering ----------

function renderTabs() {
  $("tabs").innerHTML = home.collections
    .map((c) => `<button type="button" data-slug="${esc(c.slug)}"${c.slug === data?.collection.slug ? ' aria-current="page"' : ""}>${esc(c.name)}<small>${c.total}</small></button>`)
    .join("");
}

function renderRounds() {
  const c = data.counts;
  const pools = { 1: data.photos.length, 2: c.l1, 3: c.l2 };
  $("rounds").innerHTML = [1, 2, 3]
    .map((r) => `<button type="button" data-round="${r}" aria-pressed="${round === r}"${r > 1 && !pools[r] && round !== r ? " disabled" : ""}>
      <span class="hearts">${hearts(r)}</span><span class="label">Round </span>${r}<span class="n">${c[`l${r}`]}</span></button>`)
    .join("") + `<button type="button" data-round="compare" aria-pressed="${round === "compare"}">Compare</button>`;
}

function renderStatus() {
  const { collection, limits: L, counts, done, otherDone, revealed } = data;
  const other = esc(home.other);
  const funnel = `<span class="funnel" title="Most photos allowed in round 1, round 2 and round 3">${L.l1} → ${L.l2} → ${L.l3}</span>`;
  const target = `<label>Final number: <input type="number" id="target" min="1" max="2000" value="${collection.target}"> photos each</label>${funnel}`;
  const goTo = (r, primary) => `<button type="button"${primary ? ' class="primary"' : ""} data-round="${r}">Go to round ${r}</button>`;
  const photos = (n) => (n === 1 ? "photo" : "photos");
  let main = "";
  let action = "";
  if (round === "compare") {
    main = revealed ? `<p>You've both finished. Here's how your picks line up.</p>`
      : done ? `<p>You're finished. Picks appear once ${other} finishes too.</p>`
      : `<p>Picks stay hidden until you've both finished this tab.${otherDone ? ` ${other} has finished.` : ""}</p>`;
    if (revealed) action = `<button type="button" data-act="download">Download list</button>`;
  } else {
    const n = counts[`l${round}`];
    const hi = L[`l${round}`];
    main = round === 3 ? `<p><strong>${n} of ${L.need}</strong> picked with ${hearts(3)}</p>`
      : `<p><strong>${n}</strong> with ${hearts(round)} · keep ${rules.rangeText(round, L)}</p>`;
    let hint;
    if (done) {
      hint = `You've finished with ${L.need} ${photos(L.need)}. ${otherDone ? `${other} has too.` : `Waiting on ${other}.`}`;
      action = `<button type="button" data-act="reopen">Reopen</button>${revealed ? '<button type="button" class="primary" data-round="compare">Compare</button>' : ""}`;
    } else {
      const behind = rules.firstNotReady(round, counts, L);
      const exact = round > 1 && n < L.need && counts[`l${round - 1}`] === L.need;
      if (behind) {
        hint = rules.notReadyMessage(behind, counts, L);
        action = goTo(behind, true);
      } else if (exact) {
        hint = `Round ${round - 1} has exactly ${L.need}, so all of them go through.`;
        action = `<button type="button" class="primary" data-act="promote">Add heart ${round} to all ${L.need}</button>`;
      } else if (round < 3) {
        if (n < L.need) hint = `Heart ${L.need - n} more.`;
        else if (n > hi) hint = `${n - hi} over the limit of ${hi}. Remove some.`;
        else {
          hint = `That's within ${rules.rangeText(round, L)}. Go to round ${round + 1} when you've been through them.`;
          action = goTo(round + 1);
        }
      } else if (n < L.need) hint = `Pick ${L.need - n} more to finish.`;
      else if (n > L.need) hint = `That's ${n - L.need} too many. Remove some third hearts.`;
      else {
        hint = `That's all ${L.need}.`;
        action = `<button type="button" class="primary" data-act="finish">Finish with these ${L.need}</button>`;
      }
      hint += ` ${other} ${otherDone ? "has finished." : "hasn't finished yet."}`;
    }
    if (collection.total < collection.target) {
      hint += ` This tab has only ${collection.total} ${photos(collection.total)}, so the limits shrink to match. Lower the final number to narrow down.`;
    }
    main += `<p class="sub">${hint}</p>`;
  }
  // Don't rebuild the box while someone is typing a new number.
  if (document.activeElement?.id === "target") return;
  $("status").innerHTML = `<div class="grow">${main}</div><div class="target">${target}</div>${action}`;
}

function renderFilters() {
  if (round === "compare") return ($("filters").innerHTML = "");
  const albums = [...new Set(data.photos.map((p) => p.album).filter(Boolean))].sort();
  const anyBoth = data.photos.some((p) => p.both) && data.photos.some((p) => !p.both);
  const unviewed = data.photos.length - data.counts.viewed;
  const pool = data.photos.filter((p) => level(p) >= round - 1).length;
  $("filters").innerHTML =
    (albums.length > 1 ? `<select id="f-album" aria-label="Album"><option value="">All albums</option>${albums.map((a) => `<option${a === filters.album ? " selected" : ""}>${esc(a)}</option>`).join("")}</select>` : "") +
    (round === 1 && unviewed ? `<label><input type="checkbox" id="f-unviewed"${filters.unviewed ? " checked" : ""}> Not viewed yet (${unviewed})</label>` : "") +
    `<label><input type="checkbox" id="f-mine"${filters.mine ? " checked" : ""}> Only ${hearts(round)}</label>` +
    (anyBoth ? `<label><input type="checkbox" id="f-both"${filters.both ? " checked" : ""}> Tagged with both of us</label>` : "") +
    `<span class="shown">${list.length === pool ? `${pool} photos` : `Showing ${list.length} of ${pool}`}</span><span class="spacer"></span><button type="button" class="primary" data-act="review"${list.length ? "" : " disabled"}>View one at a time</button>`;
}

function buildList() {
  if (round === "compare") return (list = []);
  list = data.photos.filter((p) =>
    level(p) >= round - 1 &&
    (!filters.album || p.album === filters.album) &&
    (!(filters.unviewed && round === 1) || p.level === null) &&
    (!filters.mine || level(p) >= round) &&
    (!filters.both || p.both));
}

const label = (p) => p.title || p.album || p.file;
// Filled hearts once this round's heart is given; until then, earlier hearts plus an empty one.
const mark = (p) => (level(p) >= round ? hearts(level(p)) : `${hearts(level(p))}♡`);

function tile(p) {
  const on = level(p) >= round;
  return `<li data-id="${p.id}">
    <button type="button" class="open"><img loading="lazy" decoding="async" src="${imgUrl("t", p.id)}" alt="${esc(label(p))}"></button>
    <button type="button" class="heart${on ? " on" : ""}" aria-pressed="${on}" aria-label="Heart">${mark(p)}</button>
  </li>`;
}

function showMore() {
  if (round === "compare" || shown >= list.length) return;
  $("grid").insertAdjacentHTML("beforeend", list.slice(shown, shown + PAGE).map(tile).join(""));
  shown += PAGE;
  // If the sentinel is still on screen, keep going.
  requestAnimationFrame(() => {
    if (shown < list.length && $("more").getBoundingClientRect().top < innerHeight + 800) showMore();
  });
}

function paint(photo) {
  const li = $("grid").querySelector(`li[data-id="${photo.id}"]`);
  if (li && round !== "compare") {
    const on = level(photo) >= round;
    const button = li.querySelector(".heart");
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", on);
    button.textContent = mark(photo);
  }
  if ($("viewer").open && list[index]?.id === photo.id) paintViewer();
}

function render() {
  if (!data) return;
  const empty = !data.photos.length;
  $("panel").hidden = empty;
  $("empty").hidden = !empty;
  if (empty) {
    $("empty").innerHTML = CFG.empty ? CFG.empty(esc(data.collection.name)) : `No photos in ${esc(data.collection.name)} yet. Add some from the Add photos page.`;
    return;
  }
  buildList();
  renderRounds();
  renderStatus();
  renderFilters();
  $("grid").innerHTML = "";
  $("compare").innerHTML = "";
  shown = 0;
  if (round === "compare") renderCompare();
  else {
    showMore();
    if (!list.length) $("compare").innerHTML = `<p class="empty">Nothing matches. ${round > 1 ? `Heart some photos in round ${round - 1} first.` : "Try clearing the filters."}</p>`;
  }
}

// ---------- compare ----------

// ---- Compare: every photo either of you hearted, grouped by exactly what each of you gave it ----

const NAMES = () => home.names || [home.me, home.other];
const initial = (name) => name[0].toUpperCase();
// Levels for the two people in the site's fixed order (so Alex's and Sam's screens match).
const pair = (r) => (NAMES()[0] === home.me ? [r.mine, r.theirs] : [r.theirs, r.mine]);
const given = (n) => (n ? hearts(n) : "no hearts");

// One group per combination, strongest agreement first: 3+3, then 3+2 and 2+3, 3+1 and 1+3, 2+2, and so on.
function groups() {
  const byKey = new Map();
  for (const r of results.filter((r) => byId.has(r.id))) {
    const [a, b] = pair(r);
    const key = `${a}${b}`;
    if (!byKey.has(key)) byKey.set(key, { a, b, items: [] });
    byKey.get(key).items.push(r);
  }
  return [...byKey.values()].sort((x, y) => y.a + y.b - (x.a + x.b) || Math.abs(x.a - x.b) - Math.abs(y.a - y.b) || y.a - x.a);
}

const code = (a, b) => `${initial(NAMES()[0])}${a} ${initial(NAMES()[1])}${b}`;

function groupTitle(g) {
  const [n1, n2] = NAMES();
  return `${n1} ${given(g.a)} · ${n2} ${given(g.b)}`;
}

async function renderCompare() {
  if (!data.revealed) return;
  const seq = loadSeq;
  try {
    results = (await api(`c/${data.collection.slug}/results`)).items;
  } catch (e) {
    return toast(e.message);
  }
  if (seq !== loadSeq || round !== "compare") return;
  const gs = groups();
  list = gs.flatMap((g) => g.items.map((r) => byId.get(r.id)));
  const [n1, n2] = NAMES();
  const count = new Map(gs.map((g) => [`${g.a}${g.b}`, g.items.length]));
  // A small grid: down the side what the first person gave, across the top what the second gave.
  const cells = [3, 2, 1, 0].map((a) =>
    `<tr><th scope="row">${hearts(a) || "–"}</th>${[3, 2, 1, 0].map((b) => {
      const n = count.get(`${a}${b}`) || 0;
      return a + b === 0 ? `<td class="none"></td>` : `<td${n ? ` class="has"` : ""}>${n ? `<a href="#g-${a}${b}" data-jump="g-${a}${b}">${n}</a>` : ""}</td>`;
    }).join("")}</tr>`).join("");
  $("compare").innerHTML = `<div class="summary"><table class="matrix"><thead><tr><td class="corner">${esc(n1)} ↓ · ${esc(n2)} →</td>${[3, 2, 1, 0].map((b) => `<th scope="col">${hearts(b) || "–"}</th>`).join("")}</tr></thead><tbody>${cells}</tbody></table>
    <p class="note">Each section is one combination of hearts. ${esc(initial(n1))}3 ${esc(initial(n2))}2 means ${esc(n1)} gave three and ${esc(n2)} gave two. Select a number to jump to it.</p></div>` +
    gs.map((g) => `<section id="g-${g.a}${g.b}" class="combo"><h2><span class="code">${esc(code(g.a, g.b))}</span> ${esc(groupTitle(g))} <small>${g.items.length}</small></h2><ul class="grid">${g.items.map((r) => {
      const p = byId.get(r.id);
      return `<li data-id="${p.id}"><button type="button" class="open"><img loading="lazy" decoding="async" src="${imgUrl("t", p.id)}" alt="${esc(label(p))}"></button></li>`;
    }).join("")}</ul></section>`).join("");
}

function download() {
  if (!results) return;
  const cell = (v) => `"${String(v ?? "").replace(/^([=+\-@])/, "'$1").replaceAll('"', '""')}"`;
  const [n1, n2] = NAMES();
  const rows = [["Combination", `${n1} hearts`, `${n2} hearts`, "Album", "File", "Title"]];
  for (const g of groups()) {
    for (const r of g.items) {
      const p = byId.get(r.id);
      rows.push([code(g.a, g.b), g.a, g.b, p.album, p.file, p.title]);
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv" }));
  a.download = `${data.collection.slug}-picks.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- one-at-a-time viewer ----------

function paintViewer() {
  const p = list[index];
  $("v-count").textContent = `${index + 1} / ${list.length}`;
  const by = p.addedBy && p.addedBy !== home.me ? `added by ${p.addedBy}` : "";
  const r = round === "compare" && results?.find((x) => x.id === p.id);
  const hearted = r ? (({ a, b }) => `${NAMES()[0]} ${hearts(a) || "–"} · ${NAMES()[1]} ${hearts(b) || "–"}`)({ a: pair(r)[0], b: pair(r)[1] }) : "";
  $("v-title").textContent = [hearted, p.title, p.album, p.takenAt?.slice(0, 4), by].filter(Boolean).join(" · ");
  $("v-remove").hidden = !(CFG.canRemove && p.addedBy === home.me);
  $("v-heart").hidden = round === "compare";
  if (round !== "compare") {
    const on = level(p) >= round;
    $("v-heart").classList.toggle("on", on);
    $("v-heart").setAttribute("aria-pressed", on);
    $("v-heart").textContent = on ? `${hearts(level(p))}  Hearted` : `♡  ${round === 1 ? "Heart" : `Add heart ${round}`}`;
  }
  $("v-prev").disabled = index === 0;
  $("v-next").disabled = index === list.length - 1;
}

function go(i) {
  if (i < 0 || i >= list.length) return;
  index = i;
  const p = list[index];
  $("v-img").src = imgUrl("v", p.id);
  $("v-img").alt = label(p);
  markSeen(p);
  paintViewer();
  for (const n of list.slice(index + 1, index + 3)) new Image().src = imgUrl("v", n.id);
}

function openViewer(i) {
  if (!list.length) return;
  $("viewer").showModal();
  go(i);
  $("v-next").focus();
}

$("viewer").addEventListener("close", () => {
  flushSeen();
  document.body.append($("toast"));
  // Leave the grid scrolled to the last photo viewed.
  const id = list[index]?.id;
  while (round !== "compare" && shown < list.length && shown <= index) showMore();
  document.querySelector(`#panel li[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
  if (round !== "compare") renderFilters();
});

$("v-close").onclick = () => $("viewer").close();
$("v-prev").onclick = () => go(index - 1);
$("v-next").onclick = () => go(index + 1);
$("v-heart").onclick = () => toggle(list[index], round);
$("v-img").ondblclick = () => round !== "compare" && toggle(list[index], round);
$("v-remove").onclick = () => {
  const p = list[index];
  if (!confirm("Remove this photo? It stops counting for both of you.")) return;
  const slug = data.collection.slug;
  enqueue(async () => {
    try {
      const state = await api(`c/${slug}/remove`, { id: p.id });
      if (data.collection.slug !== slug) return;
      data.photos = data.photos.filter((x) => x.id !== p.id);
      byId.delete(p.id);
      data.counts = localCounts();
      $("viewer").close();
      applyState(state);
      home.collections.find((c) => c.slug === slug).total--;
      renderTabs();
      render();
    } catch (e) {
      toast(e.message);
    }
  });
};

$("viewer").addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") go(index - 1);
  else if (e.key === "ArrowRight") go(index + 1);
  else if ((e.key === "h" || e.key === "ArrowUp") && round !== "compare" && !e.repeat) toggle(list[index], round);
  else return;
  e.preventDefault();
});

let touch = null;
$("v-stage").addEventListener("touchstart", (e) => {
  touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
}, { passive: true });
$("v-stage").addEventListener("touchend", (e) => {
  if (!touch || (visualViewport?.scale || 1) > 1.05) return;
  const dx = e.changedTouches[0].clientX - touch.x;
  const dy = e.changedTouches[0].clientY - touch.y;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(index + (dx < 0 ? 1 : -1));
}, { passive: true });

// ---------- events ----------

async function finish(done) {
  const slug = data.collection.slug;
  await enqueue(async () => {
    try {
      applyState(await api(`c/${slug}/done`, { done }));
      if (round === "compare") render();
    } catch (e) {
      toast(e.message);
    }
  });
}

async function promote(to) {
  const slug = data.collection.slug;
  await enqueue(async () => {
    try {
      const state = await api(`c/${slug}/promote`, { level: to });
      if (data.collection.slug !== slug) return;
      for (const p of data.photos) if (p.level === to - 1) p.level = to;
      data.counts = localCounts();
      applyState(state);
      render();
    } catch (e) {
      toast(e.message);
    }
  });
}

document.querySelector("main").addEventListener("click", (e) => {
  const tab = e.target.closest("[data-slug]");
  if (tab) return (location.hash = tab.dataset.slug);
  const r = e.target.closest("button[data-round]");
  if (r) return (location.hash = `${data.collection.slug}/${r.dataset.round}`);
  const jump = e.target.closest("[data-jump]");
  if (jump) {
    e.preventDefault();
    return document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "finish") return finish(true);
  if (act === "reopen") return finish(false);
  if (act === "promote") return promote(round);
  if (act === "download") return download();
  // Start at the first photo not viewed yet, so a big set can be done over several sittings.
  if (act === "review") return openViewer(Math.max(0, round === 1 ? list.findIndex((p) => p.level === null) : 0));
  const li = e.target.closest("li[data-id]");
  if (!li) return;
  if (e.target.closest(".heart")) return toggle(byId.get(li.dataset.id), round);
  if (e.target.closest(".open")) openViewer(list.findIndex((p) => p.id === li.dataset.id));
});

$("filters").addEventListener("change", (e) => {
  if (e.target.id === "f-album") filters.album = e.target.value;
  else filters[e.target.id.slice(2)] = e.target.checked;
  render();
});

$("status").addEventListener("change", (e) => {
  if (e.target.id !== "target") return;
  const slug = data.collection.slug;
  const target = Number(e.target.value);
  e.target.blur();
  if (target !== data.collection.target && (data.done || data.otherDone) &&
      !confirm("Changing the final number reopens any finished list on this tab. Change it?")) return renderStatus();
  enqueue(async () => {
    try {
      applyState(await api(`c/${slug}/target`, { target }));
      render();
    } catch (err) {
      toast(err.message);
      renderStatus();
    }
  });
});

new IntersectionObserver((entries) => entries[0].isIntersecting && data && showMore(), { rootMargin: "800px" }).observe($("more"));

// ---------- navigation: #tab/round ----------

async function navigate() {
  if ($("viewer").open) $("viewer").close();
  flushSeen();
  const [slug, r] = location.hash.slice(1).split("/");
  const chosen = home.collections.find((c) => c.slug === slug) || home.collections.find((c) => c.total) || home.collections[0];
  if (!chosen) return;
  const nextRound = r === "compare" ? "compare" : [1, 2, 3].includes(Number(r)) ? Number(r) : 1;
  const switching = data?.collection.slug !== chosen.slug;
  const seq = ++loadSeq;
  // Reload from the server on every tab or round change (and for Compare), so hearts given on another
  // device or in another window are never missing from the list.
  if (switching || nextRound === "compare" || nextRound !== round) {
    await queue;
    let page;
    try {
      page = await api(`c/${chosen.slug}`);
    } catch (e) {
      return toast(e.message);
    }
    if (seq !== loadSeq) return;
    data = page;
    byId = new Map(data.photos.map((p) => [p.id, p]));
    results = null;
    if (switching) filters = { album: "", unviewed: false, mine: false, both: false };
  }
  // Filters like "Only ♥" mean something different in each round, so they don't carry over.
  if (round !== nextRound) filters = { ...filters, unviewed: false, mine: false, both: false };
  round = nextRound;
  renderTabs();
  render();
}

// When the page comes back into view, reload this tab's photos and hearts: the other person may have
// finished, and you may have hearted photos on another device.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !data || $("viewer").open) return;
  const slug = data.collection.slug;
  enqueue(async () => {
    try {
      const page = await api(`c/${slug}`);
      if (data.collection.slug !== slug || $("viewer").open || document.activeElement?.id === "target") return;
      data = page;
      byId = new Map(data.photos.map((p) => [p.id, p]));
      results = null;
      render();
    } catch {
      // the next action will report it
    }
  });
});

(async () => {
  try {
    home = await api("home");
  } catch (e) {
    $("empty").hidden = false;
    $("empty").textContent = e.message;
    return;
  }
  $("who").innerHTML = CFG.who ? CFG.who(home)
    : `Signed in as ${esc(home.me)}${home.local ? ` · test mode <button type="button" class="link" id="switch">View as ${esc(home.other)}</button>` : ""}`;
  if (home.local && $("switch")) {
    $("switch").onclick = () => {
      document.cookie = `picks_as=${encodeURIComponent(home.other)}; path=/picks; SameSite=Strict`;
      location.reload();
    };
  }
  if (CFG.addUrl) {
    $("add-link").href = CFG.addUrl;
    $("add-link").hidden = false;
  }
  addEventListener("hashchange", navigate);
  navigate();
})();

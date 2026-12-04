// The try-it demo. It runs the real picker page (app.js) against a small backend kept in this browser's
// localStorage: nothing is sent anywhere, and "Sam" is a simulated partner who has already finished.
// The funnel rules are the same file the live site enforces (rules.js).
import * as rules from "./rules.js";

const KEY = "photoPickerDemo.v1";
const ME = "You";
const OTHER = "Sam";
const DEFAULT_TARGET = 5;

const seed = await fetch("/photo-picker/demo/demo-photos.json").then((r) => r.json());
const slugs = seed.collections.map((c) => c.slug);

let state;
try {
  state = JSON.parse(localStorage.getItem(KEY) || "null");
} catch {
  state = null;
}
if (!state || !slugs.every((s) => state.tabs?.[s])) {
  state = { tabs: Object.fromEntries(slugs.map((s) => [s, { target: DEFAULT_TARGET, votes: {}, done: false }])) };
}
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // private browsing: the demo still works until the page is closed
  }
};

// Sam's picks are derived, not stored: a fixed ranking of the photos, cut at 4N, 2N and N. So Sam
// is always finished, whatever final number you choose.
const hash = (s) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
function samLevels(slug) {
  const ranked = seed.photos.filter((p) => p.collection === slug).sort((a, b) => hash(a.id + "x") - hash(b.id + "x"));
  const lim = rules.limits(state.tabs[slug].target, ranked.length);
  const levels = {};
  ranked.forEach((p, i) => {
    levels[p.id] = i < lim.l3 ? 3 : i < lim.l2 ? 2 : i < lim.l1 ? 1 : 0;
  });
  return levels;
}

const photosOf = (slug) => seed.photos.filter((p) => p.collection === slug);
const collection = (slug) => ({
  slug,
  name: seed.collections.find((c) => c.slug === slug).name,
  target: state.tabs[slug].target,
  total: photosOf(slug).length,
});

function counts(slug) {
  const c = { viewed: 0, l1: 0, l2: 0, l3: 0 };
  for (const level of Object.values(state.tabs[slug].votes)) {
    c.viewed++;
    for (const n of [1, 2, 3]) if (level >= n) c[`l${n}`]++;
  }
  return c;
}

function view(slug) {
  const col = collection(slug);
  const lim = rules.limits(col.target, col.total);
  const tab = state.tabs[slug];
  // Same rule as the live site: a list that no longer fits stops counting as finished.
  if (tab.done && !rules.canFinish(counts(slug), lim)) tab.done = false;
  return { collection: col, limits: lim, counts: counts(slug), done: tab.done, otherDone: true, revealed: tab.done };
}

class Refused extends Error {}
const refuse = (message) => {
  throw new Refused(message);
};

const routes = {
  home: () => ({ me: ME, other: OTHER, names: [ME, OTHER], local: false, collections: slugs.map(collection) }),

  page(slug) {
    const votes = state.tabs[slug].votes;
    const photos = photosOf(slug)
      .map((p) => ({ id: p.id, album: p.album, title: p.title, takenAt: p.takenAt, both: p.both, w: p.w, h: p.h, file: p.file, addedBy: null, level: votes[p.id] ?? null }))
      .sort((a, b) => (a.takenAt || "").localeCompare(b.takenAt || "") || a.id.localeCompare(b.id));
    return { ...view(slug), photos };
  },

  results(slug) {
    if (!view(slug).revealed) refuse("Hidden until you've both finished this tab.");
    const mine = state.tabs[slug].votes;
    const theirs = samLevels(slug);
    return {
      items: photosOf(slug)
        .map((p) => ({ id: p.id, mine: mine[p.id] || 0, theirs: theirs[p.id] || 0 }))
        .filter((r) => r.mine >= 1 || r.theirs >= 1)
        .sort((a, b) => b.mine + b.theirs - (a.mine + a.theirs)),
    };
  },

  vote(slug, { id, level }) {
    const votes = state.tabs[slug].votes;
    if (!photosOf(slug).some((p) => p.id === id) || !Number.isInteger(level) || level < 0 || level > 3) refuse("Bad request.");
    const current = votes[id] ?? 0;
    if (level > current + 1) refuse("Hearts are added one round at a time.");
    if (level > current && level >= 2) {
      const lim = view(slug).limits;
      const c = counts(slug);
      if (!rules.inRange(level - 1, c, lim)) refuse(rules.notReadyMessage(level - 1, c, lim));
      if (level === 3 && c.l3 >= lim.need) refuse(`You've picked all ${lim.need}. Remove one to add another.`);
    }
    votes[id] = level;
    save();
    return view(slug);
  },

  promote(slug, { level }) {
    const lim = view(slug).limits;
    const n = counts(slug)[`l${level - 1}`];
    if ((level !== 2 && level !== 3) || n !== lim.need) refuse(`That only works with exactly ${lim.need} photos. You have ${n}.`);
    const votes = state.tabs[slug].votes;
    for (const id of Object.keys(votes)) if (votes[id] === level - 1) votes[id] = level;
    save();
    return view(slug);
  },

  seen(slug, { ids }) {
    const votes = state.tabs[slug].votes;
    for (const id of ids || []) if (!(id in votes) && photosOf(slug).some((p) => p.id === id)) votes[id] = 0;
    save();
    return { ok: true };
  },

  done(slug, { done }) {
    if (done === false) state.tabs[slug].done = false;
    else {
      const why = rules.cantFinish(counts(slug), view(slug).limits);
      if (why) refuse(why);
      state.tabs[slug].done = true;
    }
    save();
    return view(slug);
  },

  target(slug, { target }) {
    if (!Number.isInteger(target) || target < 1 || target > 12) refuse("In this demo, pick a number from 1 to 12.");
    state.tabs[slug].target = target;
    save();
    return view(slug);
  },
};

async function api(path, body) {
  try {
    if (path === "home") return routes.home();
    const m = path.match(/^c\/([a-z-]+)(?:\/(\w+))?$/);
    if (!m || !slugs.includes(m[1])) refuse("Not found");
    const [, slug, action] = m;
    if (!action) return routes.page(slug);
    if (!routes[action] || action === "page") refuse("Not found");
    return routes[action](slug, body || {});
  } catch (e) {
    throw e instanceof Refused ? e : new Error("Something went wrong in the demo. Try Start over.");
  }
}

document.getElementById("reset").onclick = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored
  }
  location.hash = "";
  location.reload();
};

window.PICKS_CONFIG = {
  api,
  img: (size, id) => `/photo-picker/demo/${size}/${id}.jpg`,
  who: () => `You're trying the demo as <strong>${ME}</strong>, with a simulated partner, ${OTHER}.`,
};
await import("./app.js");

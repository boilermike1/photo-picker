// Write the hearts from /picks/ into the names of the original files:
//   "2026-11-07 Sunset_BOTH.jpg"  ->  "2026-11-07 Sunset [S3 A2]_BOTH.jpg"   (first person 3 hearts, second 2)
// The initials come from PICKS_NAMES (default "Alex,Sam").
//
//   npm run photos:tag                 preview only: writes photo-hearts-map.csv, renames nothing
//   npm run photos:tag -- --apply      rename
//   npm run photos:tag -- --undo       put back the names from the last --apply
//   --tab Travel                       one tab only
//   --folder "/Volumes/Drive/Pictures" where to look for originals (repeatable; replaces the default,
//                                      which is ~/Pictures and ~/Photo Picks)
//   --copy-to "/Volumes/Drive/Winners" copy the final-round photos (round 3 for both of you, or either of
//                                      you with --either) into <folder>/<Tab>/, tagged. Originals stay as
//                                      they are. Nothing is renamed or logged for undo; delete the folder to undo.
//   --either                           with --copy-to: photos either of you took to round 3 (default: both)
//
// Originals are matched by file contents, so earlier renames and moves don't matter. Every photo
// with at least one heart is tagged, and only in tabs both people have finished. Identical copies
// all get the same tag. Live Photo videos and sidecar files are renamed with their photo.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HEART_TAG, INITIALS, NAMES, PHOTO, VIDEO, hashFile, query, saveCache, sqlStr } from "./photos-lib.mjs";

// The environment overrides exist so this can be tested away from the real library.
const PICTURES = process.env.PICKS_PICTURES || path.join(homedir(), "Pictures");
const TITLES_DB = process.env.PICKS_TITLES_DB || "";
const CATALOG = process.env.PICKS_CATALOG || "";
const MAP = "photo-hearts-map.csv";
const LOG = /^photo-hearts-log-[\d-]+\.csv$/;
const COMPANION = /\.(thm|aae)$/i;
// Folders the nightly photo-renaming job never looks at, so renaming there needs no bookkeeping.
const UNTITLED_OK = new Set();

function fail(message) {
  console.error(message);
  process.exit(1);
}

// ---------- arguments ----------

const args = process.argv.slice(2);
let where = "--local";
let apply = false;
let undo = false;
let tab = null;
let copyTo = null;
let either = false;
const folders = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const next = () => (args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : fail(`${a} needs a value.`));
  if (a === "--local" || a === "--remote") where = a;
  else if (a === "--apply") apply = true;
  else if (a === "--undo") undo = true;
  else if (a === "--tab") tab = next().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  else if (a === "--copy-to") copyTo = path.resolve(next());
  else if (a === "--either") either = true;
  else if (a === "--folder") folders.push(path.resolve(next()));
  else fail(`Unknown option ${a}`);
}

// ---------- CSV ----------

const toCsv = (rows) => rows.map((r) => r.map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`).join(",")).join("\n") + "\n";
const fromCsv = (text) =>
  text.trim().split("\n").map((line) => [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map((m) => m[1].replaceAll('""', '"')));

// ---------- the photo-renaming database and the travel catalog ----------

// Path inside the photo library, or null for files elsewhere (such as an external drive).
const libraryPath = (file) => {
  const rel = path.relative(PICTURES, file);
  return rel.startsWith("..") || path.isAbsolute(rel) ? null : rel;
};
const titles = existsSync(TITLES_DB) ? new DatabaseSync(TITLES_DB, { timeout: 60000 }) : null;
const titleRow = titles?.prepare("SELECT id, status FROM f WHERE COALESCE(new_rel, rel) = ?");

// The nightly job treats an unknown name as a new photo and would retitle it, so a file in the
// library is only renamed once that job has finished naming it.
function stillBeingTitled(file) {
  const rel = libraryPath(file);
  if (!titles || rel === null || UNTITLED_OK.has(rel.split(path.sep)[0])) return false;
  return titleRow.get(rel)?.status !== "renamed";
}

// Rename one file and keep the renaming job and travel catalog pointing at it.
function move(from, to) {
  renameSync(from, to);
  const oldRel = libraryPath(from);
  const newRel = libraryPath(to);
  if (oldRel === null || newRel === null) return;
  const row = titleRow?.get(oldRel);
  if (row) titles.prepare("UPDATE f SET new_rel = ? WHERE id = ?").run(newRel, row.id);
  if (existsSync(CATALOG)) {
    const text = readFileSync(CATALOG, "utf8");
    if (text.includes(`\`${oldRel}\``)) writeFileSync(CATALOG, text.replaceAll(`\`${oldRel}\``, `\`${newRel}\``));
  }
}

// ---------- undo ----------

if (undo) {
  const last = readdirSync(".").filter((f) => LOG.test(f)).sort().pop();
  if (!last) fail("Nothing to undo.");
  const rows = fromCsv(readFileSync(last, "utf8")).slice(1).reverse();
  let n = 0;
  for (const [from, to] of rows) {
    if (existsSync(to) && !existsSync(from)) {
      move(to, from);
      n++;
    } else console.log(`Left alone (moved or renamed since): ${to}`);
  }
  renameSync(last, last.replace(".csv", "-undone.csv"));
  console.log(`Restored ${n} of ${rows.length} names from ${last}.`);
  process.exit(0);
}

// ---------- hearts ----------

let hearted;
try {
  // Only tabs where both people's finished lists still hold exactly the required number.
  hearted = query(
    `WITH finished AS (
       SELECT d.collection FROM picks_done d JOIN picks_collections c ON c.slug = d.collection
        WHERE (SELECT COUNT(*) FROM picks_votes v WHERE v.collection = d.collection AND v.voter = d.voter AND v.level = 3)
              = MIN(c.target, (SELECT COUNT(*) FROM picks_photos p WHERE p.collection = d.collection AND p.removed_at IS NULL))
        GROUP BY d.collection HAVING COUNT(*) = 2)
     SELECT p.collection, p.id, p.album, p.source_name,
            MAX(CASE WHEN v.voter = ${sqlStr(NAMES[0])} THEN v.level ELSE 0 END) AS p1,
            MAX(CASE WHEN v.voter = ${sqlStr(NAMES[1])} THEN v.level ELSE 0 END) AS p2
       FROM picks_photos p JOIN picks_votes v ON v.collection = p.collection AND v.photo_id = p.id
      WHERE p.removed_at IS NULL AND p.collection IN (SELECT collection FROM finished) AND v.level > 0
      GROUP BY p.collection, p.id`,
    where
  );
} catch (e) {
  fail(`Couldn't read the hearts (${where}).\n${e.stderr || e.stdout || e.message}`);
}
if (tab) hearted = hearted.filter((r) => r.collection === tab);
if (!hearted.length) fail(`No hearted photos in a tab you've both finished${tab ? ` (${tab})` : ""}.`);

// The same photo can sit in two tabs; keep each person's highest.
const wanted = new Map();
for (const r of hearted) {
  const w = wanted.get(r.id) || { p1: 0, p2: 0, tabs: [], name: r.source_name, album: r.album, found: 0 };
  w.p1 = Math.max(w.p1, r.p1);
  w.p2 = Math.max(w.p2, r.p2);
  w.tabs.push(r.collection);
  wanted.set(r.id, w);
}

// ---------- find the originals ----------

const roots = folders.length ? folders : [PICTURES, path.join(homedir(), "Photo Picks")].filter(existsSync);
for (const r of roots) if (!existsSync(r)) fail(`Folder not found: ${r}`);

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name;
    // "__skip__" holds throwaway copies.
    if (name.startsWith(".") || name.startsWith("To Delete") || name === "__skip__" || name.endsWith(".photoslibrary")) continue;
    const full = path.join(dir, name);
    if (entry.isDirectory()) walk(full, out);
    else if (PHOTO.test(name)) out.add(full);
  }
  return out;
}
const files = [...roots.reduce((out, r) => walk(r, out), new Set())].sort();
console.log(`Looking for ${wanted.size} hearted photos among ${files.length} files...`);

// "name_BOTH" -> "name [S3 A2]_BOTH", replacing any earlier tag.
function tagged(file, tag) {
  const { dir, name, ext } = path.parse(file);
  const [, base, suffix = ""] = name.replace(HEART_TAG, "").match(/^(.*?)(_SOLO|_BOTH)?$/);
  return path.join(dir, `${base} ${tag}${suffix}${ext}`);
}
const stemKey = (file) => path.parse(file).name.replace(/(_SOLO|_BOTH)$/, "").toLowerCase();

const plan = []; // { from, to, status, w }
const taken = new Set();
const claimed = new Set();
// Returns false if the file has to be left alone.
function add(from, tag, w) {
  if (claimed.has(from)) return false;
  claimed.add(from);
  const to = tagged(from, tag);
  let status = "rename";
  if (to === from) status = "already tagged";
  // Sidecars aren't in the renaming job; they follow their photo.
  else if (!COMPANION.test(from) && stillBeingTitled(from)) status = "skipped: renaming job not finished with it";
  else if (existsSync(to) || taken.has(to.toLowerCase())) status = "skipped: that name is taken";
  else taken.add(to.toLowerCase());
  plan.push({ from, to, status, w });
  return !status.startsWith("skipped");
}

let n = 0;
for (const file of files) {
  const w = wanted.get(await hashFile(file));
  if (++n % 2000 === 0) {
    saveCache();
    console.log(`  checked ${n}`);
  }
  if (!w) continue;
  w.found++;
  const tag = `[${INITIALS[0]}${w.p1} ${INITIALS[1]}${w.p2}]`;
  if (!add(file, tag, w)) continue;
  // Live Photo videos and sidecars share the photo's name and need to keep doing so.
  for (const other of readdirSync(path.dirname(file))) {
    if ((VIDEO.test(other) || COMPANION.test(other)) && stemKey(other) === stemKey(file)) add(path.join(path.dirname(file), other), tag, w);
  }
}
saveCache();

const missing = [...wanted.values()].filter((w) => !w.found);
const rows = [["Tabs", NAMES[0], NAMES[1], "Status", "Current file", "New file"]];
for (const p of plan) rows.push([p.w.tabs.join(" "), p.w.p1, p.w.p2, p.status, p.from, p.to]);
for (const w of missing) rows.push([w.tabs.join(" "), w.p1, w.p2, "original not found", [w.album, w.name].filter(Boolean).join("/"), ""]);
writeFileSync(MAP, toCsv(rows));

const summary = {};
for (const p of plan) summary[p.status] = (summary[p.status] || 0) + 1;
console.log(`\nMap written to ${MAP}`);
for (const [status, count] of Object.entries(summary)) console.log(`  ${status}: ${count}`);
if (missing.length) console.log(`  hearted photos with no original found: ${missing.length}`);

if (copyTo) {
  // Copy the winners (final round) out, tagged, grouped by tab. Reads the originals found above.
  const rank = (w) => (either ? Math.max(w.p1, w.p2) : Math.min(w.p1, w.p2));
  const winners = plan.filter((p) => !COMPANION.test(p.from) && !VIDEO.test(p.from) && rank(p.w) === 3 && !p.status.startsWith("skipped: that"));
  let copied = 0;
  let seen = new Set();
  for (const p of winners) {
    for (const t of p.w.tabs) {
      const dir = path.join(copyTo, t);
      const dest = path.join(dir, path.basename(p.to));
      if (seen.has(dest) || existsSync(dest)) continue;
      mkdirSync(dir, { recursive: true });
      copyFileSync(p.from, dest);
      seen.add(dest);
      copied++;
    }
  }
  console.log(`\nCopied ${copied} final-round photos into ${copyTo}${either ? " (picked by either of you)" : " (picked by both of you)"}.`);
  if (!apply) process.exit(0);
}

if (!apply) {
  console.log("\nPreview only. Add --apply to rename.");
  process.exit(0);
}

const todo = plan.filter((p) => p.status === "rename");
if (!todo.length) {
  console.log("\nNothing to rename.");
  process.exit(0);
}
const log = `photo-hearts-log-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}.csv`;
writeFileSync(log, toCsv([["Old file", "New file"]]));
try {
  for (const p of todo) {
    // Logged before the rename, so --undo covers it even if something fails right after.
    appendFileSync(log, toCsv([[p.from, p.to]]));
    move(p.from, p.to);
  }
} finally {
  console.log(`\nRenamed ${todo.filter((p) => existsSync(p.to)).length} of ${todo.length} files. Undo with --undo (log: ${log}).`);
}

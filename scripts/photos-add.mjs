// Add photos to the private picker at /picks/.
//
//   npm run photos:add                               everything in ~/Photo Picks/<Tab>/
//   npm run photos:add -- --limit 500               only the next 500 new photos
//   npm run photos:add -- --tab Travel --from "/Volumes/Drive/Pictures/Japan 2025"
//   npm run photos:add -- --tab Us --from "/Volumes/Drive/Pictures" --only-jm
//   add --dry-run to count what would happen; use photos:add:local to try it on this Mac only
//
// Each photo is shrunk to a viewing copy and a thumbnail with all metadata (including location)
// removed. Originals are only read. Safe to stop and re-run: photos already added are skipped.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { DB, HEART_TAG, NAMES, PHOTO, VIDEO, hashFile, query, saveCache, sqlStr, wrangler } from "./photos-lib.mjs";

const BUCKET = "photo-picks";
// Outside Documents (iCloud) and Pictures (the nightly photo-renaming job).
const DROP = path.join(homedir(), "Photo Picks");
const BATCH = 100;
const PARALLEL = 6;
const FREE_BYTES = 10e9; // R2 free storage tier
const run = promisify(execFile);
// Who gets the "Remove" button for photos added here (the website only lets the uploader remove a photo).
const ADDED_BY = process.env.PICKS_ADDED_BY || NAMES[0];

// ---------- arguments ----------

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return null;
  if (!args[i + 1] || args[i + 1].startsWith("--")) fail(`--${name} needs a value.`);
  return args[i + 1];
};
function fail(message) {
  console.error(message);
  process.exit(1);
}

const known = ["local", "remote", "dry-run", "only-jm", "tab", "from", "limit"];
for (const a of args) if (a.startsWith("--") && !known.includes(a.slice(2))) fail(`Unknown option ${a}`);

const where = flag("remote") && !flag("local") ? "--remote" : "--local";
const dryRun = flag("dry-run");
const onlyJm = flag("only-jm");
const limit = value("limit") ? Number(value("limit")) : Infinity;
if (!(limit > 0)) fail("--limit must be a positive number.");
const tabArg = value("tab");
const fromArg = value("from");
if (fromArg && !tabArg) fail("--from needs --tab (Engagement, Travel, Us, or a new tab name).");

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

// ---------- find files ----------

let videos = 0;
function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name;
    // Never pick up hidden files, the Photos Library, or the folders set aside for deletion.
    if (name.startsWith(".") || name.startsWith("To Delete") || name.endsWith(".photoslibrary")) continue;
    const full = path.join(dir, name);
    if (entry.isDirectory()) walk(full, out);
    else if (VIDEO.test(name)) videos++;
    else if (PHOTO.test(name) && (!onlyJm || /_BOTH(?![A-Za-z])/.test(name))) out.push(full);
  }
  return out;
}

const sources = []; // { tab, root, files }
if (fromArg) {
  const root = path.resolve(fromArg);
  if (!existsSync(root) || !statSync(root).isDirectory()) fail(`Folder not found: ${root}`);
  sources.push({ tab: tabArg, root, files: walk(root).sort(), keepRootName: true });
} else {
  if (!existsSync(DROP)) {
    for (const t of ["Engagement", "Travel", "Us"]) mkdirSync(path.join(DROP, t), { recursive: true });
    console.log(`Created ${DROP}\nDrop photos into Engagement, Travel or Us (subfolders become albums), then run this again.`);
    process.exit(0);
  }
  for (const entry of readdirSync(DROP, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (tabArg && slugify(entry.name) !== slugify(tabArg)) continue;
    const root = path.join(DROP, entry.name);
    sources.push({ tab: entry.name, root, files: walk(root).sort(), keepRootName: false });
  }
}

// ---------- what's already on the site ----------

let existing;
try {
  existing = new Set(query("SELECT collection || '/' || id AS k FROM picks_photos WHERE removed_at IS NULL", where).map((r) => r.k));
} catch (e) {
  fail(`Couldn't read the database (${where}). Has the picks migration been applied?\n${e.stderr || e.stdout || e.message}`);
}

// ---------- one photo ----------

// "2026-11-10 Sunset on the beach_BOTH 2.jpg" -> date and title (the naming photo-renaming uses).
function parseName(file) {
  const base = path.basename(file).replace(/\.[^.]+$/, "").replace(HEART_TAG, "");
  const m = base.match(/^(\d{4}-\d{2}-\d{2}) (.+?)(?:_(?:SOLO|BOTH))?(?: \d+)?$/);
  return { date: m?.[1] || null, title: m?.[2] || null, both: /_BOTH(?![A-Za-z])/.test(base) };
}

async function takenAt(file, nameDate) {
  let exif = null;
  try {
    const { stdout } = await run("sips", ["-g", "creation", file]);
    const m = stdout.match(/creation: (\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})/);
    if (m && m[1] !== "0000") exif = `${m[1]}-${m[2]}-${m[3]} ${m[4]}`;
  } catch {
    // no camera date
  }
  // The date in the file name wins; the camera time is only used to order photos within that day.
  if (nameDate) return exif?.startsWith(nameDate) ? exif : nameDate;
  return exif;
}

async function shrink(file, work, id) {
  let input = file;
  // sharp can't decode iPhone HEIC, so macOS converts it first.
  if (/\.(heic|heif)$/i.test(file)) {
    input = path.join(work, `${id}.src.jpg`);
    await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "95", file, "--out", input]);
  }
  const out = {};
  for (const [size, edge, quality] of [["v", 2048, 80], ["t", 480, 72]]) {
    out[size] = path.join(work, `${id}.${size}.jpg`);
    // rotate() applies the camera orientation; sharp then writes no metadata at all (no GPS).
    const info = await sharp(input, { failOn: "error" })
      .rotate()
      .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toFile(out[size]);
    if (size === "v") Object.assign(out, { width: info.width, height: info.height, bytes: info.size });
    else out.bytes += info.size;
  }
  return out;
}

async function pool(items, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// ---------- main ----------

const todo = [];
let already = 0;
let copies = 0;
const queued = new Set();
const total = sources.reduce((n, s) => n + s.files.length, 0);
if (total) console.log(`Checking ${total} photos...`);
let checked = 0;
outer: for (const source of sources) {
  const slug = slugify(source.tab);
  if (!slug) fail(`Can't make a tab from "${source.tab}".`);
  for (const file of source.files) {
    if (todo.length >= limit) break outer;
    const id = await hashFile(file);
    if (++checked % 500 === 0) {
      saveCache();
      console.log(`  checked ${checked}`);
    }
    const key = `${slug}/${id}`;
    if (existing.has(key)) already++;
    else if (queued.has(key)) copies++;
    else {
      queued.add(key);
      const parent = path.dirname(file);
      const album = parent === source.root && !source.keepRootName ? "" : path.basename(parent);
      todo.push({ slug, tab: source.tab, album, file, id });
    }
  }
}
saveCache();

console.log(`${todo.length} to add, ${already} already on the site, ${copies} duplicate copies, ${videos} videos skipped.`);
for (const slug of new Set(todo.map((p) => p.slug))) console.log(`  ${slug}: ${todo.filter((p) => p.slug === slug).length}`);
if (dryRun || !todo.length) process.exit(0);

let added = 0;
const failed = [];
for (let start = 0; start < todo.length; start += BATCH) {
  const batch = todo.slice(start, start + BATCH);
  const work = mkdtempSync(path.join(tmpdir(), "picks-"));
  try {
    const done = [];
    await pool(batch, async (photo) => {
      try {
        const name = parseName(photo.file);
        const small = await shrink(photo.file, work, photo.id);
        done.push({ ...photo, ...name, ...small, takenAt: await takenAt(photo.file, name.date) });
      } catch (e) {
        failed.push(`${photo.file}: ${String(e.message || e).split("\n")[0]}`);
      }
    });
    if (!done.length) continue;

    // Images first, database rows second: a photo only appears once its files are really there.
    const manifest = path.join(work, "upload.json");
    const uploads = new Map();
    for (const p of done) for (const size of ["t", "v"]) uploads.set(`${size}/${p.id}.jpg`, p[size]);
    writeFileSync(manifest, JSON.stringify([...uploads].map(([key, file]) => ({ key, file }))));
    wrangler(["r2", "bulk", "put", BUCKET, "--filename", manifest, "--content-type", "image/jpeg", where]);

    const sql = [];
    for (const [slug, tab] of new Map(done.map((p) => [p.slug, p.tab]))) {
      sql.push(`INSERT OR IGNORE INTO picks_collections (slug, name) VALUES (${sqlStr(slug)}, ${sqlStr(tab)});`);
    }
    for (const p of done) {
      sql.push(
        `INSERT INTO picks_photos (collection, id, album, title, taken_at, tagged_both, width, height, bytes, source_name, added_by, added_at) VALUES (` +
          [p.slug, p.id, p.album, p.title, p.takenAt].map(sqlStr).join(", ") +
          `, ${p.both ? 1 : 0}, ${p.width}, ${p.height}, ${p.bytes}, ${sqlStr(path.basename(p.file))}, ${sqlStr(ADDED_BY)}, ${Date.now()}) ` +
          `ON CONFLICT (collection, id) DO UPDATE SET removed_at = NULL;`
      );
    }
    // --command, not --file: a remote file import can briefly take the whole database offline.
    wrangler(["d1", "execute", DB, where, "--command", sql.join("\n")]);
    added += done.length;
    console.log(`  added ${added} of ${todo.length}`);
  } catch (e) {
    fail(`Upload stopped after ${added} photos. Run the same command again to continue.\n${e.stderr || e.stdout || e.message}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const [{ bytes }] = query("SELECT COALESCE(SUM(bytes), 0) AS bytes FROM (SELECT id, MAX(bytes) AS bytes FROM picks_photos WHERE removed_at IS NULL GROUP BY id)", where);
console.log(`\nDone: ${added} photos added (${where.slice(2)}). Storage used: ${(bytes / 1e9).toFixed(2)} GB of the 10 GB free tier.`);
if (bytes > 0.9 * FREE_BYTES) console.log("Close to or past the free tier. Extra storage costs about $0.015 per GB per month.");
if (failed.length) console.log(`\n${failed.length} couldn't be read:\n  ${failed.join("\n  ")}`);

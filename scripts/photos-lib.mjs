// Shared by photos-add.mjs and photos-tag.mjs.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

// The photo picker has its own D1 database, so heavy use can't touch other apps' free daily limits.
export const DB = process.env.PICKS_DB || "photo-picks";
// The two people, in the order the site lists them (same setting as the Worker's PICKS_NAMES).
export const NAMES = (process.env.PICKS_NAMES || "Alex,Sam").split(",").map((n) => n.trim()).filter(Boolean);
if (NAMES.length !== 2) throw new Error("PICKS_NAMES must hold exactly two names, e.g. Alex,Sam");
// Initials used in file names: A and S. If both names start with the same letter, two letters are used.
const same = NAMES[0][0].toUpperCase() === NAMES[1][0].toUpperCase();
export const INITIALS = NAMES.map((n) => n.slice(0, same ? 2 : 1)).map((s) => s[0].toUpperCase() + s.slice(1).toLowerCase());
export const PHOTO = /\.(jpe?g|png|heic|heif|tiff?|webp)$/i;
export const VIDEO = /\.(mov|mp4|m4v|avi|3gp|mts)$/i;
// The heart tag photos-tag.mjs puts in a file name: "Sunset [S3 A2]_BOTH.jpg". Matches any initials.
export const HEART_TAG = / \[[A-Za-z]{1,2}[0-3] [A-Za-z]{1,2}[0-3]\]/g;

export const sqlStr = (v) => (v === null || v === undefined ? "NULL" : `'${String(v).replaceAll("'", "''")}'`);
export const wrangler = (argv) =>
  execFileSync("npx", ["wrangler", ...argv], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256e6 });
// where: "--local" or "--remote"
export const query = (sql, where) =>
  JSON.parse(wrangler(["d1", "execute", DB, where, "--json", "--command", sql])).flatMap((r) => r.results ?? []);

// A photo's id is a fingerprint of the file's contents, so it survives renames and moves.
// Cached by path, size and date, so re-runs over a big drive are quick.
const cacheFile = ".photos-cache.json";
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
export const saveCache = () => writeFileSync(cacheFile, JSON.stringify(cache));

export async function hashFile(file) {
  const { size, mtimeMs } = statSync(file);
  const hit = cache[file];
  if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.id;
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  const id = h.digest("hex").slice(0, 24);
  cache[file] = { size, mtimeMs, id };
  return id;
}

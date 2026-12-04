// Browser-side photo import for /picks/add/: fingerprint, shrink, strip location, upload.
const $ = (id) => document.getElementById(id);
const PHOTO = /\.(jpe?g|png|webp|heic|heif)$/i;
const CONCURRENCY = 2;
let files = [];
let stopped = false;

async function post(path, body) {
  const res = await fetch(`/picks/api/${path}`, body instanceof FormData ? { method: "POST", body } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out) throw new Error(out?.error || (res.status === 403 ? "Your sign-in expired. Reload the page." : `Upload failed (${res.status}).`));
  return out;
}

// Same fingerprint the Mac importer uses: first 24 hex characters of the file's SHA-256.
async function fingerprint(file) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// "2026-11-10 Sunset on the beach_BOTH 2.jpg" -> date, title, tagged with both
function parseName(name) {
  const base = name.replace(/\.[^.]+$/, "").replace(/ \[[A-Za-z]{1,2}[0-3] [A-Za-z]{1,2}[0-3]\]/g, "");
  const m = base.match(/^(\d{4}-\d{2}-\d{2}) (.+?)(?:_(?:SOLO|BOTH))?(?: \d+)?$/);
  return { date: m?.[1] || null, title: m?.[2] || null, both: /_BOTH(?![A-Za-z])/.test(base) };
}

// Capture time from a JPEG's EXIF (DateTimeOriginal), as "YYYY-MM-DD HH:MM:SS", or null.
async function exifDate(file) {
  try {
    const view = new DataView(await file.slice(0, 131072).arrayBuffer());
    if (view.getUint16(0) !== 0xffd8) return null;
    let pos = 2;
    while (pos + 4 < view.byteLength) {
      const marker = view.getUint16(pos);
      const size = view.getUint16(pos + 2);
      if (marker === 0xffe1 && view.getUint32(pos + 4) === 0x45786966) {
        const start = pos + 10;
        const little = view.getUint16(start) === 0x4949;
        const u16 = (o) => view.getUint16(start + o, little);
        const u32 = (o) => view.getUint32(start + o, little);
        const find = (ifd, tag) => {
          const n = u16(ifd);
          for (let i = 0; i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return u32(ifd + 2 + i * 12 + 8);
          return null;
        };
        const sub = find(u32(4), 0x8769);
        const at = sub === null ? null : find(sub, 0x9003);
        if (at === null) return null;
        let s = "";
        for (let i = 0; i < 19; i++) s += String.fromCharCode(view.getUint8(start + at + i));
        const m = s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/);
        return m && m[1] !== "0000" ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}` : null;
      }
      if ((marker & 0xff00) !== 0xff00) return null;
      pos += 2 + size;
    }
  } catch {
    // no readable date
  }
  return null;
}

async function shrink(bitmap, edge, quality) {
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
  // Drawing to a canvas drops all metadata, including location.
  return { blob: await canvas.convertToBlob({ type: "image/jpeg", quality }), w, h };
}

async function addOne(file, tab, album, id) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(/hei[cf]$/i.test(file.name) ? "This browser can't open HEIC. Export as JPEG, or use Safari." : "Couldn't open it as a photo.");
  }
  const view = await shrink(bitmap, 2048, 0.8);
  const thumb = await shrink(bitmap, 480, 0.72);
  bitmap.close();
  const name = parseName(file.name);
  const exif = await exifDate(file);
  const takenAt = name.date ? (exif?.startsWith(name.date) ? exif : name.date) : exif;
  const meta = { tab, album, title: name.title, file: file.name.slice(0, 200), takenAt, id, width: view.w, height: view.h, both: name.both };
  const form = new FormData();
  form.append("meta", JSON.stringify(meta));
  form.append("view", view.blob, "v.jpg");
  form.append("thumb", thumb.blob, "t.jpg");
  return post("upload", form);
}

function chosen(list) {
  files = [...list].filter((f) => PHOTO.test(f.name) && !f.name.startsWith("."));
  $("chosen").textContent = files.length ? `${files.length} photo${files.length === 1 ? "" : "s"} chosen.` : list.length ? "No photos in that selection." : "";
  update();
}

const tabName = () => ($("tab").value === "__new" ? $("new-tab").value.trim() : $("tab").selectedOptions[0]?.textContent.replace(/ \(\d+\)$/, "") || "");
function update() {
  $("new-wrap").hidden = $("tab").value !== "__new";
  $("go").disabled = !files.length || !tabName();
}

$("pick-files").onclick = () => $("files").click();
$("pick-folder").onclick = () => $("folder").click();
$("files").onchange = (e) => chosen(e.target.files);
$("folder").onchange = (e) => chosen(e.target.files);
$("tab").onchange = update;
$("new-tab").oninput = update;
$("stop").onclick = () => ((stopped = true), ($("stop").disabled = true));

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const tab = tabName();
  const album = $("album").value.trim();
  const slug = tab.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const batch = files;
  stopped = false;
  $("go").hidden = true;
  $("stop").hidden = false;
  $("stop").disabled = false;
  $("bar").hidden = false;
  $("bar").max = batch.length;
  $("bar").value = 0;
  $("fails").innerHTML = "";
  const counts = { added: 0, skipped: 0, failed: 0 };
  let next = 0;
  let done = 0;
  let fatal = null;
  const fails = [];
  const note = () => ($("log").textContent = `${done} of ${batch.length}: ${counts.added} added, ${counts.skipped} already there${counts.failed ? `, ${counts.failed} failed` : ""}.`);

  async function worker() {
    while (!stopped && !fatal) {
      const i = next++;
      if (i >= batch.length) return;
      const file = batch[i];
      try {
        const id = await fingerprint(file);
        // Skip photos that are already in this tab, without shrinking them first.
        const { have } = await post("exists", { collection: slug, ids: [id] });
        if (have.includes(id)) counts.skipped++;
        else {
          const out = await addOne(file, tab, album, id);
          counts[out.status === "exists" ? "skipped" : "added"]++;
        }
      } catch (err) {
        counts.failed++;
        fails.push(`${file.name}: ${err.message}`);
        // Limits and a full bucket affect every remaining photo, so stop instead of failing each one.
        if (/today|storage is full|tabs\b|sign-in|Couldn't reach/.test(err.message)) fatal = err.message;
      }
      done++;
      $("bar").value = done;
      note();
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  $("log").textContent = `${stopped ? "Stopped. " : fatal ? `${fatal} ` : "Finished. "}${counts.added} added, ${counts.skipped} already there${counts.failed ? `, ${counts.failed} failed` : ""}. Choosing the same photos again carries on where this left off.`;
  $("fails").innerHTML = fails.slice(0, 30).map((f) => `<li></li>`).join("");
  [...$("fails").children].forEach((li, i) => (li.textContent = fails[i]));
  $("go").hidden = false;
  $("stop").hidden = true;
  if (counts.added) {
    const home = await fetch("/picks/api/home").then((r) => r.json()).catch(() => null);
    if (home) loadTabs(home.collections, slug);
  }
});

function loadTabs(collections, select) {
  $("tab").innerHTML = collections.map((c) => `<option value="${c.slug}">${c.name.replace(/[<&]/g, "")} (${c.total})</option>`).join("") + `<option value="__new">New tab…</option>`;
  if (select && collections.some((c) => c.slug === select)) $("tab").value = select;
  update();
}

(async () => {
  try {
    loadTabs((await fetch("/picks/api/home").then((r) => r.json())).collections);
  } catch {
    $("log").textContent = "Couldn't load your tabs. Reload the page.";
  }
})();

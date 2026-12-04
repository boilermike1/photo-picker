// Draws the sample photos for the public photo-picker demo (/photo-picker/): 30 each of coast,
// mountain and city scenes, written as JPEGs plus demo-photos.json. They are generated, not photographs,
// so there are no people, places or rights to worry about. Re-run any time; output is identical.
//
//   node scripts/make-demo-photos.mjs
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

const OUT = path.resolve("public/photo-picker/demo");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, "v"), { recursive: true });
mkdirSync(path.join(OUT, "t"), { recursive: true });

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hsl = (h, s, l) => `hsl(${Math.round(h)},${Math.round(s)}%,${Math.round(l)}%)`;
const pick = (r, list) => list[Math.floor(r() * list.length)];

// Sky colours: [top, bottom, sun hue, sun height]
const SKIES = [
  [[212, 60, 62], [200, 70, 82], 48, 0.28], // day
  [[22, 70, 62], [40, 90, 80], 38, 0.55], // sunrise / sunset
  [[262, 45, 30], [14, 75, 62], 30, 0.62], // dusk
  [[222, 50, 14], [236, 40, 30], 200, 0.2], // night
];

function sky(r, w, h, horizon) {
  const [top, bottom, sunHue, sunY] = pick(r, SKIES);
  const night = top[2] < 20;
  const sx = w * (0.2 + r() * 0.6);
  const sy = h * horizon * sunY;
  const stars = night ? Array.from({ length: 60 }, () => `<circle cx="${r() * w}" cy="${r() * h * horizon * 0.8}" r="${0.8 + r() * 1.4}" fill="#fff" opacity="${0.4 + r() * 0.5}"/>`).join("") : "";
  return `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hsl(...top)}"/><stop offset="1" stop-color="${hsl(...bottom)}"/></linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="${hsl(sunHue, 90, 85)}" stop-opacity=".9"/><stop offset="1" stop-color="${hsl(sunHue, 90, 85)}" stop-opacity="0"/></radialGradient></defs>
    <rect width="${w}" height="${h}" fill="url(#sky)"/>${stars}
    <circle cx="${sx}" cy="${sy}" r="${h * 0.22}" fill="url(#glow)"/>
    <circle cx="${sx}" cy="${sy}" r="${h * (night ? 0.045 : 0.06)}" fill="${hsl(sunHue, night ? 20 : 95, night ? 92 : 88)}"/>`;
}

function ridge(r, w, y, amp, step, fill, opacity = 1) {
  let d = `M0 ${y + amp}`;
  let x = 0;
  while (x <= w + step) {
    d += ` L${x} ${y + (r() - 0.5) * 2 * amp}`;
    x += step * (0.6 + r() * 0.8);
  }
  return `<path d="${d} L${w} ${y + amp * 4} L0 ${y + amp * 4} Z" fill="${fill}" opacity="${opacity}"/>`;
}

function coast(r, w, h) {
  const horizon = 0.5 + r() * 0.1;
  const hue = 190 + r() * 25;
  let svg = sky(r, w, h, horizon);
  svg += ridge(r, w, h * horizon - h * 0.03, h * 0.025, w / 14, hsl(hue + 40, 25, 30), 0.85);
  svg += `<rect y="${h * horizon}" width="${w}" height="${h * (1 - horizon)}" fill="${hsl(hue, 55, 38)}"/>`;
  for (let i = 0; i < 9; i++) {
    const y = h * horizon + (h * (1 - horizon) * i) / 9;
    svg += `<rect y="${y}" width="${w}" height="${(h * (1 - horizon)) / 9}" fill="${hsl(hue, 55, 30 + i * 2.5)}" opacity=".55"/>`;
    for (let k = 0; k < 4; k++) svg += `<rect x="${r() * w}" y="${y + r() * 8}" width="${w * (0.05 + r() * 0.12)}" height="${2 + i * 0.5}" rx="2" fill="#fff" opacity="${0.08 + r() * 0.12}"/>`;
  }
  svg += ridge(r, w, h * 0.93, h * 0.035, w / 10, hsl(38, 35, 38 + r() * 12));
  return svg;
}

function mountains(r, w, h) {
  const horizon = 0.62;
  let svg = sky(r, w, h, horizon);
  const base = 215 + r() * 30;
  for (let layer = 0; layer < 4; layer++) {
    const y = h * (0.34 + layer * 0.12);
    svg += ridge(r, w, y, h * (0.14 - layer * 0.02), w / (6 + layer * 2), hsl(base, 30 - layer * 4, 62 - layer * 14), 1);
  }
  svg += `<rect y="${h * 0.86}" width="${w}" height="${h * 0.14}" fill="${hsl(base - 50, 25, 14)}"/>`;
  for (let i = 0; i < 22; i++) {
    const x = r() * w;
    const ph = h * (0.07 + r() * 0.09);
    const y = h * (0.86 + r() * 0.1);
    svg += `<path d="M${x} ${y - ph} L${x - ph * 0.28} ${y} L${x + ph * 0.28} ${y} Z" fill="${hsl(150, 30, 10 + r() * 8)}"/>`;
  }
  return svg;
}

function city(r, w, h) {
  const horizon = 0.78;
  let svg = sky(r, w, h, horizon);
  const lit = r() > 0.4;
  for (let layer = 0; layer < 3; layer++) {
    const shade = [34, 22, 12][layer];
    let x = -10;
    while (x < w) {
      const bw = w * (0.04 + r() * 0.07);
      const bh = h * (0.12 + r() * (0.22 + (2 - layer) * 0.06)) + layer * h * 0.05;
      const y = h * horizon + layer * h * 0.04 - bh;
      svg += `<rect x="${x}" y="${y}" width="${bw}" height="${h - y}" fill="${hsl(228, 25, shade)}"/>`;
      if (layer > 0 && lit) {
        for (let wy = y + 12; wy < h * horizon + layer * h * 0.04 - 6; wy += 16) {
          for (let wx = x + 7; wx < x + bw - 8; wx += 14) if (r() > 0.55) svg += `<rect x="${wx}" y="${wy}" width="6" height="8" fill="${hsl(46, 95, 70)}" opacity="${0.5 + r() * 0.5}"/>`;
        }
      }
      x += bw + r() * 6;
    }
  }
  return svg;
}

const SETS = [
  { slug: "coast", name: "Coast", draw: coast, albums: ["North shore", "South shore", "Islands"], adj: ["Quiet", "Golden", "Misty", "Windy", "Early", "Late"], noun: ["harbor", "cove", "shore", "pier", "beach"] },
  { slug: "mountains", name: "Mountains", draw: mountains, albums: ["Alps", "Rockies", "Lakes"], adj: ["High", "Snowy", "Still", "Distant", "Sunlit", "Cold"], noun: ["ridge", "pass", "valley", "summit", "trail"] },
  { slug: "cities", name: "Cities", draw: city, albums: ["Old town", "Downtown", "Riverside"], adj: ["Evening", "Bright", "Late", "Crowded", "Calm", "Neon"], noun: ["skyline", "rooftops", "avenue", "square", "bridge"] },
];

const photos = [];
let n = 0;
for (const [si, set] of SETS.entries()) {
  for (let i = 0; i < 30; i++, n++) {
    const r = rng(1000 + si * 100 + i);
    const portrait = i % 4 === 3;
    const [w, h] = portrait ? [1080, 1440] : [1440, 960];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${set.draw(r, w, h)}</svg>`;
    const id = `${set.slug}-${String(i + 1).padStart(2, "0")}`;
    const base = sharp(Buffer.from(svg));
    const v = await base.clone().resize({ width: 1280, height: 1280, fit: "inside" }).jpeg({ quality: 72, mozjpeg: true }).toFile(path.join(OUT, "v", `${id}.jpg`));
    await base.clone().resize({ width: 480, height: 480, fit: "inside" }).jpeg({ quality: 70, mozjpeg: true }).toFile(path.join(OUT, "t", `${id}.jpg`));
    const title = `${set.adj[i % set.adj.length]} ${set.noun[Math.floor(i / set.adj.length) % set.noun.length]}`;
    const month = String(1 + (i % 12)).padStart(2, "0");
    photos.push({
      collection: set.slug, id, album: set.albums[i % 3], title, takenAt: `2025-${month}-${String(1 + ((i * 7) % 27)).padStart(2, "0")}`,
      both: i % 5 === 0 ? 1 : 0, w: v.width, h: v.height, file: `${id}.jpg`,
    });
  }
}
writeFileSync(path.join(OUT, "demo-photos.json"), JSON.stringify({ collections: SETS.map(({ slug, name }) => ({ slug, name })), photos }));
console.log(`Wrote ${photos.length} sample photos to ${path.relative(process.cwd(), OUT)}`);

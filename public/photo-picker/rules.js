// The funnel rules, shared by the Worker (which enforces them), the page and the public demo.
//
// A tab has a final number N. Each person's list narrows 4N -> 2N -> N over three heart rounds:
//   round 1 holds N to 4N photos, round 2 holds N to 2N, round 3 holds exactly N.
// Hearts can be added freely in a round; the next round only opens once the one before is in range.
// A tab with fewer photos than a limit is capped at its own size.

export function limits(target, total) {
  const need = Math.min(target, total);
  return { need, l1: Math.min(need * 4, total), l2: Math.min(need * 2, total), l3: need };
}

// counts = { l1, l2, l3 }: how many photos have at least 1, 2 or 3 hearts.
export const inRange = (round, counts, lim) => counts[`l${round}`] >= lim.need && counts[`l${round}`] <= lim[`l${round}`];

// The first earlier round that isn't ready, or 0.
export const firstNotReady = (round, counts, lim) => [1, 2].find((r) => r < round && !inRange(r, counts, lim)) || 0;

export function notReadyMessage(r, counts, lim) {
  const n = counts[`l${r}`];
  return n < lim.need
    ? `Round ${r} has only ${n}. It needs at least ${lim.need} before you move on.`
    : `Round ${r} has ${n}, over its limit of ${lim[`l${r}`]}. Remove ${n - lim[`l${r}`]} before you move on.`;
}

// Why this person can't finish yet, or null.
export function cantFinish(counts, lim) {
  if (counts.l3 !== lim.need) return `Pick exactly ${lim.need} in round 3 to finish. You have ${counts.l3}.`;
  for (const r of [1, 2]) if (counts[`l${r}`] > lim[`l${r}`]) return notReadyMessage(r, counts, lim);
  return null;
}

export const canFinish = (counts, lim) => cantFinish(counts, lim) === null;

export const rangeText = (r, lim) => {
  const hi = lim[`l${r}`];
  return hi === lim.need ? `${hi}` : `${lim.need}–${hi}`;
};

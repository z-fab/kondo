// Waffle strip allocation (kondo 2.0, section 7). Pure functions, no DOM: the board inlines this file
// (the `export` keywords are stripped by ui.mjs) and the tests import it as a module.
//
// Rule: one square per card while every card fits in up to two rows of the strip. Past that the
// number of squares is fixed (what two rows hold) and each stage gets a share of them by largest
// remainder, with at least one square for any stage that has a card. Squares are contiguous: there
// is no extra gap between stages, so the rows are simply ceil(squares / squares per row).

export const WAFFLE_CELL = 13;
export const WAFFLE_GAP = 3;

/** How many squares fit in one row of `width` pixels. */
export function wafflePerRow(width, { cell = WAFFLE_CELL, gap = WAFFLE_GAP } = {}) {
  return Math.max(1, Math.floor((Math.max(0, width) + gap) / (cell + gap)));
}

/** Rows used by `total` contiguous squares in a strip of `width` pixels. */
export function waffleRows(total, width, opts) {
  return total <= 0 ? 0 : Math.ceil(total / wafflePerRow(width, opts));
}

/**
 * Largest-remainder apportionment of `cap` squares over `counts` (one number per stage). A stage
 * with cards always gets at least one square; when those minimums overflow the capacity, the
 * largest allocations give squares back until the sum equals `cap` (never below 1 for a stage with
 * cards, unless the capacity is smaller than the number of such stages).
 */
export function apportion(counts, cap) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total || cap <= 0) return counts.map(() => 0);
  const quota = counts.map((c) => (c / total) * cap);
  const out = quota.map((q, i) => (counts[i] ? Math.max(1, Math.floor(q)) : 0));
  let left = cap - out.reduce((a, b) => a + b, 0);
  const order = quota
    .map((q, i) => [q - Math.floor(q), i])
    .filter(([, i]) => counts[i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left -= 1) out[order[k][1]] += 1;
  while (left < 0) {
    const max = Math.max(...out);
    const i = out.findIndex((n) => n === max);
    if (max <= 1) break; // every stage is already at its minimum
    out[i] -= 1;
    left += 1;
  }
  return out;
}

/**
 * The waffle layout for `counts` (cards per stage) in a strip `width` pixels wide.
 * Returns { proportional, squares (per stage), capacity, perRow, total, ratio, ratioLabel }.
 */
export function waffleLayout(counts, width, opts) {
  const total = counts.reduce((a, b) => a + b, 0);
  const perRow = wafflePerRow(width, opts);
  const capacity = perRow * 2;
  if (total <= capacity) {
    return { proportional: false, squares: counts.slice(), capacity, perRow, total, ratio: 1, ratioLabel: "1" };
  }
  const squares = apportion(counts, capacity);
  const shown = squares.reduce((a, b) => a + b, 0) || 1;
  const ratio = total / shown;
  const ratioLabel = ratio >= 10 ? String(Math.round(ratio)) : String(Math.round(ratio * 10) / 10);
  return { proportional: true, squares, capacity, perRow, total, ratio, ratioLabel };
}

// Board insights: the counts a reader asks of the ranked board before trusting it.
//
// Everything here is computed from the board rows the model already scored: how many rows each
// category carries, how the implied value concentrates, which chains the board actually spans and
// whether the board's seven-day growth is rising, falling or simply unreported. No figure comes
// from outside the snapshot, and every ordering carries an explicit tie-break so two runs over the
// same rows write the same bytes.

/** One board row, as much of it as the insights read. */
export interface InsightsRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  implied_value_usd: number;
  watchlist: boolean;
}

/** One category's slice of the board. */
export interface CategoryStat {
  category: string;
  rows: number;
  watchlist_rows: number;
  early_rows: number;
  total_implied_usd: number;
  top_slug: string;
}

/** One chain's row count across the board. */
export interface ChainStat {
  chain: string;
  rows: number;
}

/** How the board's seven-day growth readings fall, nulls counted apart from the near-flat middle. */
export interface GrowthBuckets {
  rising: number;
  falling: number;
  flat: number;
  unknown: number;
}

/** The whole summary the dashboard shows beside the board. */
export interface BoardInsights {
  categories: CategoryStat[];
  top_chains: ChainStat[];
  growth: GrowthBuckets;
  watchlist_rows: number;
  early_rows: number;
  total_implied_usd: number;
  median_implied_usd: number;
  fastest_growing_slug: string | null;
  fastest_falling_slug: string | null;
  /** How many distinct chains the board's rows name in all, beyond the top list the panel prints. */
  chains_spanned: number;
  /** Share of the board's total implied value held by its ten strongest rows, per cent to one decimal. */
  top10_share_pct: number;
  /** Concentration of implied value: sum of squared row shares scaled to 0-10000, 10000 meaning one row holds all. */
  concentration_hhi: number;
}

/** How many chains the panel names before it stops listing them. */
export const TOP_CHAINS = 8;

/** A growth reading inside this band, in per cent, counts as flat rather than rising or falling. */
export const FLAT_BAND_PCT = 1;

/** The category label a row with no category on record is counted under. */
export function categoryOf(row: InsightsRow): string {
  return row.category === null || row.category.trim() === '' ? 'Other' : row.category;
}

/** -1, 0 or 1 as `a` sorts before, level with or after `b`, by code units. */
function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** The middle of a numeric list, or 0 for an empty one; the input list is not mutated. */
export function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2));
}

/** The row a category is represented by: strongest implied value, slug ascending on a tie. */
function topRowOf(rows: InsightsRow[]): InsightsRow {
  let best = rows[0]!;
  for (const row of rows) {
    if (row.implied_value_usd > best.implied_value_usd) best = row;
    else if (row.implied_value_usd === best.implied_value_usd && row.slug < best.slug) best = row;
  }
  return best;
}

/** Every category's rows, watchlist split and total implied value, strongest total first. */
export function categoryStats(rows: InsightsRow[]): CategoryStat[] {
  const grouped = new Map<string, InsightsRow[]>();
  for (const row of rows) {
    const key = categoryOf(row);
    const bucket = grouped.get(key);
    if (bucket === undefined) grouped.set(key, [row]);
    else bucket.push(row);
  }
  const stats: CategoryStat[] = [];
  for (const [category, members] of grouped) {
    let total = 0;
    let watchlisted = 0;
    for (const row of members) {
      total += row.implied_value_usd;
      if (row.watchlist) watchlisted += 1;
    }
    stats.push({
      category,
      rows: members.length,
      watchlist_rows: watchlisted,
      early_rows: members.length - watchlisted,
      total_implied_usd: total,
      top_slug: topRowOf(members).slug,
    });
  }
  stats.sort((a, b) => b.total_implied_usd - a.total_implied_usd || compareText(a.category, b.category));
  return stats;
}

/** The chains the board spans, by how many rows name each one, busiest first. */
export function chainStats(rows: InsightsRow[]): ChainStat[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const seen = new Set(row.chains);
    for (const chain of seen) counts.set(chain, (counts.get(chain) ?? 0) + 1);
  }
  const stats: ChainStat[] = [...counts.entries()].map(([chain, count]) => ({ chain, rows: count }));
  stats.sort((a, b) => b.rows - a.rows || compareText(a.chain, b.chain));
  return stats.slice(0, TOP_CHAINS);
}

/** Rising, falling, flat and unreported seven-day growth across the board. */
export function growthBuckets(rows: InsightsRow[]): GrowthBuckets {
  const buckets: GrowthBuckets = { rising: 0, falling: 0, flat: 0, unknown: 0 };
  for (const row of rows) {
    if (row.change_7d === null) buckets.unknown += 1;
    else if (row.change_7d > FLAT_BAND_PCT) buckets.rising += 1;
    else if (row.change_7d < -FLAT_BAND_PCT) buckets.falling += 1;
    else buckets.flat += 1;
  }
  return buckets;
}

/** The slug with the strongest seven-day growth reading, or null when every row lacks one. */
export function extremeSlug(rows: InsightsRow[], strongest: boolean): string | null {
  let best: InsightsRow | null = null;
  for (const row of rows) {
    if (row.change_7d === null) continue;
    if (best === null) {
      best = row;
      continue;
    }
    const candidate = row.change_7d;
    const reigning = best.change_7d!;
    const wins = strongest ? candidate > reigning : candidate < reigning;
    const ties = candidate === reigning && row.slug < best.slug;
    if (wins || ties) best = row;
  }
  return best === null ? null : best.slug;
}

/** How many distinct chains the rows name between them. */
export function countChains(rows: InsightsRow[]): number {
  const seen = new Set<string>();
  for (const row of rows) {
    for (const chain of row.chains) seen.add(chain);
  }
  return seen.size;
}

/** How concentrated the board's implied value is in its strongest rows. */
export function shareConcentration(rows: InsightsRow[]): { top10_share_pct: number; hhi: number } {
  let total = 0;
  for (const row of rows) total += row.implied_value_usd;
  if (total <= 0 || rows.length === 0) return { top10_share_pct: 0, hhi: 0 };
  const ranked = rows.map((r) => r.implied_value_usd).sort((a, b) => b - a);
  let top10 = 0;
  for (const value of ranked.slice(0, 10)) top10 += value;
  let squared = 0;
  for (const value of ranked) {
    const share = value / total;
    squared += share * share;
  }
  return {
    top10_share_pct: Math.round((top10 / total) * 1000) / 10,
    hhi: Math.round(squared * 10000),
  };
}

/** The board's summary: categories, chains, growth shape and concentration, from its own rows. */
export function buildInsights(rows: InsightsRow[]): BoardInsights {
  let total = 0;
  let watchlisted = 0;
  const implied: number[] = [];
  for (const row of rows) {
    total += row.implied_value_usd;
    implied.push(row.implied_value_usd);
    if (row.watchlist) watchlisted += 1;
  }
  const concentration = shareConcentration(rows);
  return {
    categories: categoryStats(rows),
    top_chains: chainStats(rows),
    growth: growthBuckets(rows),
    watchlist_rows: watchlisted,
    early_rows: rows.length - watchlisted,
    total_implied_usd: total,
    median_implied_usd: medianOf(implied),
    fastest_growing_slug: extremeSlug(rows, true),
    fastest_falling_slug: extremeSlug(rows, false),
    chains_spanned: countChains(rows),
    top10_share_pct: concentration.top10_share_pct,
    concentration_hhi: concentration.hhi,
  };
}

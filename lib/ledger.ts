// The ledger: every protocol in the snapshot, accounted for.
//
// A radar that shows 178 rows and says nothing about the other 580 protocols leaves a reader
// guessing what was missed and why. This module gives every protocol in the snapshot one status,
// so the dashboard can state that all of them are accounted for: ranked on the watchlist, ranked
// by the early radar, already trading, or left out for a reason that is written down.
//
// The statuses are the model's own rules, not a hand-written list of names: a protocol's category
// and name decide its status, exactly as they decide whether the board may rank it.

/** One protocol's standing in the ledger. */
export interface LedgerEntry {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  status: LedgerStatus;
  detail: string;
  rank: number | null;
}

/** The statuses the ledger knows, each with the reason a reader sees. */
export type LedgerStatus =
  | 'ranked-watchlist'
  | 'ranked-early'
  | 'live-token'
  | 'excluded-cex'
  | 'excluded-versioned'
  | 'excluded-wrapped-or-staked'
  | 'excluded-bridge-category'
  | 'excluded-exchange-name'
  | 'below-early-cap';

/** The reason written beside each status, for the dashboard and the ledger table. */
export const STATUS_LABELS: Record<LedgerStatus, string> = {
  'ranked-watchlist': 'On the watchlist: pre-token and above the floor',
  'ranked-early': 'Ranked by the early radar, which the watchlist does not name',
  'live-token': 'Its token already trades, so the board sets it aside',
  'excluded-cex': 'A centralised exchange, which issues no token of its own',
  'excluded-versioned': 'A versioned pool of another protocol',
  'excluded-wrapped-or-staked': 'A wrapped or staked form of a token that already trades',
  'excluded-bridge-category': 'A bridged asset, not a protocol waiting on a launch',
  'excluded-exchange-name': 'An exchange product named after its exchange',
  'below-early-cap': 'Pre-token and below the floor, but past the early radar\'s row cap',
};

/** The protocol fields the ledger reads. */
export interface LedgerProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The categories the watchlist rule leaves out, with the reason each is excluded. */
const BRIDGE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

/** A whole word naming a wrapped, staked or staking product, in any case. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** An exchange name a protocol's name may not begin with. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)(?=[\s\-_M]|$)/i;

/** DefiLlama's version marker: a name ending in V2, v2, 2.0 or the like. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
function isPreToken(p: LedgerProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Every protocol's standing: the ledger's rows, the count per status, and the totals the
 * dashboard states. Ranked rows carry the rank the board gave them.
 */
export function buildLedger(
  protocols: LedgerProtocol[],
  ranked: { slug: string; rank: number }[],
  watchlist: Set<string>,
  earlySlugs: Set<string>,
): { entries: LedgerEntry[]; counts: Record<LedgerStatus, number>; ranked_count: number; live_count: number; excluded_count: number } {
  const rankBySlug = new Map(ranked.map((r) => [r.slug, r.rank]));
  const counts: Record<LedgerStatus, number> = {
    'ranked-watchlist': 0,
    'ranked-early': 0,
    'live-token': 0,
    'excluded-cex': 0,
    'excluded-versioned': 0,
    'excluded-wrapped-or-staked': 0,
    'excluded-bridge-category': 0,
    'excluded-exchange-name': 0,
    'below-early-cap': 0,
  };
  const entries: LedgerEntry[] = [];
  for (const p of protocols) {
    let status: LedgerStatus;
    if (rankBySlug.has(p.slug)) {
      status = watchlist.has(p.slug) ? 'ranked-watchlist' : 'ranked-early';
    } else if (!isPreToken(p)) {
      status = 'live-token';
    } else if (p.category === 'CEX') {
      status = 'excluded-cex';
    } else if (VERSIONED.test(p.name)) {
      status = 'excluded-versioned';
    } else if (WRAPPED_WORD.test(p.name)) {
      status = 'excluded-wrapped-or-staked';
    } else if (p.category !== null && BRIDGE_CATEGORIES.has(p.category)) {
      status = 'excluded-bridge-category';
    } else if (EXCHANGE_PREFIX.test(p.name)) {
      status = 'excluded-exchange-name';
    } else {
      status = 'below-early-cap';
    }
    counts[status] += 1;
    entries.push({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      status,
      detail: STATUS_LABELS[status],
      rank: rankBySlug.get(p.slug) ?? null,
    });
  }
  entries.sort((a, b) => (a.rank ?? 10_000) - (b.rank ?? 10_000) || a.slug.localeCompare(b.slug));
  const ranked_count = counts['ranked-watchlist'] + counts['ranked-early'];
  return {
    entries,
    counts,
    ranked_count,
    live_count: counts['live-token'],
    excluded_count: protocols.length - ranked_count - counts['live-token'],
  };
}

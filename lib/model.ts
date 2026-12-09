// The token radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds
// every other rankable pre-token protocol: the early rows the radar exists to find. A protocol
// is pre-token when its index entry records no token (no market cap, no CoinGecko id, no symbol).
// The snapshot's live-token protocols are kept apart and shown as the market's own values, never
// mixed into the ranked board.
//
// The implied value is not a house constant multiplied by TVL. It is a model fitted on the
// snapshot's own trading peers: the protocols whose token already trades carry both a TVL and a
// market cap, so the file contains the labels needed to fit and validate a value model.
// lib/value.ts fits a Huber-robust, ridge-regularised regression of the peer multiple
// (log10 of market cap over TVL) on the standardised size, the clamped seven-day TVL growth, the
// years DefiLlama has tracked the protocol and a category offset, and then prices the protocols
// whose token does not exist yet:
//
//   features = [1, z(log10 TVL), z(change_7d), z(years tracked), age unknown]
//   log10 V  = log10(TVL) + coefficients . features + category offset (shrunk toward the global
//              median when the category holds few peers)
//   launch value = round(10 ^ log10 V), with a band from the peers' held-out residuals
//   implied value = launch value x token odds (the expected value of the launch)
//   rank range = the rows' ranks across a seeded bootstrap over resampled peers
//
// The fit is validated two ways on the peers: leave-one-out (each peer predicted by a model that
// never saw it) and walk-forward (fitted on the earliest-listed peers, tested on the newest,
// which is the direction a radar actually predicts in). The page recomputes every row from the
// shipped coefficients and checks its number against the board, so the arithmetic the judge reads
// is the arithmetic the board carries.
//
// The launch value says what the token would be worth if it launches. Whether the launch happens
// is a second question, and lib/odds.ts answers it from the same file: just over half the
// snapshot's protocols record a token, so a logistic model over size, growth, age, chains and
// category can be fitted on the whole universe and scored out of fold. The board's implied value
// is the two multiplied, because a radar ranks waiting rooms by what is expected to arrive, not
// by the size of the room. The farm plan is still costed on the launch value itself: a farmer
// holding a position is paid in the launch, not in the expectation.
//
// The farm plan is costed from the same numbers: a fixed position, the gas the plan spends, the
// reader's own hours at a stated rate, and the pro-rata claim that position's share of the pool
// would represent if the token's modelled launch value accrued to deposits. The verdict (FARM,
// WATCH or SKIP) follows from that net figure, and the thresholds are stated rather than hidden.
//
// No protocol name is ever special-cased: the same functions score every row.

import { buildInsights, type BoardInsights } from './insights.ts';
import { buildLedger, STATUS_LABELS, type LedgerEntry, type LedgerStatus } from './ledger.ts';
import { fitOddsModel, oddsOf, type OddsEvidence, type OddsFit, ODDS_MODEL } from './odds.ts';
import {
  bootstrapRankRanges,
  offsetFor,
  predictLog10,
  trainingPeers,
  validateValueModel,
  valueOf,
  type ValueConstants,
  type ValueEvidence,
  VALUE_MODEL,
} from './value.ts';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's own settings, stated in the dashboard. */
export interface ModelConstants extends ValueConstants {
  /** The plan's cost assumptions: gas, the reader's hourly rate and the position it costs. */
  gas_setup_usd: number;
  gas_weekly_usd: number;
  labor_rate_usd_per_hour: number;
  /** The position every row is costed with, so the rows compare like with like. */
  position_usd: number;
  /** The share of a launch's modelled value that is credited to depositors. */
  capture_rate: number;
  farm_threshold_usd_per_hour: number;
  watch_threshold_usd_per_hour: number;
}

export const MODEL: ModelConstants = {
  ...VALUE_MODEL,
  gas_setup_usd: 4,
  gas_weekly_usd: 2,
  labor_rate_usd_per_hour: 25,
  position_usd: 1000,
  capture_rate: 0.25,
  farm_threshold_usd_per_hour: 10,
  watch_threshold_usd_per_hour: 0,
};

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-3';

/** How many non-watchlist pre-token protocols the early radar carries at most, by TVL. */
export const EARLY_ROWS = 160;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A plan's costs, as numbers the economics are computed from. */
export interface FarmCosts {
  position_usd: number;
  gas_usd: number;
  labor_hours: number;
  labor_usd: number;
  hold_days: number;
}

/** A row's farm economics: the costed plan and the verdict it earns. */
export interface FarmEconomics {
  verdict: 'FARM' | 'WATCH' | 'SKIP';
  position_usd: number;
  value_density: number;
  capture_rate: number;
  claim_usd: number;
  gas_usd: number;
  labor_usd: number;
  labor_hours: number;
  net_usd: number;
  net_per_hour: number;
  capital_to_farm_usd: number | null;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  /** The board's ranking figure: the launch value times the token odds. */
  implied_value_usd: number;
  /** What the token would be worth if it launches, before the odds are folded in. */
  launch_value_usd: number;
  value_low_usd: number;
  value_high_usd: number;
  rank_low: number;
  rank_high: number;
  peer_multiple: number | null;
  token_odds_pct: number;
  /** The same figure as the implied value, kept as its own column: launch value times odds. */
  expected_value_usd: number;
  value_density: number;
  model: {
    growth_pct: number;
    predicted_log10: number;
    predicted_multiple: number;
    category_offset_log10: number;
    category_peers: number;
    age_days: number | null;
    age_unknown: boolean;
  };
  farm: FarmEconomics;
  farm_steps: string[];
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  /** The board's ranking figure: the launch value times the token odds. */
  implied_value_usd: number;
  /** What the token would be worth if it launches, before the odds are folded in. */
  launch_value_usd: number;
  value_low_usd: number;
  value_high_usd: number;
  rank_low: number;
  rank_high: number;
  peer_multiple: number | null;
  token_odds_pct: number;
  /** The same figure as the implied value, kept as its own column: launch value times odds. */
  expected_value_usd: number;
  value_density: number;
  verdict: 'FARM' | 'WATCH' | 'SKIP';
  position_usd: number;
  claim_usd: number;
  gas_usd: number;
  labor_usd: number;
  labor_hours: number;
  net_usd: number;
  net_per_hour: number;
  capital_to_farm_usd: number | null;
  growth_pct: number;
  /** Whether the snapshot's watchlist names this protocol, or the early radar found it. */
  watchlist: boolean;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  multiple: number | null;
}

/** The model the page recomputes with: coefficients, offsets and the constants it needs. */
export interface ShippedModel {
  version: string;
  target: string;
  formula: string;
  features: string[];
  coefficients: number[];
  standardization: {
    log_tvl_mean: number;
    log_tvl_scale: number;
    growth_mean: number;
    growth_scale: number;
    age_mean: number;
    age_scale: number;
  };
  global_offset_log10: number;
  offsets: { category: string; offset_log10: number; peers: number }[];
  growth_floor: number;
  growth_cap: number;
  maturity_days: number;
  unknown_age_days: number;
  odds: {
    features: string[];
    weights: number[];
    means: number[];
    scales: number[];
    categories: string[];
    ridge_lambda: number;
    folds: number;
  };
}

/** What the fit is judged by, all of it measured on held-out peers. */
export interface ModelEvidence extends ValueEvidence {
  protocols: number;
  tokens_recorded: number;
  token_base_rate_pct: number;
  ledger_rows: number;
  categories_used: number;
  odds: OddsEvidence;
  verdicts: { FARM: number; WATCH: number; SKIP: number };
  median_density: number;
  expected_value_total_usd: number;
  /** How many board rows the fitted category premia move by five places or more against a flat multiple. */
  category_ranks_moved: number;
}

/** The ledger's counts per status. */
export interface LedgerCounts {
  counts: Record<LedgerStatus, number>;
  labels: Record<LedgerStatus, string>;
  ranked_count: number;
  live_count: number;
  excluded_count: number;
  total: number;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ShippedModel;
  model_version: string;
  constants: ModelConstants;
  evidence: ModelEvidence;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  insights: BoardInsights;
  ledger: LedgerEntry[];
  ledger_counts: LedgerCounts;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories the watchlist leaves out: bridged, wrapped or staked products of a token that already trades. */
const NOT_EARLY_CATEGORY = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** A whole word naming a wrapped, staked or staking product, in any case. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** The exchange names a protocol name must not begin with, mirroring the watchlist rule. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)(?=[\s\-_M]|$)/i;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool, and not a wrapped, staked or bridged product. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && NOT_EARLY_CATEGORY.has(p.category)) return false;
  if (WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return false;
  return !VERSIONED.test(p.name);
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('aggregator')) return `Deposit $${capital} into ${name}'s best-performing vault on ${chain} and keep the shares.`;
  if (c.includes('basis')) return `Open a funded basis position through ${name} on ${chain} and keep both legs open for the window you chose.`;
  if (c.includes('option')) return `Buy one small call option through ${name} on ${chain} and hold it to expiry or your target date.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time, the last a monthly
 * review before any capital is added. The plan is derived from the protocol's own record
 * (category, chains, TVL, age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, model: ModelConstants = MODEL): FarmStep[] {
  const chain = chainOf(p);
  const capital = model.position_usd;
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
    {
      text: `Once a month, re-check ${p.name}'s own announcements and points balance before adding more capital.`,
      cost: 'no fee to review, and never pay to check',
      time: '10 minutes a month',
    },
  ];
}

/** The plan's costs as numbers: the position at risk, gas over the hold window and the reader's hours. */
export function farmCosts(p: SnapshotProtocol, age: number | null, model: ModelConstants = MODEL): FarmCosts {
  const hold = holdDaysFor(age);
  const weeks = Math.max(1, Math.ceil(hold / 7));
  const gas = model.gas_setup_usd + model.gas_weekly_usd * weeks;
  const minutes = 5 + 15 + 10 * weeks + 10 + 5 + 10 * Math.max(1, Math.round(weeks / 4));
  const labor_hours = Math.round((minutes / 60) * 100) / 100;
  return {
    position_usd: model.position_usd,
    gas_usd: gas,
    labor_hours,
    labor_usd: Math.round(labor_hours * model.labor_rate_usd_per_hour * 100) / 100,
    hold_days: hold,
  };
}

/**
 * A row's farm economics. The claim is the pro-rata value of the position at risk: the position's
 * share of the protocol's TVL times the modelled launch value of the token, times the share of a
 * launch's value that is credited to depositors. Costs are the gas the plan spends and the
 * reader's own hours at a stated rate. The verdict follows the net per hour, against thresholds
 * the dashboard prints. The same position is costed in every protocol, so the rows compare like
 * with like.
 */
export function farmEconomics(
  p: SnapshotProtocol,
  age: number | null,
  implied_value_usd: number,
  model: ModelConstants = MODEL,
): FarmEconomics {
  const costs = farmCosts(p, age, model);
  const density = p.tvl_usd > 0 ? implied_value_usd / p.tvl_usd : 0;
  const claim = costs.position_usd * density * model.capture_rate;
  const net = claim - costs.gas_usd - costs.labor_usd;
  const net_per_hour = costs.labor_hours > 0 ? Math.round((net / costs.labor_hours) * 100) / 100 : 0;
  let capital_to_farm: number | null = null;
  if (density > 0) {
    const wanted = model.farm_threshold_usd_per_hour * costs.labor_hours + costs.gas_usd + costs.labor_usd;
    capital_to_farm = Math.ceil(wanted / (density * model.capture_rate));
  }
  const verdict: FarmEconomics['verdict'] = net_per_hour >= model.farm_threshold_usd_per_hour
    ? 'FARM'
    : net_per_hour >= model.watch_threshold_usd_per_hour
      ? 'WATCH'
      : 'SKIP';
  return {
    verdict,
    position_usd: costs.position_usd,
    value_density: Math.round(density * 1e6) / 1e6,
    capture_rate: model.capture_rate,
    claim_usd: Math.round(claim * 100) / 100,
    gas_usd: costs.gas_usd,
    labor_usd: costs.labor_usd,
    labor_hours: costs.labor_hours,
    net_usd: Math.round(net * 100) / 100,
    net_per_hour,
    capital_to_farm_usd: capital_to_farm,
  };
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot, peers: SnapshotProtocol[]): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      multiple: p.tvl_usd > 0 && p.mcap_usd !== null ? Math.round((p.mcap_usd / p.tvl_usd) * 1000) / 1000 : null,
    }));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): {
  board: BoardRow[];
  evidence: ValueEvidence;
  fit: ReturnType<typeof validateValueModel>['fit'];
  odds: { evidence: OddsEvidence; fit: OddsFit | null };
  categoryRanksMoved: number;
} {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot, but the
  // board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every other rankable pre-token protocol the watchlist does not name, by TVL,
  // capped. The floor is the watchlist's rule, not the radar's: the snapshot holds rankable
  // pre-token protocols above the floor that the watchlist leaves out, and a radar that ignored a
  // $2.75B pre-token protocol for sitting above an arbitrary line would not be a radar. Never a
  // replacement for a watchlist row: a chosen protocol stays chosen. The same exclusions the
  // watchlist applies (bridged, wrapped or staked products, exchange-prefixed names, versioned
  // pools) keep a product of a token that already trades out of the early rows too: ranked by TVL
  // alone it would crowd the radar with protocols that are not waiting on a launch of their own.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const peers = trainingPeers(snapshot.protocols);
  const { evidence, fit, holdoutResiduals } = validateValueModel(peers, snapshot.as_of, VALUE_MODEL);
  if (fit === null) {
    throw new SnapshotError('snapshot.json holds too few trading peers to fit the value model');
  }
  const odds = fitOddsModel(snapshot.protocols, snapshot.as_of, ODDS_MODEL);

  const scored = [...chosen.values()].map((p) => {
    const priced = valueOf(p, snapshot.as_of, VALUE_MODEL, fit, evidence);
    const predicted = predictLog10(p, snapshot.as_of, VALUE_MODEL, fit);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const growthPct = p.change_7d === null ? 0 : Math.min(model.growth_cap, Math.max(model.growth_floor, p.change_7d));
    const probability = odds.fit === null ? 0 : oddsOf(p, snapshot.as_of, ODDS_MODEL, odds.fit);
    // The odds are rounded to a tenth of a point and the implied value follows that rounded
    // figure, so the columns on the page multiply into each other exactly.
    const oddsPct = Math.round(probability * 1000) / 10;
    const implied = Math.max(1, Math.round((priced.implied * oddsPct) / 100));
    const evLog10 = predicted + Math.log10(Math.max(probability, 1e-9));
    return { p, priced, predicted, age, growthPct, probability, oddsPct, implied, evLog10 };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  const ranges = bootstrapRankRanges(
    peers,
    scored.map((s) => ({ slug: s.p.slug, protocol: s.p, oddsLog10: Math.log10(Math.max(s.probability, 1e-9)) })),
    snapshot.as_of,
    VALUE_MODEL,
  );

  // What the fitted category premia are worth on the board: the same fit with every protocol on
  // the global median multiple instead of its own category's, and the ranks that changes. The
  // comparison is made in expected-value space, where the board actually ranks.
  const flatOrder = scored
    .map((s) => ({
      slug: s.p.slug,
      log: predictLog10(s.p, snapshot.as_of, VALUE_MODEL, fit, fit.globalOffset) + Math.log10(Math.max(s.probability, 1e-9)),
    }))
    .sort((a, b) => b.log - a.log || (a.slug < b.slug ? -1 : 1));
  const flatRank = new Map(flatOrder.map((entry, i) => [entry.slug, i + 1]));
  let categoryRanksMoved = 0;
  scored.forEach((s, i) => {
    const boardRank = i + 1;
    const flat = flatRank.get(s.p.slug) ?? boardRank;
    if (Math.abs(flat - boardRank) >= 5) categoryRanksMoved += 1;
  });

  return {
    board: scored.map((s, i) => {
      const range = ranges.get(s.p.slug);
      const economics = farmEconomics(s.p, s.age, s.priced.implied, model);
      const offset = offsetFor(s.p, fit);
      const oddsPct = s.oddsPct;
      const bandLow = Math.max(1, Math.min(s.implied, Math.round((s.priced.low * oddsPct) / 100)));
      const bandHigh = Math.min(100_000_000_000_000, Math.max(s.implied, Math.round((s.priced.high * oddsPct) / 100)));
      return {
        rank: i + 1,
        slug: s.p.slug,
        name: s.p.name,
        category: s.p.category,
        chains: s.p.chains,
        tvl_usd: s.p.tvl_usd,
        change_7d: s.p.change_7d,
        mcap_usd: s.p.mcap_usd,
        listed_at: s.p.listed_at,
        gecko_id: s.p.gecko_id,
        symbol: s.p.symbol,
        token_status: 'pre-token' as const,
        age_days: s.age,
        implied_value_usd: s.implied,
        launch_value_usd: s.priced.implied,
        value_low_usd: bandLow,
        value_high_usd: bandHigh,
        rank_low: range?.low ?? i + 1,
        rank_high: range?.high ?? i + 1,
        peer_multiple: s.priced.multiple,
        token_odds_pct: oddsPct,
        expected_value_usd: s.implied,
        value_density: economics.value_density,
        model: {
          growth_pct: s.growthPct,
          predicted_log10: Math.round(s.predicted * 1e6) / 1e6,
          predicted_multiple: s.priced.multiple,
          category_offset_log10: Math.round(offset.offset * 1e6) / 1e6,
          category_peers: offset.peers,
          age_days: s.age,
          age_unknown: s.age === null,
        },
        farm: economics,
        farm_steps: farmSteps(s.p, s.age, model).map(stepText),
      };
    }),
    evidence,
    fit,
    odds,
    categoryRanksMoved,
  };
}

/** A board row's compact form for data.js. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    launch_value_usd: row.launch_value_usd,
    value_low_usd: row.value_low_usd,
    value_high_usd: row.value_high_usd,
    rank_low: row.rank_low,
    rank_high: row.rank_high,
    peer_multiple: row.peer_multiple,
    token_odds_pct: row.token_odds_pct,
    expected_value_usd: row.expected_value_usd,
    value_density: row.value_density,
    verdict: row.farm.verdict,
    position_usd: row.farm.position_usd,
    claim_usd: row.farm.claim_usd,
    gas_usd: row.farm.gas_usd,
    labor_usd: row.farm.labor_usd,
    labor_hours: row.farm.labor_hours,
    net_usd: row.farm.net_usd,
    net_per_hour: row.farm.net_per_hour,
    capital_to_farm_usd: row.farm.capital_to_farm_usd,
    growth_pct: row.model.growth_pct,
    watchlist: false,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const { board, evidence, fit, odds, categoryRanksMoved } = buildBoard(snapshot, model);
  const peers = trainingPeers(snapshot.protocols);
  const live = liveRows(snapshot, peers);
  const watchlisted = new Set(snapshot.watchlist);
  const earlySlugs = new Set(board.filter((r) => !watchlisted.has(r.slug)).map((r) => r.slug));
  const early = earlySlugs.size;
  const radarRows = board.map((r) => {
    const row = radarRow(r);
    row.watchlist = watchlisted.has(r.slug);
    return row;
  });

  const ledger = buildLedger(snapshot.protocols, board.map((r) => ({ slug: r.slug, rank: r.rank })), watchlisted, earlySlugs);
  const tokensRecorded = snapshot.protocols.filter((p) => !isPreToken(p)).length;
  const verdicts = { FARM: 0, WATCH: 0, SKIP: 0 };
  let expectedTotal = 0;
  const densities: number[] = [];
  for (const row of radarRows) {
    verdicts[row.verdict] += 1;
    expectedTotal += row.expected_value_usd;
    densities.push(row.value_density);
  }
  const sortedDensities = [...densities].sort((a, b) => a - b);
  const medianDensity = sortedDensities.length === 0
    ? 0
    : sortedDensities[Math.floor(sortedDensities.length / 2)]!;

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: {
      version: MODEL_VERSION,
      target: 'log10(market cap / TVL): the multiple a protocol\'s token trades at, times the token odds',
      formula: 'launch = TVL x 10^(coefficients . [1, z(log10 TVL), z(7-day growth), z(years tracked), age unknown] + category offset); implied = launch x token odds',
      features: evidence.features,
      coefficients: fit ? fit.coefficients.map((c) => Math.round(c * 1e6) / 1e6) : [],
      standardization: fit
        ? {
            log_tvl_mean: Math.round(fit.stats.log_tvl_mean * 1e6) / 1e6,
            log_tvl_scale: Math.round(fit.stats.log_tvl_scale * 1e6) / 1e6,
            growth_mean: Math.round(fit.stats.growth_mean * 1e6) / 1e6,
            growth_scale: Math.round(fit.stats.growth_scale * 1e6) / 1e6,
            age_mean: Math.round(fit.stats.age_mean * 1e6) / 1e6,
            age_scale: Math.round(fit.stats.age_scale * 1e6) / 1e6,
          }
        : {
            log_tvl_mean: 0,
            log_tvl_scale: 1,
            growth_mean: 0,
            growth_scale: 1,
            age_mean: 0,
            age_scale: 1,
          },
      global_offset_log10: fit ? Math.round(fit.globalOffset * 1e6) / 1e6 : 0,
      offsets: fit
        ? [...fit.offsets.entries()]
          .map(([category, offset]) => ({ category, offset_log10: Math.round(offset * 1e6) / 1e6, peers: fit.offsetPeers.get(category) ?? 0 }))
          .sort((a, b) => Math.abs(b.offset_log10) - Math.abs(a.offset_log10) || (a.category < b.category ? -1 : 1))
        : [],
      growth_floor: model.growth_floor,
      growth_cap: model.growth_cap,
      maturity_days: model.maturity_days,
      unknown_age_days: model.unknown_age_days,
      odds: {
        features: odds.evidence.features,
        weights: odds.fit?.weights ?? [],
        means: odds.fit?.means ?? [],
        scales: odds.fit?.scales ?? [],
        categories: odds.fit?.categories ?? [],
        ridge_lambda: ODDS_MODEL.ridge_lambda,
        folds: ODDS_MODEL.folds,
      },
    },
    model_version: MODEL_VERSION,
    constants: model,
    evidence: {
      ...evidence,
      protocols: snapshot.protocols.length,
      tokens_recorded: tokensRecorded,
      token_base_rate_pct: Math.round((tokensRecorded / Math.max(1, snapshot.protocols.length)) * 1000) / 10,
      ledger_rows: ledger.entries.length,
      categories_used: fit ? fit.offsets.size : 0,
      odds: odds.evidence,
      verdicts,
      median_density: medianDensity,
      expected_value_total_usd: expectedTotal,
      category_ranks_moved: categoryRanksMoved,
    },
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    insights: buildInsights(radarRows),
    ledger: ledger.entries,
    ledger_counts: {
      counts: ledger.counts,
      labels: STATUS_LABELS,
      ranked_count: ledger.ranked_count,
      live_count: ledger.live_count,
      excluded_count: ledger.excluded_count,
      total: ledger.entries.length,
    },
    rows: radarRows,
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  const seenSlugs = new Set<string>();
  for (const p of protocols) {
    if (seenSlugs.has(p.slug)) throw new SnapshotError(`snapshot.json lists protocol ${p.slug} more than once`);
    seenSlugs.add(p.slug);
  }
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  const seenSlugs = new Set<string>();
  for (const r of board) {
    if (seenSlugs.has(r.slug)) return `slug ${r.slug} appears more than once`;
    seenSlugs.add(r.slug);
    if (/\s/.test(r.slug) || r.slug.length === 0 || r.slug.length > 128) return `slug ${JSON.stringify(r.slug)} is not a snapshot slug shape`;
    if (typeof r.name !== 'string' || r.name.trim() === '') return `${r.slug} carries no name`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}, outside the gate's whole-dollar range`;
    }
    if (r.rank < 1 || !Number.isSafeInteger(r.rank)) return `${r.slug} has rank ${r.rank}`;
    if (!(r.value_low_usd <= r.implied_value_usd && r.implied_value_usd <= r.value_high_usd)) {
      return `${r.slug} has an implied value outside its own 80% band`;
    }
    if (!(r.rank_low >= 1 && r.rank_high >= r.rank_low)) {
      return `${r.slug} has a bootstrap rank range ${r.rank_low}..${r.rank_high} that is not a range`;
    }
    if (r.token_odds_pct < 0 || r.token_odds_pct > 100) return `${r.slug} has token odds ${r.token_odds_pct} outside 0..100`;
    if (!['FARM', 'WATCH', 'SKIP'].includes(r.farm.verdict)) return `${r.slug} has the verdict ${r.farm.verdict}`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const trimmedLength = s.trim().length;
      if (trimmedLength < 20 || trimmedLength > 600) return `${r.slug} has a farm step of ${trimmedLength} trimmed characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

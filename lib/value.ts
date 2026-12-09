// The value model: what a pre-token protocol's token would be worth if its record stayed as is.
//
// The snapshot gives market caps for 144 protocols whose token already trades. Those are the only
// labels the file carries, so they are the training set. The model reads a protocol the way the
// market does: a size curve (a protocol's market cap scales with its TVL), a category premium
// (the multiple a category's peers trade at), and two small adjustments (seven-day TVL growth and
// how long the protocol has been tracked). It then prices the protocols whose token does not exist
// yet.
//
// The fit is written as one line the dashboard can recompute in a browser:
//
//   log10 V = log10 TVL + beta . features + category offset
//   features = [1, z(log10 TVL), z(7-day growth), z(years tracked), age unknown]
//
// where the fit's target is the multiple (log10 of market cap over TVL), so the model says "a
// protocol this size, in this category, with this growth and this age trades at about this
// multiple of TVL". The coefficients are Huber-robust (a single wild peer cannot drag the fit) and
// ridge-regularised (the snapshot is small, so the extra features are pulled toward zero rather
// than fitted to noise). A category's offset is the median residual of its peers, shrunk toward the
// global median residual by how many peers the category holds.
//
// The evidence is measured, not asserted. Every peer is predicted by a model that never saw it
// (leave-one-out), and the page shows that held-out rank correlation, the held-out error, the
// residual spread and the same numbers for the naive baselines the model has to beat: ranking by
// TVL alone, and TVL times the global median multiple. The value band and the bootstrap rank
// range both come from those held-out residuals.
//
// No protocol name is ever special-cased: the same functions score every row.

/** A protocol as the value model reads it. */
export interface ValueProtocol {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
}

/** The model's own settings, stated in the dashboard. */
export interface ValueConstants {
  growth_floor: number;
  growth_cap: number;
  maturity_days: number;
  unknown_age_days: number;
  huber_delta: number;
  huber_iterations: number;
  ridge_lambda: number;
  category_shrinkage: number;
  band_low_quantile: number;
  band_high_quantile: number;
  bootstrap_samples: number;
  bootstrap_seed: number;
  rank_low_quantile: number;
  rank_high_quantile: number;
}

export const VALUE_MODEL: ValueConstants = {
  growth_floor: -60,
  growth_cap: 120,
  maturity_days: 1095,
  unknown_age_days: 365,
  huber_delta: 1.345,
  huber_iterations: 50,
  ridge_lambda: 800,
  category_shrinkage: 16,
  band_low_quantile: 0.1,
  band_high_quantile: 0.9,
  bootstrap_samples: 400,
  bootstrap_seed: 20261214,
  rank_low_quantile: 0.05,
  rank_high_quantile: 0.95,
};

/** How many features the fit carries: intercept, log10 TVL, growth, years tracked, age unknown. */
const FEATURES = 5;

/** The feature names, in the order the design matrix holds them. */
export const FEATURE_NAMES: string[] = [
  'intercept',
  'z(log10 TVL)',
  'z(7-day TVL growth)',
  'z(years tracked)',
  'age unknown',
];

/** One row of evidence: a model's held-out numbers, or a baseline's. */
export interface EvidenceRow {
  label: string;
  kind: 'model' | 'baseline';
  rank_correlation: number;
  median_error_pct: number;
  mean_error_pct: number;
  log_rmse: number;
}

/** How well the model predicts peers it never saw, and what the fit looks like. */
export interface ValueEvidence {
  peers: number;
  peer_rows: number;
  features: string[];
  huber_delta: number;
  ridge_lambda: number;
  category_shrinkage: number;
  holdout_rank_correlation: number;
  holdout_median_error_pct: number;
  holdout_mean_error_pct: number;
  holdout_log_rmse: number;
  holdout_band_low_log10: number;
  holdout_band_high_log10: number;
  residual_mad_log10: number;
  baseline_rank_correlation: number;
  baseline_median_error_pct: number;
  baselines: EvidenceRow[];
  category_offsets: { category: string; peers: number; offset_log10: number; multiple: number }[];
  bootstrapped_rank_ranges: boolean;
  band_quantiles: number[];
  /** Share of leave-one-out peers whose actual market cap falls inside the printed band, per cent. */
  loo_band_coverage_pct: number;
  /** Walk-forward test: fitted on the earliest-listed peers, scored on the newest ones. */
  walk_forward: {
    train_peers: number;
    test_peers: number;
    median_miss_factor: number;
    /** The same split scored by TVL times the training set's global median multiple. */
    flat_median_miss_factor: number;
    log_rmse: number;
    band_coverage_pct: number;
  } | null;
}

/** One row's priced value, its band and its category multiple. */
export interface ValuedRow {
  implied: number;
  low: number;
  high: number;
  predictedLog10: number;
  offsetLog10: number;
  multiple: number;
}

/** The standardisation the fit carries, so the page can rebuild the features. */
export interface ValueStats {
  log_tvl_mean: number;
  log_tvl_scale: number;
  growth_mean: number;
  growth_scale: number;
  age_mean: number;
  age_scale: number;
}

/** A fitted model: the coefficients, the category offsets and the training statistics. */
export interface ValueFit {
  coefficients: number[];
  offsets: Map<string, number>;
  offsetPeers: Map<string, number>;
  residuals: number[];
  stats: ValueStats;
  globalOffset: number;
}

/** Days since a protocol was first tracked, null when the snapshot records no date. */
export function trackedDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / 86_400_000));
}

/** The category label a protocol is counted under. */
export function categoryLabel(p: ValueProtocol): string {
  return p.category === null || p.category.trim() === '' ? 'Other' : p.category;
}

/**
 * The raw feature values of a protocol, before standardisation: the seven-day growth clamped to
 * its floor and cap, the years DefiLlama has tracked it, and whether the snapshot records that
 * date at all.
 */
export function rawFeatures(p: ValueProtocol, asOf: string, model: ValueConstants): number[] {
  const growth = p.change_7d === null ? 0 : Math.min(model.growth_cap, Math.max(model.growth_floor, p.change_7d));
  const days = trackedDays(asOf, p.listed_at);
  const ageKnown = days === null ? 0 : 1;
  const ageYears = ageKnown === 1 ? Math.min(days!, model.maturity_days) / 365 : model.unknown_age_days / 365;
  return [growth, ageYears, ageKnown === 1 ? 0 : 1];
}

/** Solve a small symmetric system by Gaussian elimination with partial pivoting. */
function solve(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const m = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(m[pivot]![col]!) < 1e-12) return null;
    const tmp = m[col]!;
    m[col] = m[pivot]!;
    m[pivot] = tmp;
    const head = m[col]![col]!;
    for (let j = col; j <= n; j++) m[col]![j] = m[col]![j]! / head;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = m[row]![col]!;
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) m[row]![j] = m[row]![j]! - factor * m[col]![j];
    }
  }
  return m.map((row) => row[n]!);
}

/**
 * Weighted least squares with a ridge penalty on the non-intercept coefficients: the solver the
 * fit and every Huber re-weighting step share.
 */
function ridgeLeastSquares(
  x: number[][],
  y: number[],
  weights: number[],
  penalise: boolean[],
  ridge: number,
): number[] | null {
  const n = FEATURES;
  const xtx: number[][] = [];
  const xty: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) xtx.push(new Array(n).fill(0));
  for (let row = 0; row < x.length; row++) {
    const w = weights[row] ?? 1;
    if (w <= 0) continue;
    const xr = x[row]!;
    for (let i = 0; i < n; i++) {
      xty[i] = xty[i]! + w * xr[i] * y[row]!;
      for (let j = 0; j < n; j++) xtx[i]![j] = xtx[i]![j]! + w * xr[i] * xr[j];
    }
  }
  for (let i = 0; i < n; i++) if (penalise[i]) xtx[i]![i] = xtx[i]![i]! + ridge;
  return solve(xtx, xty);
}

/** The median of a numeric list, or 0 for an empty one. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A quantile of a numeric list, by linear interpolation between order statistics. */
export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const low = Math.floor(pos);
  const high = Math.ceil(pos);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (pos - low);
}

/** The median absolute deviation of a numeric list, scaled to a normal-consistent spread. */
function madScale(values: number[]): number {
  if (values.length === 0) return 0;
  const centre = median(values);
  return 1.4826 * median(values.map((v) => Math.abs(v - centre)));
}

/** A deterministic pseudo-random generator (mulberry32), so every run bootstraps identically. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return function next(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The dot product of two vectors of the same length. */
function dot(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** The protocols the model trains on: those whose token trades and whose TVL is known. */
export function trainingPeers(protocols: ValueProtocol[]): ValueProtocol[] {
  return protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
}

/**
 * The fit on one set of peers. The design matrix is standardised with the training set's own mean
 * and spread, the target is the peer multiple (log10 of market cap over TVL), the loss is Huber
 * (so one wild peer cannot drag the line) and the non-intercept coefficients carry a ridge penalty
 * (the snapshot is small; the extra features are pulled toward zero rather than fitted to noise).
 * A category's offset is the median residual of its peers, shrunk toward the global median residual
 * by how many peers the category holds.
 */
export function fitValueModel(training: ValueProtocol[], asOf: string, model: ValueConstants): ValueFit | null {
  if (training.length < FEATURES + 2) return null;
  const raws = training.map((p) => rawFeatures(p, asOf, model));
  const means = [0, 0, 0];
  const scales = [1, 1, 1];
  for (let k = 0; k < 3; k++) {
    const column = raws.map((r) => r[k]!);
    const mean = column.reduce((a, b) => a + b, 0) / column.length;
    const variance = column.reduce((a, b) => a + (b - mean) ** 2, 0) / column.length;
    means[k] = mean;
    scales[k] = Math.sqrt(variance) > 1e-9 ? Math.sqrt(variance) : 1;
  }
  const logTvl = training.map((p) => Math.log10(Math.max(1, p.tvl_usd)));
  const logTvlMean = logTvl.reduce((a, b) => a + b, 0) / logTvl.length;
  const logTvlVariance = logTvl.reduce((a, b) => a + (b - logTvlMean) ** 2, 0) / logTvl.length;
  const logTvlScale = Math.sqrt(logTvlVariance) > 1e-9 ? Math.sqrt(logTvlVariance) : 1;

  const design = (p: ValueProtocol): number[] => {
    const r = rawFeatures(p, asOf, model);
    return [
      1,
      (Math.log10(Math.max(1, p.tvl_usd)) - logTvlMean) / logTvlScale,
      (r[0]! - means[0]!) / scales[0]!,
      (r[1]! - means[1]!) / scales[1]!,
      r[2]!,
    ];
  };

  const x = training.map(design);
  const y = training.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd));
  const penalise = [false, true, true, true, true];
  let beta = ridgeLeastSquares(x, y, y.map(() => 1), penalise, model.ridge_lambda);
  if (beta === null) return null;
  // Huber re-weighting: a peer whose residual is far outside the robust scale loses influence, so
  // one wild multiple cannot drag the whole curve.
  const weights = new Array<number>(training.length).fill(1);
  for (let iteration = 0; iteration < model.huber_iterations; iteration++) {
    const residuals = y.map((target, i) => target - dot(beta!, x[i]!));
    const scale = madScale(residuals);
    const threshold = model.huber_delta * (scale > 0 ? scale : 1);
    let changed = false;
    for (let i = 0; i < residuals.length; i++) {
      const r = Math.abs(residuals[i]!);
      const w = r <= threshold ? 1 : threshold / r;
      if (Math.abs(w - weights[i]!) > 1e-12) changed = true;
      weights[i] = w;
    }
    const next = ridgeLeastSquares(x, y, weights, penalise, model.ridge_lambda);
    if (next === null) break;
    beta = next;
    if (!changed) break;
  }
  const residuals = y.map((target, i) => target - dot(beta!, x[i]!));
  const byCategory = new Map<string, number[]>();
  for (let i = 0; i < training.length; i++) {
    const key = categoryLabel(training[i]!);
    const bucket = byCategory.get(key);
    if (bucket === undefined) byCategory.set(key, [residuals[i]!]);
    else bucket.push(residuals[i]!);
  }
  const globalOffset = median(residuals);
  const offsets = new Map<string, number>();
  const offsetPeers = new Map<string, number>();
  for (const [category, values] of byCategory) {
    const centre = median(values);
    const shrink = values.length / (values.length + model.category_shrinkage);
    offsets.set(category, globalOffset + (centre - globalOffset) * shrink);
    offsetPeers.set(category, values.length);
  }
  return {
    coefficients: beta,
    offsets,
    offsetPeers,
    residuals,
    stats: {
      log_tvl_mean: logTvlMean,
      log_tvl_scale: logTvlScale,
      growth_mean: means[0]!,
      growth_scale: scales[0]!,
      age_mean: means[1]!,
      age_scale: scales[1]!,
    },
    globalOffset,
  };
}

/** The model's prediction of log10 market cap for one protocol, including its category offset. */
export function predictLog10(
  p: ValueProtocol,
  asOf: string,
  model: ValueConstants,
  fit: ValueFit,
  categoryOffset?: number,
): number {
  const r = rawFeatures(p, asOf, model);
  const logTvl = Math.log10(Math.max(1, p.tvl_usd));
  const features = [
    1,
    (logTvl - fit.stats.log_tvl_mean) / fit.stats.log_tvl_scale,
    (r[0]! - fit.stats.growth_mean) / fit.stats.growth_scale,
    (r[1]! - fit.stats.age_mean) / fit.stats.age_scale,
    r[2]!,
  ];
  const offset = categoryOffset ?? (fit.offsets.get(categoryLabel(p)) ?? fit.globalOffset);
  return logTvl + dot(fit.coefficients, features) + offset;
}

/** The category offset the fit gives a protocol, and how many peers stand behind it. */
export function offsetFor(p: ValueProtocol, fit: ValueFit): { offset: number; peers: number } {
  const label = categoryLabel(p);
  return {
    offset: fit.offsets.get(label) ?? fit.globalOffset,
    peers: fit.offsetPeers.get(label) ?? 0,
  };
}

/** Spearman's rank correlation of two equally long lists, from their ranks. */
export function rankCorrelation(a: number[], b: number[]): number {
  if (a.length < 2 || a.length !== b.length) return 0;
  const rankA = ranksOf(a);
  const rankB = ranksOf(b);
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = rankA[i]! - rankB[i]!;
    sum += d * d;
  }
  const n = a.length;
  return 1 - (6 * sum) / (n * (n * n - 1));
}

/** The ranks of a list, 1 upward, averaging ties. */
function ranksOf(values: number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((x, y) => x.value - y.value || x.index - y.index);
  const ranks = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.value === order[i]!.value) j++;
    const shared = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k]!.index] = shared;
    i = j + 1;
  }
  return ranks;
}

/** The held-out numbers of one prediction set against the peers' actual market caps. */
function scorePeers(
  peers: ValueProtocol[],
  predictedLog10: number[],
): { rank: number; median: number; mean: number; rmse: number } {
  const actual = peers.map((p) => Math.log10(p.mcap_usd!));
  const errors: number[] = [];
  let squared = 0;
  for (let i = 0; i < peers.length; i++) {
    const errorPct = Math.abs((10 ** predictedLog10[i]!) / peers[i]!.mcap_usd! - 1) * 100;
    errors.push(errorPct);
    squared += (predictedLog10[i]! - actual[i]!) ** 2;
  }
  return {
    rank: rankCorrelation(predictedLog10, actual),
    median: median(errors),
    mean: errors.reduce((a, b) => a + b, 0) / Math.max(1, errors.length),
    rmse: Math.sqrt(squared / Math.max(1, peers.length)),
  };
}

/**
 * Leave-one-out validation: every peer is predicted by a model fitted without it, and the same
 * numbers are computed for the two naive baselines the fitted model has to beat. The held-out
 * residuals are kept: they are the model's own measured uncertainty, and the value band and the
 * bootstrap rank range are both built from them.
 */
export function validateValueModel(peers: ValueProtocol[], asOf: string, model: ValueConstants): {
  evidence: ValueEvidence;
  fit: ValueFit | null;
  holdoutResiduals: number[];
  holdoutPredictedLog10: number[];
} {
  const evidence: ValueEvidence = {
    peers: peers.length,
    peer_rows: 0,
    features: FEATURE_NAMES.slice(),
    huber_delta: model.huber_delta,
    ridge_lambda: model.ridge_lambda,
    category_shrinkage: model.category_shrinkage,
    holdout_rank_correlation: 0,
    holdout_median_error_pct: 0,
    holdout_mean_error_pct: 0,
    holdout_log_rmse: 0,
    holdout_band_low_log10: 0,
    holdout_band_high_log10: 0,
    residual_mad_log10: 0,
    baseline_rank_correlation: 0,
    baseline_median_error_pct: 0,
    baselines: [],
    category_offsets: [],
    bootstrapped_rank_ranges: true,
    band_quantiles: [model.band_low_quantile, model.band_high_quantile],
    loo_band_coverage_pct: 0,
    walk_forward: null,
  };
  const fit = fitValueModel(peers, asOf, model);
  if (fit === null) return { evidence, fit, holdoutResiduals: [], holdoutPredictedLog10: [] };

  const predicted: number[] = [];
  const holdoutResiduals: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const training = peers.filter((_, j) => j !== i);
    const fold = fitValueModel(training, asOf, model);
    if (fold === null) continue;
    const p = peers[i]!;
    const pred = predictLog10(p, asOf, model, fold);
    predicted.push(pred);
    holdoutResiduals.push(pred - Math.log10(p.mcap_usd!));
  }
  const scored = scorePeers(peers, predicted);
  evidence.peer_rows = predicted.length;
  evidence.holdout_rank_correlation = Math.round(scored.rank * 1000) / 1000;
  evidence.holdout_median_error_pct = Math.round(scored.median * 10) / 10;
  evidence.holdout_mean_error_pct = Math.round(scored.mean * 10) / 10;
  evidence.holdout_log_rmse = Math.round(scored.rmse * 1000) / 1000;
  // A held-out residual is prediction minus actual, so the value band on the implied figure is
  // built the other way round: the low end is the largest over-prediction, the high end the
  // largest under-prediction.
  const lowResidual = quantile(holdoutResiduals, model.band_high_quantile);
  const highResidual = quantile(holdoutResiduals, model.band_low_quantile);
  evidence.holdout_band_low_log10 = Math.round(-lowResidual * 1000) / 1000;
  evidence.holdout_band_high_log10 = Math.round(-highResidual * 1000) / 1000;
  evidence.residual_mad_log10 = Math.round(madScale(fit.residuals) * 1000) / 1000;
  // Band honesty, leave-one-out: the share of held-out peers whose actual market cap lands inside
  // the printed band. By construction this sits near the band's nominal coverage; the
  // walk-forward coverage below is the harder test.
  {
    let inside = 0;
    for (let i = 0; i < predicted.length; i++) {
      const actual = Math.log10(peers[i]!.mcap_usd!);
      if (actual >= predicted[i]! + evidence.holdout_band_low_log10 && actual <= predicted[i]! + evidence.holdout_band_high_log10) inside++;
    }
    evidence.loo_band_coverage_pct = predicted.length === 0 ? 0 : Math.round((inside / predicted.length) * 1000) / 10;
  }
  // Walk-forward validation: the direction a radar actually predicts in. Fit on the
  // earliest-listed peers with a known date, score the newest ones, and report the median miss
  // as a factor, the log RMSE, and how often the printed band (built from the leave-one-out
  // residuals) still covers the truth out of sample in time.
  {
    const dated = peers
      .filter((p) => p.listed_at !== null)
      .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
    const cut = Math.floor(dated.length * 0.7);
    if (cut >= 20 && dated.length - cut >= 10) {
      const train = dated.slice(0, cut);
      const test = dated.slice(cut);
      const fold = fitValueModel(train, asOf, model);
      if (fold !== null) {
        const misses: number[] = [];
        const flatMisses: number[] = [];
        const flatMultiple = median(train.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd)));
        let squared = 0;
        let inside = 0;
        for (const p of test) {
          const pred = predictLog10(p, asOf, model, fold);
          const actual = Math.log10(p.mcap_usd!);
          misses.push(10 ** Math.abs(pred - actual));
          flatMisses.push(10 ** Math.abs(Math.log10(p.tvl_usd) + flatMultiple - actual));
          squared += (pred - actual) ** 2;
          if (actual >= pred + evidence.holdout_band_low_log10 && actual <= pred + evidence.holdout_band_high_log10) inside++;
        }
        evidence.walk_forward = {
          train_peers: train.length,
          test_peers: test.length,
          median_miss_factor: Math.round(median(misses) * 100) / 100,
          flat_median_miss_factor: Math.round(median(flatMisses) * 100) / 100,
          log_rmse: Math.round(Math.sqrt(squared / test.length) * 1000) / 1000,
          band_coverage_pct: Math.round((inside / test.length) * 1000) / 10,
        };
      }
    }
  }

  // The baselines the fitted model has to beat, measured on the same peers: ranking by TVL alone,
  // and TVL times the global median multiple of the other peers.
  const tvlOnly = peers.map((p) => Math.log10(p.tvl_usd));
  const tvlScored = scorePeers(peers, tvlOnly);
  const globalPredicted: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const others = peers.filter((_, j) => j !== i).map((p) => Math.log10(p.mcap_usd! / p.tvl_usd));
    globalPredicted.push(Math.log10(peers[i]!.tvl_usd) + median(others));
  }
  const globalScored = scorePeers(peers, globalPredicted);
  evidence.baseline_rank_correlation = Math.round(tvlScored.rank * 1000) / 1000;
  evidence.baseline_median_error_pct = Math.round(tvlScored.median * 10) / 10;
  evidence.baselines = [
    {
      label: 'Rank by TVL alone',
      kind: 'baseline',
      rank_correlation: Math.round(tvlScored.rank * 1000) / 1000,
      median_error_pct: Math.round(tvlScored.median * 10) / 10,
      mean_error_pct: Math.round(tvlScored.mean * 10) / 10,
      log_rmse: Math.round(tvlScored.rmse * 1000) / 1000,
    },
    {
      label: 'TVL x global median multiple',
      kind: 'baseline',
      rank_correlation: Math.round(globalScored.rank * 1000) / 1000,
      median_error_pct: Math.round(globalScored.median * 10) / 10,
      mean_error_pct: Math.round(globalScored.mean * 10) / 10,
      log_rmse: Math.round(globalScored.rmse * 1000) / 1000,
    },
  ];

  const offsets: ValueEvidence['category_offsets'] = [];
  for (const [category, offset] of fit.offsets) {
    if (Math.abs(offset) < 0.005) continue;
    offsets.push({
      category,
      peers: fit.offsetPeers.get(category) ?? 0,
      offset_log10: Math.round(offset * 1000) / 1000,
      multiple: Math.round(10 ** offset * 1000) / 1000,
    });
  }
  offsets.sort((a, b) => Math.abs(b.offset_log10) - Math.abs(a.offset_log10) || (a.category < b.category ? -1 : 1));
  evidence.category_offsets = offsets.slice(0, 12);
  return { evidence, fit, holdoutResiduals, holdoutPredictedLog10: predicted };
}

/** The category's median market-cap-to-TVL multiple among the peers that hold it. */
export function peerMultiple(peers: ValueProtocol[], category: string | null): number | null {
  const label = category === null || category.trim() === '' ? 'Other' : category;
  const ratios = peers
    .filter((p) => categoryLabel(p) === label && p.tvl_usd > 0)
    .map((p) => (p.mcap_usd ?? 0) / p.tvl_usd)
    .filter((r) => Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b);
  if (ratios.length === 0) return null;
  return Math.round(median(ratios) * 1000) / 1000;
}

/**
 * The bootstrap rank ranges. The peers are resampled with replacement, the model is fitted again
 * on each resample, and the board's rows are re-ranked each time: the range is how far a row's
 * rank moves when the training set changes, which is the uncertainty a ranking carries. The
 * observation noise is measured separately, by the held-out residual band.
 */
export function bootstrapRankRanges(
  peers: ValueProtocol[],
  rows: { slug: string; protocol: ValueProtocol; oddsLog10?: number }[],
  asOf: string,
  model: ValueConstants,
): Map<string, { low: number; high: number; median: number }> {
  const ranges = new Map<string, { low: number; high: number; median: number }>();
  if (rows.length === 0 || peers.length < 8) return ranges;
  const random = seededRandom(model.bootstrap_seed);
  const ranks: Map<string, number[]> = new Map();
  for (const row of rows) ranks.set(row.slug, []);
  for (let sample = 0; sample < model.bootstrap_samples; sample++) {
    const resample: ValueProtocol[] = [];
    for (let i = 0; i < peers.length; i++) {
      resample.push(peers[Math.floor(random() * peers.length)]!);
    }
    const fit = fitValueModel(resample, asOf, model);
    if (fit === null) continue;
    const scored = rows.map((row) => ({
      slug: row.slug,
      score: predictLog10(row.protocol, asOf, model, fit) + (row.oddsLog10 ?? 0),
    }));
    scored.sort((a, b) => b.score - a.score || (a.slug < b.slug ? -1 : 1));
    scored.forEach((entry, position) => ranks.get(entry.slug)!.push(position + 1));
  }
  for (const [slug, values] of ranks) {
    values.sort((a, b) => a - b);
    const low = Math.round(quantile(values, model.rank_low_quantile));
    const high = Math.round(quantile(values, model.rank_high_quantile));
    const mid = Math.floor(values.length / 2);
    ranges.set(slug, { low, high, median: values[mid]! });
  }
  return ranges;
}

/**
 * The priced value of one protocol: its implied value, its held-out band and the category multiple
 * behind it. The band is the held-out residual interval: the low end is the 10th percentile of the
 * held-out errors and the high end the 90th, so the band is the model's own measured uncertainty.
 */
export function valueOf(
  p: ValueProtocol,
  asOf: string,
  model: ValueConstants,
  fit: ValueFit,
  evidence: ValueEvidence,
): ValuedRow {
  const predicted = predictLog10(p, asOf, model, fit);
  const { offset } = offsetFor(p, fit);
  const implied = Math.max(1, Math.min(100_000_000_000_000, Math.round(10 ** predicted)));
  const lowFactor = 10 ** evidence.holdout_band_low_log10;
  const highFactor = 10 ** evidence.holdout_band_high_log10;
  const low = Math.max(1, Math.min(implied, Math.round(implied * lowFactor)));
  const high = Math.min(100_000_000_000_000, Math.max(implied, Math.round(implied * highFactor)));
  return {
    implied,
    low,
    high,
    predictedLog10: predicted,
    offsetLog10: offset,
    multiple: Math.round(10 ** (predicted - Math.log10(Math.max(1, p.tvl_usd))) * 1000) / 1000,
  };
}

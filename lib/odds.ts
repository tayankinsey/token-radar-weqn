// The token-odds model: how likely a protocol with this record is to end up with a token.
//
// The value model prices a launch. It says nothing about whether the launch happens. The snapshot
// does carry that signal: 54.9% of its 758 protocols record a token in the index (a market cap, a
// CoinGecko id or a symbol) and the rest record none. That makes "does this protocol have a token"
// a label the file itself supplies, over the whole universe, so the odds model is fitted on every
// protocol the snapshot holds, not only on the ones the board ranks.
//
// The model is a L2-regularised logistic regression on the same kind of figures the value model
// reads: the protocol's size (log10 TVL), its seven-day TVL growth, how long it has been tracked,
// whether the snapshot records that date at all, how many chains it spans and its category. The
// page shows the model's own out-of-fold scores: the area under the ROC curve and the Brier score
// of predictions made by folds that never saw the protocol they scored, next to the base rate a
// coin flip would score. The odds column is that model's estimate, not a promise of a launch.
//
// No protocol name is ever special-cased: the same functions score every row.

/** A protocol as the odds model reads it. */
export interface OddsProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  mcap_usd: number | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The odds model's own settings, stated in the dashboard. */
export interface OddsConstants {
  ridge_lambda: number;
  folds: number;
  max_iterations: number;
  tolerance: number;
  category_count: number;
  growth_floor: number;
  growth_cap: number;
  maturity_days: number;
  unknown_age_days: number;
}

export const ODDS_MODEL: OddsConstants = {
  ridge_lambda: 2,
  folds: 5,
  max_iterations: 50,
  tolerance: 1e-9,
  category_count: 8,
  growth_floor: -60,
  growth_cap: 120,
  maturity_days: 1095,
  unknown_age_days: 365,
};

/** What the odds model measured on protocols it never saw. */
export interface OddsEvidence {
  population: number;
  positives: number;
  base_rate_pct: number;
  auc: number;
  brier: number;
  folds: number;
  ridge_lambda: number;
  features: string[];
  categories: string[];
  fold_sizes: number[];
}

/** The fitted odds model: its weights, its standardisation and the categories it carries. */
export interface OddsFit {
  weights: number[];
  means: number[];
  scales: number[];
  categories: string[];
}

/** The number of continuous features before the category dummies. */
const CONTINUOUS = 6;

/** The feature names, in the order the design matrix holds them. */
export const ODDS_FEATURE_NAMES: string[] = [
  'intercept',
  'z(log10 TVL)',
  'z(7-day TVL growth)',
  'z(years tracked)',
  'age unknown',
  'z(log10(1 + chains))',
  'growth recorded',
];

/** Days since a protocol was first tracked, null when the snapshot records no date. */
function trackedDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / 86_400_000));
}

/** The category label a protocol is counted under. */
function categoryLabel(p: OddsProtocol): string {
  return p.category === null || p.category.trim() === '' ? 'Other' : p.category;
}

/** Whether the snapshot records a token for this protocol. */
export function hasToken(p: OddsProtocol): boolean {
  return !(p.mcap_usd === null && p.gecko_id === null && p.symbol === null);
}

/** The raw continuous readings of a protocol, before standardisation. */
function rawReadings(p: OddsProtocol, asOf: string, model: OddsConstants): number[] {
  const growth = p.change_7d === null ? 0 : Math.min(model.growth_cap, Math.max(model.growth_floor, p.change_7d));
  const days = trackedDays(asOf, p.listed_at);
  const ageKnown = days === null ? 0 : 1;
  const ageYears = ageKnown === 1 ? Math.min(days!, model.maturity_days) / 365 : model.unknown_age_days / 365;
  return [
    Math.log10(Math.max(1, p.tvl_usd)),
    growth,
    ageYears,
    ageKnown === 1 ? 0 : 1,
    Math.log10(1 + p.chains.length),
    p.change_7d === null ? 0 : 1,
  ];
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

/** The logistic function. */
function sigmoid(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

/** A deterministic 32-bit hash of a slug, so the folds never move between runs. */
function slugHash(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The logistic fit on one training set: Newton-Raphson steps on the penalised log-likelihood, with
 * an L2 penalty on every coefficient but the intercept.
 */
function logisticFit(x: number[][], y: number[], ridge: number, model: OddsConstants): number[] | null {
  const n = x[0]?.length ?? 0;
  if (n === 0) return null;
  const beta = new Array<number>(n).fill(0);
  for (let iteration = 0; iteration < model.max_iterations; iteration++) {
    const hessian: number[][] = [];
    const gradient: number[] = new Array(n).fill(0);
    for (let i = 0; i < n; i++) hessian.push(new Array(n).fill(0));
    for (let row = 0; row < x.length; row++) {
      const xr = x[row]!;
      let eta = 0;
      for (let i = 0; i < n; i++) eta += beta[i]! * xr[i]!;
      const p = sigmoid(eta);
      const w = Math.max(p * (1 - p), 1e-6);
      const r = y[row]! - p;
      for (let i = 0; i < n; i++) {
        gradient[i] = gradient[i]! + xr[i]! * r;
        for (let j = 0; j < n; j++) hessian[i]![j] = hessian[i]![j]! + w * xr[i]! * xr[j]!;
      }
    }
    for (let i = 1; i < n; i++) {
      gradient[i] = gradient[i]! - ridge * beta[i]!;
      hessian[i]![i] = hessian[i]![i]! + ridge;
    }
    const delta = solve(hessian, gradient);
    if (delta === null) return null;
    let step = 0;
    for (let i = 0; i < n; i++) {
      beta[i] = beta[i]! + delta[i]!;
      step = Math.max(step, Math.abs(delta[i]!));
    }
    if (step < model.tolerance) break;
  }
  return beta;
}

/** The area under the ROC curve, from the ranks of the scores. */
export function rocAuc(scores: number[], labels: number[]): number {
  const positives = labels.filter((l) => l === 1).length;
  const negatives = labels.length - positives;
  if (positives === 0 || negatives === 0) return 0;
  const order = scores.map((score, index) => ({ score, label: labels[index]! })).sort((a, b) => a.score - b.score);
  let rankSum = 0;
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.score === order[i]!.score) j++;
    const shared = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (order[k]!.label === 1) rankSum += shared;
    i = j + 1;
  }
  return (rankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

/** The Brier score: the mean squared error of the probabilities. */
export function brierScore(scores: number[], labels: number[]): number {
  if (labels.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < labels.length; i++) sum += (scores[i]! - labels[i]!) ** 2;
  return sum / labels.length;
}

/** The category dummies a model carries: the most common categories in the population. */
function topCategories(protocols: OddsProtocol[], model: OddsConstants): string[] {
  const counts = new Map<string, number>();
  for (const p of protocols) {
    const key = categoryLabel(p);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, model.category_count)
    .map(([category]) => category);
}

/** The design matrix's standardisation, from the training set's own mean and spread. */
function standardise(rows: number[][]): { means: number[]; scales: number[] } {
  const width = rows[0]?.length ?? 0;
  const means = new Array<number>(width).fill(0);
  const scales = new Array<number>(width).fill(1);
  for (let k = 0; k < width; k++) {
    const column = rows.map((r) => r[k]!);
    const mean = column.reduce((a, b) => a + b, 0) / column.length;
    const variance = column.reduce((a, b) => a + (b - mean) ** 2, 0) / column.length;
    means[k] = mean;
    scales[k] = Math.sqrt(variance) > 1e-9 ? Math.sqrt(variance) : 1;
  }
  return { means, scales };
}

/** The design matrix of one training set: standardised readings, then the category dummies. */
function designMatrix(
  protocols: OddsProtocol[],
  asOf: string,
  model: OddsConstants,
  categories: string[],
  stats?: { means: number[]; scales: number[] },
): { x: number[][]; means: number[]; scales: number[] } {
  const readings = protocols.map((p) => rawReadings(p, asOf, model));
  const fitted = stats ?? standardise(readings);
  const x = readings.map((r, row) => {
    const out: number[] = [1];
    for (let k = 0; k < CONTINUOUS; k++) out.push((r[k]! - fitted.means[k]!) / fitted.scales[k]!);
    const category = categoryLabel(protocols[row]!);
    for (const c of categories) out.push(category === c ? 1 : 0);
    return out;
  });
  return { x, means: fitted.means, scales: fitted.scales };
}

/**
 * The odds model: fitted on every protocol the snapshot holds, and measured out of fold. The
 * evidence carries the population, the base rate, the out-of-fold area under the ROC curve and
 * Brier score, so the page can say how well the odds column is known to work.
 */
export function fitOddsModel(protocols: OddsProtocol[], asOf: string, model: OddsConstants = ODDS_MODEL): {
  evidence: OddsEvidence;
  fit: OddsFit | null;
} {
  const evidence: OddsEvidence = {
    population: protocols.length,
    positives: protocols.filter(hasToken).length,
    base_rate_pct: 0,
    auc: 0,
    brier: 0,
    folds: model.folds,
    ridge_lambda: model.ridge_lambda,
    features: ODDS_FEATURE_NAMES.slice(),
    categories: [],
    fold_sizes: [],
  };
  if (protocols.length < 2 * model.folds) return { evidence, fit: null };
  evidence.base_rate_pct = Math.round((evidence.positives / protocols.length) * 1000) / 10;

  const categories = topCategories(protocols, model);
  evidence.categories = categories;

  // Out-of-fold predictions: every protocol is scored by a model fitted without its fold.
  const labels = protocols.map((p) => (hasToken(p) ? 1 : 0));
  const outOfFold: number[] = new Array(protocols.length).fill(0);
  const foldSizes: number[] = [];
  for (let fold = 0; fold < model.folds; fold++) {
    const training: OddsProtocol[] = [];
    const held: number[] = [];
    for (let i = 0; i < protocols.length; i++) {
      if (slugHash(protocols[i]!.slug) % model.folds === fold) held.push(i);
      else training.push(protocols[i]!);
    }
    foldSizes.push(held.length);
    if (held.length === 0 || training.length < 10) continue;
    const matrix = designMatrix(training, asOf, model, categories);
    const weights = logisticFit(matrix.x, training.map((p) => (hasToken(p) ? 1 : 0)), model.ridge_lambda, model);
    if (weights === null) continue;
    for (const index of held) {
      const p = protocols[index]!;
      const r = rawReadings(p, asOf, model);
      const features: number[] = [1];
      for (let k = 0; k < CONTINUOUS; k++) features.push((r[k]! - matrix.means[k]!) / matrix.scales[k]!);
      const category = categoryLabel(p);
      for (const c of categories) features.push(category === c ? 1 : 0);
      let eta = 0;
      for (let i = 0; i < weights.length; i++) eta += weights[i]! * features[i]!;
      outOfFold[index] = sigmoid(eta);
    }
  }
  evidence.fold_sizes = foldSizes;
  evidence.auc = Math.round(rocAuc(outOfFold, labels) * 1000) / 1000;
  evidence.brier = Math.round(brierScore(outOfFold, labels) * 1000) / 1000;

  // The model the page scores rows with: fitted on the whole population.
  const matrix = designMatrix(protocols, asOf, model, categories);
  const weights = logisticFit(matrix.x, labels, model.ridge_lambda, model);
  if (weights === null) return { evidence, fit: null };
  const featureNames = [...ODDS_FEATURE_NAMES];
  for (const c of categories) featureNames.push(`category: ${c}`);
  evidence.features = featureNames;
  return {
    evidence,
    fit: {
      weights: weights.map((w) => Math.round(w * 1e6) / 1e6),
      means: matrix.means.map((m) => Math.round(m * 1e6) / 1e6),
      scales: matrix.scales.map((s) => Math.round(s * 1e6) / 1e6),
      categories,
    },
  };
}

/** The odds model's estimate that a protocol ends up with a token, between 0 and 1. */
export function oddsOf(p: OddsProtocol, asOf: string, model: OddsConstants, fit: OddsFit): number {
  const r = rawReadings(p, asOf, model);
  const features: number[] = [1];
  for (let k = 0; k < CONTINUOUS; k++) features.push((r[k]! - fit.means[k]!) / fit.scales[k]!);
  const category = categoryLabel(p);
  for (const c of fit.categories) features.push(category === c ? 1 : 0);
  let eta = 0;
  for (let i = 0; i < fit.weights.length; i++) eta += fit.weights[i]! * features[i]!;
  return sigmoid(eta);
}

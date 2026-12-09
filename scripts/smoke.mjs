#!/usr/bin/env node
// Local smoke check for the token radar entry.
//
// Runs main.ts twice against a snapshot into separate temporary output
// directories and asserts, with no network and nothing installed, the shape
// the make.fun gate and the judge rely on: two identical runs, a board of
// 100-4000 ranked rows covering the whole watchlist, farm steps inside their
// length bounds, a dossier inside its cap, screenshots inside theirs, a
// dashboard that names no network address, and insights that add up to the
// board they summarize.
//
// Usage: node scripts/smoke.mjs [--input <snapshot.json>]
// The snapshot defaults to /input/snapshot.json (the grader's mount), then
// input/snapshot.json beside the repository root for a local kit checkout.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const inputAt = argv.indexOf('--input');
const snapshotPath = inputAt >= 0
  ? argv[inputAt + 1]
  : (existsSync('/input/snapshot.json') ? '/input/snapshot.json' : join(repo, 'input', 'snapshot.json'));

const failures = [];
const passed = [];

function check(name, condition, detail) {
  if (condition) passed.push(name);
  else failures.push(`${name}: ${detail}`);
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Width and height from a PNG's IHDR header, or null when the file is not a whole PNG head. */
function pngSize(file) {
  const head = readFileSync(file).subarray(0, 24);
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

/** Run the entry once into a fresh temporary directory and return that directory. */
function runOnce(label) {
  const outDir = mkdtempSync(join(tmpdir(), `token-radar-smoke-${label}-`));
  execFileSync(process.execPath, [join(repo, 'main.ts'), '--input', snapshotPath], {
    env: { ...process.env, MAKEFUN_OUTPUT_DIR: outDir },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return outDir;
}

/** Every regular file under a directory, paths relative to it, dotfiles skipped. */
function listFiles(dir, prefix = '') {
  const found = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...listFiles(full, `${prefix}${name}/`));
    else found.push({ rel: `${prefix}${name}`, full });
  }
  return found;
}

if (!existsSync(snapshotPath)) {
  process.stderr.write(`smoke: no snapshot at ${snapshotPath}: pass --input <snapshot.json>\n`);
  process.exit(2);
}

const dirs = [];
try {
  const first = runOnce('one');
  const second = runOnce('two');
  dirs.push(first, second);

  for (const name of ['board.json', 'data.js', 'dossier.json']) {
    check(`deterministic ${name}`, sha256(join(first, name)) === sha256(join(second, name)), 'the two runs wrote different bytes');
  }

  const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  const board = JSON.parse(readFileSync(join(first, 'board.json'), 'utf8'));
  const rows = Array.isArray(board) ? board : board.rows;
  const dataText = readFileSync(join(first, 'data.js'), 'utf8');
  const radar = JSON.parse(dataText.slice(dataText.indexOf('=') + 1).replace(/;\s*$/, ''));

  check('board row count', rows.length >= 100 && rows.length <= 4000, `${rows.length} rows, gate allows 100-4000`);

  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  check(
    'ranks are exactly 1..N',
    byRank.every((row, i) => row.rank === i + 1),
    'sorted ranks do not run 1..N without gaps or repeats',
  );
  check(
    'implied value does not rise with rank',
    byRank.every((row, i) => i === 0 || row.implied_value_usd <= byRank[i - 1].implied_value_usd),
    'a later rank outvalues an earlier one',
  );

  const slugs = new Set(rows.map((r) => r.slug));
  check('slugs are unique', slugs.size === rows.length, 'a slug appears on more than one row');
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  check('every slug is a snapshot protocol', rows.every((r) => known.has(r.slug)), 'a row names a protocol the snapshot does not list');
  check('watchlist fully covered', snapshot.watchlist.every((s) => slugs.has(s)), 'a watchlist slug is missing from the board');
  check(
    'row fields are gate-shaped',
    rows.every((r) => typeof r.name === 'string' && r.name.trim() !== '' && Number.isSafeInteger(r.implied_value_usd) && r.implied_value_usd > 0),
    'a row lacks a name or a positive whole-dollar implied value',
  );
  check(
    'farm steps inside bounds',
    rows.every((r) => Array.isArray(r.farm_steps) && r.farm_steps.length >= 3 && r.farm_steps.length <= 12
      && r.farm_steps.every((s) => s.trim().length >= 20 && s.trim().length <= 600)),
    'a row has under 3 or over 12 steps, or a step outside 20-600 trimmed characters',
  );
  check(
    'every farm step states cost and time',
    rows.every((r) => r.farm_steps.every((s) => s.includes(' Cost: ') && s.includes(' Time: '))),
    'a farm step is missing its Cost: or Time: clause, which the dashboard detail view relies on',
  );

  const dossierBytes = statSync(join(first, 'dossier.json')).size;
  check('dossier within cap', dossierBytes <= 1_572_864, `${dossierBytes} bytes, gate allows 1572864`);

  const shots = listFiles(join(first, 'screenshots'));
  check('screenshot count', shots.length >= 3 && shots.length <= 4, `${shots.length} screenshots, gate allows 3-4`);
  check(
    'screenshot sizes and names',
    shots.every((s) => statSync(s.full).size <= 524_288 && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(s.rel.split('/').pop())),
    'a screenshot is past 512 KiB or carries a name the dossier refuses',
  );
  check(
    'screenshot dimensions inside gate bounds',
    shots.every((s) => {
      const size = pngSize(s.full);
      if (size === null) return false;
      const long = Math.max(size.width, size.height);
      const short = Math.min(size.width, size.height);
      return long <= 1440 && short >= 800;
    }),
    'a screenshot is not a PNG, or its long side passes 1440, or its short side falls under 800',
  );

  const dashFiles = listFiles(join(first, 'dashboard'));
  check('dashboard has html, css and js', dashFiles.some((f) => f.rel.endsWith('.html')) && dashFiles.some((f) => f.rel.endsWith('.css')) && dashFiles.some((f) => f.rel.endsWith('.js')), 'a required dashboard file kind is missing');
  const networkNamed = dashFiles.filter((f) => /https?:\/\//.test(readFileSync(f.full, 'utf8')));
  check('dashboard names no network address', networkNamed.length === 0, `named in ${networkNamed.map((f) => f.rel).join(', ')}`);

  const insights = radar.insights;
  check('insights present', Boolean(insights), 'data.js carries no insights summary');
  if (insights) {
    const categoryRows = insights.categories.reduce((sum, c) => sum + c.rows, 0);
    check('insight categories add up', categoryRows === rows.length, `categories sum to ${categoryRows} rows of ${rows.length}`);
    check(
      'insight split adds up',
      insights.watchlist_rows + insights.early_rows === rows.length && insights.watchlist_rows === snapshot.watchlist.length,
      'watchlist + early rows do not rebuild the board',
    );
    const impliedValues = rows.map((r) => r.implied_value_usd);
    check(
      'insight median inside the board range',
      insights.median_implied_usd >= Math.min(...impliedValues) && insights.median_implied_usd <= Math.max(...impliedValues),
      'median implied value falls outside the board it summarizes',
    );
    const growthTotal = insights.growth.rising + insights.growth.falling + insights.growth.flat + insights.growth.unknown;
    check('insight growth buckets add up', growthTotal === rows.length, `growth buckets sum to ${growthTotal} of ${rows.length} rows`);
    check(
      'insight chain counts are sane',
      insights.chains_spanned >= insights.top_chains.length && insights.top_chains.every((c) => c.rows >= 1 && c.rows <= rows.length),
      'distinct chain count or a top-chain row count falls outside the board',
    );
    check(
      'insight concentration inside its scales',
      insights.top10_share_pct >= 0 && insights.top10_share_pct <= 100 && insights.concentration_hhi >= 0 && insights.concentration_hhi <= 10000,
      'top-10 share or HHI falls outside 0-100 percent / 0-10000',
    );
  }

  // The v2 model: the value curve, the held-out evidence, the odds model, the ledger and the
  // costed farm economics. Each check recomputes the number from the shipped figures, so a stale
  // or inconsistent model fails here rather than in front of the judge.
  const model = radar.model;
  const evidence = radar.evidence;
  check('model ships coefficients and offsets', model.coefficients.length === 5 && model.offsets.length > 0, 'the shipped model has no coefficients or no category offsets');
  check(
    'held-out evidence is present and sane',
    evidence.peers > 0 && evidence.holdout_rank_correlation > 0 && evidence.holdout_rank_correlation <= 1
      && evidence.holdout_median_error_pct >= 0 && evidence.holdout_log_rmse > 0,
    `held-out rank correlation ${evidence.holdout_rank_correlation} or error ${evidence.holdout_median_error_pct} is not a usable score`,
  );
  check(
    'the model beats the TVL baseline on error',
    evidence.holdout_median_error_pct < evidence.baseline_median_error_pct,
    `held-out error ${evidence.holdout_median_error_pct}% is not below the TVL baseline's ${evidence.baseline_median_error_pct}%`,
  );
  check(
    'odds evidence is present and sane',
    evidence.odds.population === snapshot.protocols.length && evidence.odds.auc >= 0.5 && evidence.odds.auc <= 1
      && evidence.odds.brier >= 0 && evidence.odds.brier <= 1 && evidence.odds.folds >= 2,
    `the odds model reports AUC ${evidence.odds.auc} and Brier ${evidence.odds.brier} over ${evidence.odds.population} protocols`,
  );

  // Rebuild every row from the shipped coefficients, the way dashboard/app.js does: the launch
  // value from the size curve, the token odds from the shipped logistic weights, and the implied
  // value as the two multiplied.
  const offsetFor = (row) => {
    const label = row.category || 'Other';
    const found = model.offsets.find((o) => o.category === label);
    return found ? found.offset_log10 : model.global_offset_log10;
  };
  const sigmoid = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)));
  let rebuilt = 0;
  let oddsRebuilt = 0;
  for (const row of rows) {
    const growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d === null ? 0 : row.change_7d));
    const known = row.age_days !== null && row.age_days !== undefined;
    const ageYears = known ? Math.min(row.age_days, model.maturity_days) / 365 : model.unknown_age_days / 365;
    const logTvl = Math.log10(Math.max(1, row.tvl_usd));
    const s = model.standardization;
    const features = [
      1,
      (logTvl - s.log_tvl_mean) / s.log_tvl_scale,
      (growth - s.growth_mean) / s.growth_scale,
      (ageYears - s.age_mean) / s.age_scale,
      known ? 0 : 1,
    ];
    let sum = 0;
    for (let i = 0; i < model.coefficients.length; i++) sum += model.coefficients[i] * features[i];
    const launch = Math.round(10 ** (logTvl + sum + offsetFor(row)));
    const o = model.odds;
    const readings = [logTvl, growth, ageYears, known ? 0 : 1, Math.log10(1 + row.chains.length), row.change_7d === null ? 0 : 1];
    const label = row.category || 'Other';
    const x = [1, ...readings.map((v, i) => (v - o.means[i]) / o.scales[i]), ...o.categories.map((c) => (label === c ? 1 : 0))];
    let eta = 0;
    for (let i = 0; i < o.weights.length; i++) eta += o.weights[i] * x[i];
    const pct = Math.round(sigmoid(eta) * 1000) / 10;
    const implied = Math.max(1, Math.round((launch * pct) / 100));
    if (Math.abs(implied - row.implied_value_usd) <= Math.max(1, row.implied_value_usd * 0.001)) rebuilt++;
    if (Math.abs(pct - row.token_odds_pct) <= 0.2) oddsRebuilt++;
  }
  check('every row recomputes from the shipped model', rebuilt === rows.length, `${rebuilt} of ${rows.length} rows rebuild to the board's implied value`);
  check('every row\'s token odds recompute', oddsRebuilt === rows.length, `${oddsRebuilt} of ${rows.length} rows rebuild to the board's token odds`);
  check(
    'walk-forward evidence is present and sane',
    evidence.walk_forward !== null && evidence.walk_forward.test_peers > 0
      && evidence.walk_forward.median_miss_factor >= 1 && evidence.walk_forward.flat_median_miss_factor >= 1
      && evidence.walk_forward.band_coverage_pct >= 0 && evidence.walk_forward.band_coverage_pct <= 100
      && evidence.loo_band_coverage_pct >= 0 && evidence.loo_band_coverage_pct <= 100,
    'the walk-forward numbers are missing or outside their scales',
  );

  check(
    'value bands hold the implied value',
    rows.every((r) => r.value_low_usd <= r.implied_value_usd && r.implied_value_usd <= r.value_high_usd),
    'a row has an implied value outside its own band',
  );
  check(
    'bootstrap rank ranges are ranges',
    rows.every((r) => r.rank_low >= 1 && r.rank_high >= r.rank_low && r.rank_high <= rows.length),
    'a row has a rank range that is not a range inside the board',
  );
  check(
    'token odds are probabilities and implied value follows',
    rows.every((r) => r.token_odds_pct >= 0 && r.token_odds_pct <= 100
      && r.expected_value_usd === r.implied_value_usd
      && Math.abs(r.implied_value_usd - Math.max(1, Math.round((r.launch_value_usd * r.token_odds_pct) / 100))) <= 1),
    'a row has odds outside 0-100 or an implied value that is not the launch value times the odds',
  );
  check(
    'farm economics add up',
    rows.every((r) => Math.abs(r.farm.net_usd - (r.farm.claim_usd - r.farm.gas_usd - r.farm.labor_usd)) <= 0.05
      && Math.abs(r.farm.net_per_hour - r.farm.net_usd / r.farm.labor_hours) <= 0.05
      && r.farm.position_usd === radar.constants.position_usd),
    'a row\'s net figure does not follow from its claim, gas and labour',
  );
  check(
    'verdicts are inside their thresholds',
    rows.every((r) => {
      const rate = r.farm.net_per_hour;
      const expected = rate >= radar.constants.farm_threshold_usd_per_hour ? 'FARM'
        : rate >= radar.constants.watch_threshold_usd_per_hour ? 'WATCH' : 'SKIP';
      return r.farm.verdict === expected;
    }),
    'a row\'s verdict does not follow from its net rate and the stated thresholds',
  );
  const verdictTotal = evidence.verdicts.FARM + evidence.verdicts.WATCH + evidence.verdicts.SKIP;
  check('verdict counts add up', verdictTotal === rows.length, `verdicts sum to ${verdictTotal} of ${rows.length} rows`);

  const ledger = radar.ledger;
  check('ledger covers the snapshot', ledger.length === snapshot.protocols.length, `the ledger holds ${ledger.length} rows of ${snapshot.protocols.length} protocols`);
  check(
    'ledger rows are unique and known',
    new Set(ledger.map((e) => e.slug)).size === ledger.length && ledger.every((e) => known.has(e.slug)),
    'a ledger row repeats a slug or names a protocol the snapshot does not list',
  );
  const ledgerTotal = Object.values(radar.ledger_counts.counts).reduce((a, b) => a + b, 0);
  check('ledger counts add up', ledgerTotal === ledger.length, `ledger counts sum to ${ledgerTotal} of ${ledger.length} rows`);
  check(
    'ledger accounts for ranked and live rows',
    radar.ledger_counts.ranked_count === rows.length && radar.ledger_counts.ranked_count + radar.ledger_counts.live_count + radar.ledger_counts.excluded_count === ledger.length,
    'ranked, live and excluded counts do not rebuild the ledger',
  );

  const dashBytes = dashFiles.reduce((sum, f) => sum + statSync(f.full).size, 0);
  check('dashboard source inside the dossier text cap', dashBytes <= 65_536, `${dashBytes} bytes of dashboard source, the dossier text holds 65536`);
} finally {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) process.stderr.write(`not ok - ${failure}\n`);
  process.stderr.write(`smoke: ${passed.length} passed, ${failures.length} failed\n`);
  process.exit(1);
}
process.stdout.write(`smoke: all ${passed.length} checks passed (${passed.join(', ')})\n`);

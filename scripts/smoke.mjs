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
} finally {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) process.stderr.write(`not ok - ${failure}\n`);
  process.stderr.write(`smoke: ${passed.length} passed, ${failures.length} failed\n`);
  process.exit(1);
}
process.stdout.write(`smoke: all ${passed.length} checks passed (${passed.join(', ')})\n`);

# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/tayankinsey/token-radar-weqn/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/tayankinsey/token-radar-weqn/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's `token-radar-01` bounty. It reads the sealed
DefiLlama snapshot, ranks the protocols that record no token by an implied value
— the fitted launch value times the modelled token odds — and gives every ranked
protocol a concrete farm plan with costs and times. Protocols whose token already
trades are set aside in a separate live view with their market caps, never mixed
into the pre-token ranking.

## How the ranking works

- **Implied value (fitted, not assumed)**: `lib/value.ts` fits the *multiple* a
  protocol's token trades at — log10(market cap ÷ TVL) — on the 119 non-CEX
  protocols in the snapshot whose token already trades, with a Huber-robust
  loss (δ 1.345), a ridge penalty of 800 on every term but the intercept, and a
  category offset shrunk toward the global median by how few peers a category
  holds. The features are the standardised log10 TVL, the clamped seven-day TVL
  growth, the years the protocol has been tracked and whether that date is on
  record. That fit prices the launch. The board's implied value is the launch
  value times the token odds, so the ranking runs on expected value. One stated
  function scores every row; no protocol name is special-cased, and the dashboard
  rebuilds every row from the shipped coefficients and says so when its number
  disagrees with the board.
- **Held-out evidence**: every peer is re-priced by a model fitted without it.
  On this snapshot that reaches a rank correlation of **0.412** with a **89.7%**
  median error, against **306.5%** for ranking by TVL alone, and the printed
  band covers **79.8%** of held-out peers. Walk-forward — fit on the 60
  earliest-listed peers, scored on the 27 newest — the median miss is **×4.60**
  against ×5.00 for a flat multiple on the same split, with **74.1%** band
  coverage: newly listed tokens trade at multiples no older peer predicts well,
  and the panel says so next to the flat baseline. Growth and age are in the
  fit, but their held-out contribution is inside the noise, so they stay heavily
  shrunk; the page says that rather than claiming they carry the signal.
- **Value band and rank range**: the low and high ends of every row's band are
  the 10th and 90th percentiles of the held-out error (scaled by the odds), and
  the rank range is where the row lands when the peers are resampled and the
  model refitted.
- **Token odds**: `lib/odds.ts` fits an L2-regularised logistic model on all
  758 protocols, whose label is the snapshot's own record of whether a protocol
  has a token (54.9% do). Out of fold it reaches an AUC of **0.777** and a
  Brier score of **0.192**. The odds column is that estimate; the implied value
  is the launch value times the odds.
- **Watchlist first**: every protocol on the snapshot's watchlist is on the
  board. The dashboard can filter down to those rows alone.
- **Early radar**: every other rankable pre-token protocol the watchlist does
  not name — below the watchlist floor and above it — leaving out bridged,
  wrapped or staked products, exchange-prefixed names and versioned pools — the
  same exclusions the watchlist applies, so an early row records no token of its
  own. On this snapshot that is 158 further protocols, for a 198-row board.
- **Farm plans and economics**: seven steps per protocol derived from its
  category, chains, TVL and age — the qualifying action, the capital it takes,
  the gas, the holding time and a monthly review, never a hand-written list of
  names. Every row is costed with the same $1,000 position: the pro-rata claim
  if the token launches at its modelled value (a quarter of a launch credited to
  depositors), minus gas and the reader's own hours at $25 an hour. The verdict
  follows from the net rate against stated thresholds, and the detail view
  carries the capital that would be needed to reach the farming rate.
- **Ledger**: `lib/ledger.ts` gives every one of the 758 protocols a status —
  ranked on the watchlist, ranked by the early radar, already trading, or left
  out for a reason that is written down — and the dashboard shows all of them.

## Dashboard

Static HTML/CSS/JS with no framework and no network calls: a section navigation
(Overview, Radar, Watchlist, Live token set, Methodology, Compare), search,
category and verdict filters, one-click quick-filter chips (Top confidence,
Lower risk, Rising momentum, High implied value, Watchlist, RWA), a sort
selector (implied value, confidence, TVL, 7d momentum, risk first), a
watchlist-only switch, sortable columns, a three-step onboarding strip, tabs
for the pre-token board, the live-token view and the full ledger, a per-row
Quick insight popup (why it is ranked, main signal, main risk, confidence,
next farm action, with Save and Compare), a compare tray with CSV export and a
watchlist JSON export, an evidence strip that states the model's held-out
scores, a board-at-a-glance summary with a colored category chart and legend
computed from the scored rows, shareable filter state in the URL hash, and a
detail drawer per protocol — At a glance cards, a labeled score-breakdown bar
set, previous/next navigation and arrow-key support — showing the row's
arithmetic term by term and its farm plan.

## Run locally

Node 22 or later, standard library only:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

The grader mounts the sealed snapshot at `/input/snapshot.json` and reads
`/output/`; locally `MAKEFUN_OUTPUT_DIR` stands in for `/output`. A run writes
`board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json`, and
two runs write the same bytes.

## Model constants

The fit and the economics are stated in `MODEL` (`lib/model.ts`) and in the
dashboard, so a reader can recompute any row:

| Constant | Value | Role |
| --- | --- | --- |
| `ridge_lambda` | 800 | Ridge penalty on every fitted value term but the intercept |
| `huber_delta` | 1.345 | Robustness threshold; one wild peer cannot drag the fit |
| `category_shrinkage` | 16 | Pseudo-peers a category offset is shrunk by toward the global median |
| `growth_floor` / `growth_cap` | -60 / +120 | Clamp on the growth reading, in per cent |
| `maturity_days` | 1095 | Age at which the tracked-years term is fully earned |
| `unknown_age_days` | 365 | Age assumed when the snapshot records no listing date |
| `position_usd` | 1000 | The position every row's farm economics are costed with |
| `capture_rate` | 0.25 | Share of a launch's modelled value credited to depositors |
| `labor_rate_usd_per_hour` | 25 | The reader's own time, priced |
| `farm_threshold_usd_per_hour` | 10 | Net rate a row must clear to be FARM |
| `watch_threshold_usd_per_hour` | 0 | Net rate a row must clear to be WATCH |

## Output files

| File | What the grader reads from it |
| --- | --- |
| `board.json` | The ranked rows: rank, implied value, value band, token odds, farm economics and farm steps per protocol |
| `data.js` | The same board plus live-token rows, the evidence, the ledger and the insights summary, for the page |
| `dashboard/` | The static page: `index.html`, `app.css`, `app.js` |
| `screenshots/` | Board, detail and filtered captures of the page |
| `dossier.json` | Screenshots plus dashboard source, byte-for-byte from `vendor/makefun-board.ts` |

`node scripts/smoke.mjs --input <snapshot.json>` runs the entry twice locally
and asserts the gate shape: identical bytes, 100-4000 ranked rows covering the
watchlist, farm-step bounds, the size caps, and the v2 model itself — that every
row rebuilds from the shipped coefficients, that the bands and rank ranges hold,
that the verdicts follow from their thresholds, and that the ledger accounts for
every protocol in the snapshot.

## Development

The entry point is `main.ts`; the board and the farm-plan derivation live in
`lib/model.ts`, the value model in `lib/value.ts`, the token-odds model in
`lib/odds.ts`, the protocol ledger in `lib/ledger.ts`, board statistics in
`lib/insights.ts`, and the static page in `dashboard/`. The vendored
`vendor/makefun-board.ts` writes the dossier exactly as the gate recomputes it
and should be treated as read-only.

```sh
# Build the output the gate would grade, from a local copy of the snapshot.
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json

# Assert the gate shape locally: identical double run, board bounds,
# watchlist coverage, farm-step bounds, the model, and the size caps.
node scripts/smoke.mjs --input path/to/snapshot.json
```

When the dashboard changes, retake the four screenshots — the board, one
protocol's detail drawer with its score breakdown, a quick-filtered view and a
narrow (mobile-layout) view with a Quick insight open — into `screenshots/`, then
rebuild so `dossier.json` matches the new captures.
Before submitting, bundle the agent session transcripts from the repository
with the make.fun kit CLI and run its `check` command against the bundle:
the check verifies the transcript gate (presence, authorship share, run
record) locally, so a failing bundle is fixed before it costs a submission.

## Limitations

- Implied value is a fitted model over one snapshot, not a price prediction
  and not a prediction that a token will ever launch. Its held-out error is
  wide, which is why every row carries its band and rank range.
- "No token" means the snapshot's DefiLlama record carries no market cap,
  CoinGecko id or symbol; a protocol can still have a token that record misses.
- Farm steps are generic qualifying actions sized from the protocol's own
  category, chain, TVL and age. They are a starting plan, not financial advice,
  and the protocol's own pages govern what actually counts.

## License

MIT

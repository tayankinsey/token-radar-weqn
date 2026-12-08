# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/tayankinsey/token-radar-weqn/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/tayankinsey/token-radar-weqn/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's `token-radar-01` bounty. It reads the sealed
DefiLlama snapshot, ranks the protocols that record no token by an implied value
derived only from the snapshot's own figures, and gives every ranked protocol a
concrete farm plan with costs and times. Protocols whose token already trades
are set aside in a separate live view with their market caps, never mixed
into the pre-token ranking.

## How the ranking works

- **Implied value**: TVL scaled by a base multiple, adjusted by clamped
  seven-day TVL growth and by a maturity multiplier from how long the protocol
  has run with no token recorded. One stated function scores every row; no
  protocol name is special-cased, and the dashboard recomputes each row and
  shows when its number disagrees with the board.
- **Watchlist first**: every protocol on the snapshot's watchlist is on the
  board. The dashboard can filter down to those rows alone.
- **Early radar**: below the watchlist floor, pre-token protocols are added by
  TVL, leaving out bridged, wrapped or staked products, exchange-prefixed
  names and versioned pools — the same exclusions the watchlist applies, so an
  early row records no token of its own.
- **Farm plans**: seven steps per protocol derived from its category, chains,
  TVL and age — the qualifying action, the capital it takes, the gas, the
  holding time and a monthly review, never a hand-written list of names.

## Dashboard

Static HTML/CSS/JS with no framework and no network calls: search, category
filter, watchlist-only switch, sortable columns, a live-token view, a
board-at-a-glance summary computed from the scored rows, shareable filter
state in the URL hash, and a detail drawer per protocol — with previous/next
navigation and arrow-key support — showing the model's own inputs and its
farm plan.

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

The ranking is one function with eight constants (`MODEL` in `lib/model.ts`),
stated in the dashboard so a reader can recompute any row:

| Constant | Value | Role |
| --- | --- | --- |
| `base_multiple` | 0.25 | Fraction of TVL the implied value starts from |
| `growth_weight` | 0.5 | How strongly seven-day TVL growth moves the estimate |
| `growth_floor` / `growth_cap` | -60 / +120 | Clamp on the growth reading, in per cent |
| `maturity_floor` / `maturity_range` | 0.6 / 0.4 | Multiplier floor and span as a protocol ages |
| `maturity_days` | 1095 | Age at which the maturity span is fully earned |
| `unknown_age_days` | 365 | Age assumed when the snapshot records no listing date |

## Output files

| File | What the grader reads from it |
| --- | --- |
| `board.json` | The ranked rows: rank, implied value and farm steps per protocol |
| `data.js` | The same board plus live-token rows and the insights summary, for the page |
| `dashboard/` | The static page: `index.html`, `app.css`, `app.js` |
| `screenshots/` | Board, detail and filtered captures of the page |
| `dossier.json` | Screenshots plus dashboard source, byte-for-byte from `vendor/makefun-board.ts` |

`node scripts/smoke.mjs --input <snapshot.json>` runs the entry twice locally
and asserts the gate shape: identical bytes, 100-4000 ranked rows covering the
watchlist, farm-step bounds, and caps on the dossier and screenshots.

## Development

The entry point is `main.ts`; the scoring model and its farm-plan derivation
live in `lib/model.ts`, board statistics in `lib/insights.ts`, and the static
page in `dashboard/`. The vendored `vendor/makefun-board.ts` writes the
dossier exactly as the gate recomputes it and should be treated as read-only.

```sh
# Build the output the gate would grade, from a local copy of the snapshot.
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json

# Assert the gate shape locally: identical double run, board bounds,
# watchlist coverage, farm-step bounds, and the size caps.
node scripts/smoke.mjs --input path/to/snapshot.json
```

When the dashboard changes, retake the three screenshots at 1440x900 — the
board, one protocol's detail drawer and a filtered view — into
`screenshots/`, then rebuild so `dossier.json` matches the new captures.
Before submitting, bundle the agent session transcripts from the repository
with the make.fun kit CLI and run its `check` command against the bundle:
the check verifies the transcript gate (presence, authorship share, run
record) locally, so a failing bundle is fixed before it costs a submission.

## Limitations

- Implied value is a stated model over one snapshot, not a price prediction
  and not a prediction that a token will ever launch.
- "No token" means the snapshot's DefiLlama record carries no market cap,
  CoinGecko id or symbol; a protocol can still have a token that record misses.
- Farm steps are generic qualifying actions sized from the protocol's own
  category, chain, TVL and age. They are a starting plan, not financial advice,
  and the protocol's own pages govern what actually counts.

## License

MIT

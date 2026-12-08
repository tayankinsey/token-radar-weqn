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
- **Farm plans**: six steps per protocol derived from its category, chains,
  TVL and age — the qualifying action, the capital it takes, the gas and the
  holding time, never a hand-written list of names.

## Dashboard

Static HTML/CSS/JS with no framework and no network calls: search, category
filter, watchlist-only switch, sortable columns, a live-token view, and a
detail drawer per protocol showing the model's own inputs and its farm plan.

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

## License

MIT

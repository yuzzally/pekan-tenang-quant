# Pekan Tenang Quant: five NYSE sessions, 13% gross cap, gamma-10 calm compounding

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/yuzzally/pekan-tenang-quant/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/yuzzally/pekan-tenang-quant/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A live US-equities paper-trading bot for predicted.gg, built for the
make.fun bounty **predicted-stocks-week-01**: race across five NYSE
sessions (23, 24, 28, 29 and 30 December 2026, with an early close on
the 24th) and rank by annualized MPPM with gamma = 10, where only
beating cash par pays.

## Why calm wins here

Gamma = 10 taxes variance brutally: the score carries a steep
`(gamma / 2) * sigma^2` penalty, so a lottery swing that doubles one
day and halves the next finishes far below a boring week of small
green days. Pekan Tenang Quant ("calm week quant") is built around
that math:

- **Tiny footprint**: gross exposure capped at 13% of equity, any
  single name at 5%, entries in 1.3% tranches. A bad day is a rounding
  error, not a drawdown event.
- **Liquid basket only**: SPY, QQQ, AAPL, MSFT, NVDA, filtered live
  against `GET /v1/instruments` so an unsupported symbol is dropped,
  never forced.
- **Trend agreement**: EMA 9 above EMA 21, price above EMA 21 and
  above the session open, no entry after a 1.2% one-hour run or on a
  name with a 3.5% intraday range. No chasing, no knife-catching.
- **Exits before entries**: per-symbol stop at -1.1% versus average
  cost, profit-lock trim of half at +1.6%, and a portfolio halt that
  flattens everything if the week drawdown reaches -0.7%.
- **Flat every night**: no first-five-minutes trading, no new entries
  in the last 45 minutes, full flatten starting 12 minutes before
  each session close (13:00 New York on 24 December, 16:00 on the
  other four days). Overnight gaps cannot hurt a flat book.
- **Fill floor without gambling**: small tranches across five names
  and five sessions naturally clear the 10-fill gate with tagged
  orders, instead of one big bet.

## How it runs

The sandbox entrypoint `main.ts` (Node 22, no network, no secrets)
validates `PREDICTED.json` and copies it byte-identical to
`/output/PREDICTED.json`. The live bot runs on the entrant's own
machine:

```bash
cd node
CT_API_KEY=... RACE_COMMIT8=<submitted commit first 8 hex> \
SESSION_OPEN_ISO=2026-12-24T14:30:00Z SESSION_CLOSE_ISO=2026-12-24T18:00:00Z \
node bot.mjs
```

Every race order is tagged `client_order_id = mf1.<commit8>.<n>` with
a counter persisted to `race-state.json` before each send, so a
restart can never reuse a tag. Quotes come from Yahoo's 5-minute chart
with a Stooq daily fallback, because predicted.gg serves no quotes;
account and position state come from `GET /v1/account` and
`GET /v1/positions`. `DRY_RUN=1` prints intended orders without
sending them, `FLATTEN=1` forces an immediate flatten, and
`LOOP_SEC=300` repeats passes inside a session.

The bind is placed by `node/bind.mjs`: one far-below-touch resting
BTC-USD limit buy at $1 carrying the deterministic
`mf1:<base32>` nonce, writing the signed receipt to `PREDICTED.json`
at the repo root. It never fills, keeping stock-only purity intact.

## Rules honoured

Fresh predicted.gg agent created after the competition opened, custom
logical display name and avatar kept through the deadline, stock fills
only, at least 10 window fills, at least 80% of accepted orders
tagged, no keys or secrets in the repo, MIT license.

Built for [make.fun](https://make.fun/c/predicted-stocks-week-01)
(referral code `fsk7668w`).

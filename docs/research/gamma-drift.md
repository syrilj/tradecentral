# Net gamma drift at the walls

`/gamma` panel 02, `GET /api/gamma/drift`, engine `daily_plays/gamma_drift.py`.

## The rule

At the put wall or the call wall:

| What builds in the wall zone | Net gamma drift | Read |
| --- | --- | --- |
| Calls | positive | `hold`: hedging dampens the test |
| Puts | negative | `fail`: hedging extends the move |
| Neither side, or both evenly | flat | `undecided`. The standing book decides the lean (below). |
| Spot is already through the wall | — | `broken` |

When the read is undecided, the tie-breaker is the standing open-interest book's net gamma, repriced with spot at the wall. Positive leans hold and negative leans break. The screen shows it as its own labelled input. It is not folded into the drift.

## How it is measured

- **Build from volume.** Open interest settles once a day, so it cannot show an intraday build. Each live chain snapshot carries the session's cumulative volume per contract. The difference between two snapshots is what traded in between.
- **Pricing.** That volume is priced as `Δvolume · multiplier · Γ(spot) · spot² · 0.01`, with calls positive and puts negative (the desk display convention).
- **Opening lump.** The first snapshot of a session holds all volume since the open in one lump, marked `opening`.
- **Walls.** The walls are `call_resistance` and `put_wall` from `gamma_resistance` on the session's first snapshot, fixed for the day.
- **Wall zone.** The zone is the wall ± 0.5% of spot.
- **Window.** The trailing window is 30 minutes. The opening lump counts only until a later sample exists.
- **Thresholds.** A side is called when net zone flow is at least 2% of the zone's standing OI dollar-gamma (`build_share`). Under 3% total activity reads as a quiet tape.
- **Feed.** Live LSE chain first, with OI joined by exact OCC from the dated snapshot. Otherwise a delayed Yahoo chain, about 15 minutes behind, which the screen labels `DELAYED`.
- **Sampling.** At most one sample every 12 seconds per (symbol, window). Sessions live in memory and reset when the exchange date changes.
- **Engine cost.** About 130 ms per sample on a 3,600-contract chain. The provider round trip dominates.

## Evidence

**Untested.** No study we could find tests this rule directly. The mechanism behind it is supported. Treat the verdict as a heuristic until it is backtested against stored samples.

- **Baltussen, Da, Lammers, Martens (2021),** "Hedging demand and market intraday momentum", *JFE* 142(1). Gamma-hedging demand drives intraday momentum into the close. Supports the idea that the negative side amplifies.
- **Barbon & Buraschi,** "Gamma Fragility" (working paper). Negative aggregate dealer gamma brings momentum and larger crashes. Positive gamma brings intraday reversal. The effect is stronger in illiquid names.
- **Ni, Pearson, Poteshman, White (2021),** "Does Option Trading Have a Pervasive Impact on Underlying Stock Prices?", *RFS* 34(4). Hedge rebalancing affects volatility outside expiration weeks.
- **Anderegg, Ulmann, Sornette (2022),** *JIMF* 124. Spot volatility rises with market-maker short gamma (FX).
- **Ni, Pearson, Poteshman (2005),** *JFE* 78(1), and **Avellaneda & Lipkin (2003),** *Quantitative Finance* 3(6). Pinning needs large OI held by market makers who are long gamma. Who holds the options matters, not only whether they are calls or puts.
- **Golez & Jackwerth (2012),** *JFE* 106(3). S&P 500 futures anti-pin before index-option expiration. This is a caution against a strictly symmetric rule.
- **Dim, Eraker, Vilkov (2024),** SSRN 4692190. 0DTE OI gamma does not appear to amplify index volatility. Index-level effects may be small.
- **SpotGamma** (Call Wall, Put Wall, HIRO) is the closest practitioner analogue: a flow-based confirmation at OI walls. It has no independent validation.

## Caveats

- Volume cannot tell an opening trade from a closing one. Call volume at a wall can be a call position closing out.
- Unsigned volume does not say who is long. The call+/put− sign is a display convention, not dealer inventory. Cboe reports 0DTE customer flow as close to balanced.
- The delayed feed lags the tape by about 15 minutes.
- The opening lump is priced at the first sample's spot, not at each trade's spot.
- The call-wall half of the rule is a symmetric extension of the put-wall rule. The evidence for it is weaker.

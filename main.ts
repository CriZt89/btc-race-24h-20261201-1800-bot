// Trend-rider for cbBTC/USDC, agent-fun/bars-replay/v1.
//
// Idea (written from the RULES + the dev-window data, no baseline read):
// the dev window rises +2.87% over 24h with 1-min noise of ~7 bps, and a
// full round trip costs ~26 bps, so the only trades worth taking are slow,
// confirmed rides on a real move — never 1-minute signals. (v1 tried
// EMA-12/48 crosses: 32 trades, 18.75% win rate, -$35.09. The fast exits
// whipsawed on noise while the market rose underneath them.)
//   * Enter only when the trailing 120-bar (2h) return clears +0.5%: a
//     sustained rise, not a one-minute spike. That also skips the window's
//     opening dip instead of buying into it.
//   * Exit only on a 2.0% trailing stop below the highest close since entry.
//     150 bps triggers on this window's noise, 200 bps does not, and 200 bps
//     caps what any single ride can lose. No moving-average exit: on this
//     window a price-vs-SMA exit fires on oscillation and churns 8-12 trades
//     to a loss.
//   * After a stop-out, re-entry needs a stronger confirmation (120-bar
//     return > +1.0%) plus a 60-bar cooldown, so a downtrend's dead-cat
//     bounces cannot churn the account. (On a time-reversed dev window — a
//     crude falling-market probe — that cut the loss from -$43 to -$18.)
//   * Full size (100% of cash) on entry, one position at a time, long only.
//   * No new entries in the last 60 scored bars: a late entry pays a full
//     round trip for almost no runway.
//   * max_slippage_bps 300: the largest 1-min move in the dev window is
//     ~52 bps, so 300 bps never binds on a normal gap yet still guards
//     against a pathological open.
// Everything is a pure function of the bars seen: no clock, no environment,
// no randomness, so the two graded executions agree byte for byte.

import { runBars } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const PRICE_SCALE = 5; // USDC per cbBTC = close / 10^5 (from the kit manifest)
const LOOKBACK_BARS = 120; // 2h confirmation window
const ENTER_RETURN = 0.005; // +0.5% over 120 bars to enter first time
const REENTER_RETURN = 0.01; // +1.0% over 120 bars to re-enter after a stop-out
const TRAIL_BPS = 200; // 2.0% trailing stop below the high-water close
const COOLDOWN_BARS = 60; // bars to wait after a stop-out before re-entering
const NO_ENTRY_AFTER_BAR = 1380; // of 1,440 scored bars
const MAX_SLIPPAGE_BPS = 300;

const closes: number[] = [];
let scoredBars = 0;
let cooldownLeft = 0;
let stoppedOut = false;
let highWater = 0;

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    scoredBars += 1;
    if (cooldownLeft > 0) cooldownLeft -= 1;

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c) / 10 ** PRICE_SCALE;
    closes.push(close);

    const pos = state.positions.get(SYMBOL);
    const holding = pos !== undefined && pos.qty > 0n;

    if (holding) {
      if (close > highWater) highWater = close;
      if (close < highWater * (1 - TRAIL_BPS / 10000)) {
        cooldownLeft = COOLDOWN_BARS;
        stoppedOut = true;
        highWater = 0;
        return [{ side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Flat: look for a confirmed 2-hour rise.
    if (scoredBars < LOOKBACK_BARS) return [];
    if (scoredBars > NO_ENTRY_AFTER_BAR) return [];
    if (cooldownLeft > 0) return [];
    if (state.cash <= 0n) return [];
    const n = closes.length;
    const ret120 = closes[n - 1] / closes[n - 1 - LOOKBACK_BARS] - 1;
    const threshold = stoppedOut ? REENTER_RETURN : ENTER_RETURN;
    if (ret120 > threshold) {
      highWater = close;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});

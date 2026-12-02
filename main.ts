// Core plus depth-gated scalp lots: cbBTC against USDC on 1-minute bars, long only.
// A 650 USDC core rides the window drift and is never sold by this bot; the
// harness flattens everything at the end of the window. Scalp lots of 110 USDC
// (at most 3 open at once) enter on a dip or a momentum break, only when the
// close sits above its 120-bar average and closing depth is rising, and leave
// on recovery / take-profit, a stop, a trailing give-back, or after 45 bars.
// Lots are tracked from fills, never from intentions, so a rejected order
// never opens a phantom lot. The bot is deterministic: same bars in, same
// orders out. No clock, no randomness, no network, no files, no environment.

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const CORE_NOTIONAL = 650_000_000n;
const LOT_NOTIONAL = 110_000_000n;
const MAX_LOTS = 3;
const SMA_LEN = 120;
const LOOKBACK = 20;
const DIP_BPS = 25n;
const TAKE_BPS = 120n;
const STOP_BPS = 35n;
const TRAIL_BPS = 40n;
const MAX_AGE = 45;
const MAX_SLIP_BPS = 200;
const MIN_NOTIONAL = 100_000_000n;
const BPS = 10_000n;

type LotKind = "dip" | "mom";

interface Lot {
  id: number;
  kind: LotKind;
  qty: bigint;
  entry: bigint;
  peak: bigint;
  bornSeq: number;
  selling: boolean;
}

// Bar history, kept in step so closes[i], highs[i] and depths[i] are one bar.
const closes: bigint[] = [];
const highs: bigint[] = [];
const depths: bigint[] = [];
const lots: Lot[] = [];
// Buy client id -> what kind of lot its fill must open. Sell client id -> lot id.
const pendingBuys = new Map<string, LotKind | "core">();
const pendingSells = new Map<string, number>();
let nextLotId = 1;
let nextBuyNo = 1;
let coreQty = 0n;
let corePending = false;
let firstTradableSeq = -1;

function sumLast(xs: bigint[], n: number): bigint {
  let total = 0n;
  for (let i = xs.length - n; i < xs.length; i++) total += xs[i]!;
  return total;
}

function maxLast(xs: bigint[], n: number, skipLast: number): bigint {
  let best = 0n;
  const end = xs.length - skipLast;
  for (let i = end - n; i < end; i++) {
    if (xs[i]! > best) best = xs[i]!;
  }
  return best;
}

// Fold this batch's fills into the lot book. A buy fill opens the core or a
// new scalp lot; a sell fill closes its lot; a rejection just frees the lot
// to be sold again (or the core to be bought again) on a later bar.
function applyFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL) continue;
    if (fill.side === "buy") {
      const kind = pendingBuys.get(fill.client_id);
      pendingBuys.delete(fill.client_id);
      if (fill.status !== "filled" || kind === undefined) {
        if (kind === "core") corePending = false;
        continue;
      }
      if (kind === "core") {
        coreQty = BigInt(fill.qty);
        corePending = false;
      } else {
        lots.push({
          id: nextLotId++,
          kind,
          qty: BigInt(fill.qty),
          entry: BigInt(fill.price),
          peak: BigInt(fill.price),
          bornSeq: batch.seq,
          selling: false,
        });
      }
    } else {
      const lotId = pendingSells.get(fill.client_id);
      pendingSells.delete(fill.client_id);
      if (lotId === undefined) continue;
      const lot = lots.find((l) => l.id === lotId);
      if (lot === undefined) continue;
      if (fill.status === "filled") {
        lots.splice(lots.indexOf(lot), 1);
      } else {
        lot.selling = false;
      }
    }
  }
}

async function onBatch(state: BarsState, batch: Batch): Promise<OrderInput[]> {
  applyFills(batch);
  const orders: OrderInput[] = [];
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return orders;
  const close = BigInt(bar.c);
  const high = BigInt(bar.h);
  const depth = BigInt(bar.c_depth[0]!);
  closes.push(close);
  highs.push(high);
  depths.push(depth);
  if (!state.warmingUp && firstTradableSeq < 0) firstTradableSeq = batch.seq;

  for (const lot of lots) {
    if (close > lot.peak) lot.peak = close;
  }
  const high20 = closes.length >= LOOKBACK ? maxLast(highs, LOOKBACK, 0) : 0n;

  // Exits, oldest lot first. One sell per lot per bar; a lot already waiting
  // on a sell fill is left alone until that fill is reported.
  for (const lot of [...lots]) {
    if (lot.selling) continue;
    const age = batch.seq - lot.bornSeq;
    const stopPrice = (lot.entry * (BPS - STOP_BPS)) / BPS;
    const trailPrice = (lot.peak * (BPS - TRAIL_BPS)) / BPS;
    let exit = false;
    if (age >= MAX_AGE) exit = true;
    else if (close <= stopPrice) exit = true;
    else if (close <= trailPrice) exit = true;
    else if (lot.kind === "dip" && high20 > 0n && close * 1000n >= high20 * 999n) exit = true;
    else if (lot.kind === "mom" && close >= (lot.entry * (BPS + TAKE_BPS)) / BPS) exit = true;
    if (!exit) continue;
    // A sell below the minimum notional is only allowed when it empties the
    // whole position; a scalp lot never does while the core is held, so wait.
    if (state.value(SYMBOL, lot.qty, close) < MIN_NOTIONAL) continue;
    const cid = `s${lot.id}-${batch.seq}`;
    pendingSells.set(cid, lot.id);
    lot.selling = true;
    orders.push({ side: "sell", client_id: cid, symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIP_BPS });
  }

  // Core: a single 650 USDC buy on the first tradable batch, never sold by
  // the bot. Retried on the next two batches if the first attempt is rejected.
  let spent = 0n;
  if (!state.warmingUp && coreQty === 0n && !corePending && batch.seq <= firstTradableSeq + 2) {
    corePending = true;
    const coreCid = `core${batch.seq}`;
    pendingBuys.set(coreCid, "core");
    spent += CORE_NOTIONAL;
    orders.push({ side: "buy", client_id: coreCid, symbol: SYMBOL, notional_quote_units: CORE_NOTIONAL, max_slippage_bps: MAX_SLIP_BPS });
  }

  // Scalp entries: at most one new lot per bar, and only once 120 closes of
  // history exist. Both kinds of entry need the same gate: the close above
  // its 120-bar average and closing depth higher than the previous bar's.
  if (!state.warmingUp && closes.length >= SMA_LEN && lots.length < MAX_LOTS) {
    const aboveAverage = close * BigInt(SMA_LEN) > sumLast(closes, SMA_LEN);
    const depthRising = depths.length >= 2 && depths[depths.length - 1]! > depths[depths.length - 2]!;
    if (aboveAverage && depthRising) {
      const highNow = maxLast(highs, LOOKBACK, 0);
      const highBefore = maxLast(highs, LOOKBACK, 1);
      let kind: LotKind | null = null;
      if (close * BPS <= highNow * (BPS - DIP_BPS)) kind = "dip";
      else if (close > highBefore) kind = "mom";
      if (kind !== null && state.cash - spent >= LOT_NOTIONAL) {
        const cid = `b${nextBuyNo++}`;
        pendingBuys.set(cid, kind);
        spent += LOT_NOTIONAL;
        orders.push({ side: "buy", client_id: cid, symbol: SYMBOL, notional_quote_units: LOT_NOTIONAL, max_slippage_bps: MAX_SLIP_BPS });
      }
    }
  }

  return orders;
}

await runBars({ onBatch });

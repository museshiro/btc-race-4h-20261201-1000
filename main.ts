import { runBars } from './vendor/makefun-bars.ts';

// ---------- Strategy constants ----------
const SYMBOL = 'CBBTC';
const CORE_NOTIONAL = 650_000_000n; // 650 USDC core buy, never sold
const LOT_NOTIONAL = 110_000_000n;  // 110 USDC per scalp lot
const MIN_NOTIONAL = 100_000_000n;  // 100 USDC exchange minimum
const MAX_LOTS = 3;
const DIP_BPS = 25;                 // dip: close >= 25 bps below 20-bar high
const SMA_BARS = 120;
const LOOKBACK_BARS = 20;
const TP_MOM_BPS = 120;             // momentum take-profit +1.20%
const SL_BPS = 35;                  // stop-loss -0.35%
const TRAIL_BPS = 40;               // trailing give-back from lot peak
const MAX_AGE_BARS = 45;            // hard age limit
const MAX_SLIPPAGE_BPS = 100;
const MAX_ORDERS_PER_REPLY = 16;
const CORE_CLIENT_ID = 'core_0';
const DEFAULT_PRICE_SCALE = 6;

type LotKind = 'dip' | 'mom';

interface Lot {
  clientId: string;
  qty: string;         // base units (u64 string) from fill
  entry: number;       // fill price as float
  peak: number;        // max close since lot creation
  age: number;         // bar-close count since lot creation
  kind: LotKind;
  pendingSellClientId: string | null;
}

// Per-batch bar history for CBBTC
const closes: number[] = [];
const highs: number[] = [];
const lows: number[] = [];
const cDepths: bigint[] = [];

// Core position quantity (never sold by bot)
let coreQty = 0n;
let coreOrdered = false;

// Lot bookkeeping
const activeLots: Lot[] = [];
const pendingBuys = new Map<string, LotKind | 'core'>();
const pendingSells = new Map<string, Lot>();

let clientSeq = 1;
function newClientId(prefix: string): string {
  const id = prefix + '_' + clientSeq.toString();
  clientSeq += 1;
  return id;
}

// Convert a u64 price/qty (string | bigint) on the given scale to a float.
function toFloat(v: string | bigint | number, scale: number): number {
  let bi: bigint;
  if (typeof v === 'bigint') bi = v;
  else if (typeof v === 'number') bi = BigInt(Math.trunc(v));
  else bi = BigInt(v);
  const s = 10n ** BigInt(scale);
  const whole = bi / s;
  const frac = bi % s;
  return Number(whole) + Number(frac) / Number(s);
}

// Extract CBBTC's price_scale from hello metadata (defensive against shape).
function getPriceScale(hello: any): number {
  const symbols = hello?.symbols;
  if (!symbols) return DEFAULT_PRICE_SCALE;
  try {
    if (Array.isArray(symbols)) {
      for (const s of symbols) {
        if (s && (s.symbol === SYMBOL || s.id === SYMBOL) && typeof s.price_scale === 'number') {
          return s.price_scale;
        }
      }
      for (const s of symbols) {
        if (s && typeof s.price_scale === 'number') return s.price_scale;
      }
      return DEFAULT_PRICE_SCALE;
    }
    if (typeof symbols.get === 'function') {
      const direct = symbols.get(SYMBOL);
      if (direct && typeof direct.price_scale === 'number') return direct.price_scale;
      for (const s of symbols.values()) {
        if (s && typeof s.price_scale === 'number') return s.price_scale;
      }
      return DEFAULT_PRICE_SCALE;
    }
    if (typeof symbols === 'object') {
      const direct = symbols[SYMBOL];
      if (direct && typeof direct.price_scale === 'number') return direct.price_scale;
      for (const k in symbols) {
        const s = symbols[k];
        if (s && typeof s.price_scale === 'number') return s.price_scale;
      }
    }
  } catch {
    // fall through to default
  }
  return DEFAULT_PRICE_SCALE;
}

function mean(arr: number[]): number {
  let sum = 0;
  for (let i = 0; i < arr.length; i += 1) sum += arr[i];
  return sum / arr.length;
}

function maxOf(arr: number[]): number {
  let m = -Infinity;
  for (let i = 0; i < arr.length; i += 1) {
    if (arr[i] > m) m = arr[i];
  }
  return m;
}

runBars({
  onBatch(state: any, batch: any): any[] {
    const orders: any[] = [];
    const priceScale = getPriceScale(state.hello);
    const warmingUp = !!state.warmingUp;

    // ---- 1. Locate this batch's CBBTC bar and append to history ----
    let bar: any = null;
    if (Array.isArray(batch?.bars)) {
      for (const b of batch.bars) {
        if (b && b.symbol === SYMBOL) { bar = b; break; }
      }
    }

    if (bar) {
      const closeF = toFloat(bar.c, priceScale);
      const highF = toFloat(bar.h, priceScale);
      const lowF = toFloat(bar.l, priceScale);
      closes.push(closeF);
      highs.push(highF);
      lows.push(lowF);
      const depth0 = Array.isArray(bar.c_depth) && bar.c_depth.length > 0
        ? BigInt(bar.c_depth[0])
        : 0n;
      cDepths.push(depth0);
    }

    const currentClose: number | null = bar ? closes[closes.length - 1] : null;

    // ---- 2. Age & peak update for existing lots (before processing fills,
    //         so freshly created lots are not aged this batch) ----
    if (currentClose !== null) {
      for (const lot of activeLots) {
        lot.age += 1;
        if (currentClose > lot.peak) lot.peak = currentClose;
      }
    }

    // ---- 3. Process fills reported for orders from previous batch ----
    if (Array.isArray(batch?.fills)) {
      for (const fill of batch.fills) {
        if (!fill || fill.symbol !== SYMBOL) continue;
        const cid = String(fill.client_id);
        const status = String(fill.status);

        if (pendingBuys.has(cid)) {
          const kind = pendingBuys.get(cid)!;
          if (status === 'filled') {
            pendingBuys.delete(cid);
            if (kind === 'core') {
              // Track core qty; core is never sold by the bot.
              coreQty = BigInt(fill.qty);
            } else {
              const entry = toFloat(fill.price, priceScale);
              activeLots.push({
                clientId: cid,
                qty: String(fill.qty),
                entry,
                peak: entry,
                age: 0,
                kind: kind as LotKind,
                pendingSellClientId: null,
              });
            }
          } else if (status === 'rejected') {
            pendingBuys.delete(cid);
            // No lot record on rejected buy; a rejected CORE buy is retried
            // on the next tradable batch (coreOrdered reset below).
            if (kind === 'core') coreOrdered = false;
          }
          continue;
        }

        if (pendingSells.has(cid)) {
          const lot = pendingSells.get(cid)!;
          if (status === 'filled') {
            pendingSells.delete(cid);
            // Lot permanently gone.
          } else if (status === 'rejected') {
            pendingSells.delete(cid);
            lot.pendingSellClientId = null;
            activeLots.push(lot);
          }
        }
      }
    }

    // ---- 4. During warm-up, no orders (harness would reject anyway) ----
    if (warmingUp) return orders;

    // ---- 5. Core buy on the first tradable batch (single shot; only when
    //         this batch carries a bar, else the buy would be rejected no_bar) ----
    if (!coreOrdered && bar !== null) {
      coreOrdered = true;
      pendingBuys.set(CORE_CLIENT_ID, 'core');
      orders.push({
        symbol: SYMBOL,
        side: 'buy',
        notional_quote_units: CORE_NOTIONAL,
        client_id: CORE_CLIENT_ID,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }

    // ---- 6. Exit evaluation per active lot ----
    if (currentClose !== null && highs.length >= LOOKBACK_BARS && activeLots.length > 0) {
      const lastClose = currentClose;
      const high20Incl = maxOf(highs.slice(-LOOKBACK_BARS));
      const stillActive: Lot[] = [];

      for (const lot of activeLots) {
        if (orders.length >= MAX_ORDERS_PER_REPLY) {
          stillActive.push(lot);
          continue;
        }

        let exit = false;

        // Kind-specific exits
        if (lot.kind === 'dip') {
          // DIP: recover to within ~10 bps of 20-bar high
          if (high20Incl > 0 && lastClose >= 0.999 * high20Incl) exit = true;
        } else {
          // MOM: take-profit at +TP_MOM_BPS
          if ((lastClose / lot.entry - 1) >= TP_MOM_BPS / 10000) exit = true;
        }

        // Common exits
        const pct = lastClose / lot.entry - 1;
        if (pct <= -SL_BPS / 10000) exit = true;                     // stop-loss
        if (lastClose <= lot.peak * (1 - TRAIL_BPS / 10000)) exit = true; // trailing
        if (lot.age >= MAX_AGE_BARS) exit = true;                    // time stop

        if (exit) {
          const sellId = newClientId('sell');
          lot.pendingSellClientId = sellId;
          pendingSells.set(sellId, lot);
          orders.push({
            symbol: SYMBOL,
            side: 'sell',
            qty: lot.qty,
            client_id: sellId,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        } else {
          stillActive.push(lot);
        }
      }

      activeLots.length = 0;
      for (const l of stillActive) activeLots.push(l);
    }

    // ---- 7. Entry evaluation (dip first, else momentum; at most one lot per batch) ----
    if (currentClose !== null && orders.length < MAX_ORDERS_PER_REPLY) {
      // Count committed positions: activeLots + pending lot buys (core excluded).
      // Pending sells are assumed to be closing (spec allows exit + entry same batch).
      let openCount = activeLots.length;
      for (const k of pendingBuys.values()) if (k !== 'core') openCount += 1;

      const haveSma = closes.length >= SMA_BARS;
      const haveLookback = highs.length >= LOOKBACK_BARS;
      const haveDepth = cDepths.length >= 2;
      const cashOk = typeof state.cash === 'bigint' && state.cash >= LOT_NOTIONAL;
      const depthUp = haveDepth && cDepths[cDepths.length - 1] > cDepths[cDepths.length - 2];

      if (openCount < MAX_LOTS && haveSma && haveLookback && depthUp && cashOk) {
        const lastClose = currentClose;
        const sma = mean(closes.slice(-SMA_BARS));
        const trendUp = lastClose > sma;

        if (trendUp) {
          // DIP signal: last close at least DIP_BPS below 20-bar high (including bar).
          const high20Incl = maxOf(highs.slice(-LOOKBACK_BARS));
          const dipSignal = high20Incl > 0 &&
            ((high20Incl - lastClose) / high20Incl) >= DIP_BPS / 10000;

          // MOM signal: last close above the max high of the previous 20 bars (excluding bar).
          let momSignal = false;
          if (highs.length >= LOOKBACK_BARS + 1) {
            const high20Excl = maxOf(highs.slice(-(LOOKBACK_BARS + 1), -1));
            momSignal = lastClose > high20Excl;
          }

          let kind: LotKind | null = null;
          if (dipSignal) kind = 'dip';
          else if (momSignal) kind = 'mom';

          if (kind !== null) {
            const buyId = newClientId('lot');
            pendingBuys.set(buyId, kind);
            orders.push({
              symbol: SYMBOL,
              side: 'buy',
              notional_quote_units: LOT_NOTIONAL,
              client_id: buyId,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
          }
        }
      }
    }

    // Hard cap per reply (should never actually trigger given the guards above).
    if (orders.length > MAX_ORDERS_PER_REPLY) {
      return orders.slice(0, MAX_ORDERS_PER_REPLY);
    }
    return orders;
  },
});

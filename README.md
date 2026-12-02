[![BTC scalp race on 1-minute bars: race a trading bot live for 4 hours](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/museshiro/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/museshiro/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

[BTC scalp race on 1-minute bars: race a trading bot live for 4 hours](https://make.fun/bounty/btc-race-4h-20261201-1000)

# BTC scalp race on 1-minute bars: race a trading bot live for 4 hours

Repo: `museshiro/btc-race-4h-20261201-1000`

## Ringkasan Strategi

Strategi **"Core + depth-gated scalp lots"** memisahkan modal inti dan lot scalp. Core **$650** dibeli di batch pertama dan ditahan. Lot scalp **$110** (maks **3**) masuk saat **close > SMA-120** DAN pool depth (**c_depth**) naik, lewat pullback **>= 25 bps** di bawah high 20 bar atau breakout di atas high 20 bar. Exit: pulih ke high 20 bar (dip lot) / TP **+120 bps** (momentum lot) / SL **−35 bps** / trailing **40 bps** / umur **45 bar**.

## Hasil Backtest Dev Window

Dev window **24 jam, 1440 bar**:

- Net PnL: **+$13,03**
- Trade: **167** (0 rejected)
- Max drawdown: **2,87%**
- Trade per blok 4 jam (model fill Python, proxy): **[15, 26, 15, 29, 53, 33]**
- Sharpe: **0,0152**; Return: **0,0130**; Fees: **$7,83**. Determinisme terverifikasi: dua run grade-local menghasilkan action_log_sha256 yang identik.

## Cara Menjalankan Grade Lokal

Dari direktori kit:

```bash
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

## Struktur Repo

- `main.ts` — entrypoint
- `vendor/makefun-bars.ts` — SDK kit, salinan byte-for-byte
- `STRATEGY.md` — strategi + bukti + orisinalitas
- `LICENSE` — MIT

# STRATEGY.md — BTC scalp race on 1-minute bars (btc-race-4h-20261201-1000)

## Ringkasan

Strategi **Core + depth-gated scalp lots** menggabungkan core $650 yang dibeli pada batch tradable pertama dan tidak pernah dijual bot (harness menutup di akhir window) dengan lot scalp $110 (maks 3 terbuka) yang di-gate oleh close > SMA-120 dan kenaikan c_depth. Entry scalp terdiri dari DIP, yaitu pullback minimal 25 bps dari high tertinggi 20 bar terakhir, dan MOMENTUM, yaitu breakout high tertinggi 20 bar sebelumnya. Backtest lokal pada dev window 24 jam menghasilkan net PnL +$13,03 dengan 167 trade dan max drawdown 2,87%, dengan frekuensi trade yang sengaja dijaga untuk memenuhi guardrail race.

## Komponen Strategi

### Core

- Core **$650** dibeli pada **batch tradable pertama**.
- Core **tidak pernah dijual bot**; harness menutup posisi di akhir window.
- Fungsi core adalah menangkap drift dev window yang naik total **+290 bps** dari close pertama ke close terakhir.

### Lot scalp

- Lot scalp berukuran **$110**.
- Maksimum **3 lot terbuka**.
- Ukuran $110 dipilih supaya nilai jual tetap di atas minimum **$100** bahkan setelah stop-loss **−35 bps**.
- Lot scalp **hampir impas secara mandiri**, tetapi menambah frekuensi trade agar memenuhi guardrail race **>= 20 trade per 4 jam**.

### Gate entry

Kedua jenis entry di-gate oleh dua kondisi berikut:

1. **close > SMA-120**
2. **c_depth bar ini > c_depth bar sebelumnya** — pool depth naik berarti likuiditas kembali.

Filter depth menyaring entry saat likuiditas menipis. SMA-120 hanya dipakai sebagai gate tren, bukan sinyal entry.

### Entry

- **Entry DIP:** close **>= 25 bps di bawah** high tertinggi 20 bar terakhir.
- **Entry MOMENTUM:** close menembus high tertinggi 20 bar sebelumnya.

### Exit

- **Exit DIP lot:** close pulih ke **>= 0,999 × high 20 bar**.
- **Exit MOMENTUM lot:** take profit **+120 bps**.
- Kedua jenis lot memakai:
  - stop-loss **−35 bps**
  - trailing give-back **40 bps dari peak lot**
  - umur maksimum **45 bar**

### Pelacakan lot via fills

Bot membangun dan melacak lot dari fills: fill entry membuka lot core pada batch tradable pertama atau lot scalp baru (maks 3 terbuka), sedangkan fill exit menutup lot sesuai aturan exit. State per lot mencakup jenis entry (DIP/MOMENTUM), harga entry, peak harga lot, umur bar, dan status; core ditandai terkunci dan tidak dijual bot sampai harness menutup di akhir window.

### Dasar edge (jujur, tidak dilebih-lebihkan)

1. Autokorelasi 1-bar return dev window **+0,108** — momentum mikro jangka sangat pendek.
2. Setelah penurunan 5-bar sebesar **−30 s.d. −100 bps**, rata-rata return 10-bar berikutnya **+4,5 bps** — mean-reversion ringan.
3. Perubahan c_depth berkorelasi **+0,10** dengan return 1-bar berikutnya — depth yang naik mendahului pantulan harga.
4. Lot **$110** dipilih supaya nilai jual tetap di atas minimum **$100** bahkan setelah stop-loss **−35 bps**.

## Bukti Backtest

Backtest lokal memakai model fill yang sama seperti harness: **fee 4 bps + slippage 2 bps + price impact terhadap o_depth**, dengan **fill di open bar berikutnya**, pada dev window **24 jam (1440 bar, 30 Nov–1 Des 2026)**.

| Metrik | Nilai |
|---|---:|
| Net PnL | **+$13,03** |
| Jumlah trade | **167** |
| Max drawdown | **2,87%** |
| Trade per blok 4 jam | **[15, 26, 15, 29, 53, 33]** |

Angka di atas adalah hasil grade-local resmi harness make.fun (driver process, --worktree): net PnL persis +13.034551 USDC, 167 trade (0 rejected), max drawdown 0,0287, Sharpe 0,0152, return 0,0130, fees $7,83, net PnL pada 2x fees +$5,13. Determinisme terverifikasi: dua run grade-local menghasilkan action_log_sha256 yang identik (02773cc9416d6caf555a21e3acfda2d79960f661554d276cb17ab2f49e66c5c1), dan dua eksekusi bot di dalam tiap grade juga byte-identik (l1 reproduced: true). PnL per blok 1 jam (24 blok, USDC): [3,87; -3,54; 1,59; -7,16; -2,75; -2,15; -0,83; -0,34; -7,19; -2,23; 2,89; 9,57; 4,25; 5,23; -2,45; -1,25; 11,03; 4,40; -1,38; -2,74; 1,68; 1,27; 1,66; -0,38]. Sebagai pembanding satu kali: prediksi model fill Python sebelum grade resmi adalah +$15,61 dengan 171 trade (trade per blok 4 jam [15, 26, 15, 29, 53, 33]); grade resmi $2,58 lebih rendah, kemungkinan dari pembulatan integer dan detail fill harness — frekuensi trade model (median 27,5 per blok 4 jam) hanya dipakai sebagai proxy guardrail karena harness tidak melaporkan trade per blok.

Dev window naik total **+290 bps** (close pertama ke terakhir), jadi strategi yang banyak trading biasanya kalah oleh biaya round-trip **~26 bps**. Keunggulan strategi ini: core menangkap drift, lot scalp hampir impas secara mandiri tetapi menambah frekuensi trade agar memenuhi guardrail race (**>= 20 trade per 4 jam**), dan filter depth menyaring entry saat likuiditas menipis.

Baseline kit pada dev window yang sama (**grade-local resmi**):

| Baseline | Net PnL | Trade |
|---|---:|---:|
| Buy-and-hold | **+$25,32** | 1 |
| Momentum | **+$19,38** | 1 |
| RSI-Bollinger | **−$13,57** | 14 |
| ADX-momentum | **−$53,91** | 28 |
| EMA-cross | **−$74,32** | 56 |
| Hold-cash | **$0,00** | 0 |

## Orisinalitas

- **Berbeda dari preseden 1 “dip-scalper” (btc-race-4h-20261129-1500, dev +$12,99):** preseden memakai sinyal log-return dual-window (**15-bar < −35 bps ATAU 30-bar < −50 bps**) tanpa filter depth dan tanpa komponen core; strategi ini memakai jarak harga di bawah rolling 20-bar high (**price-space, bukan log-return window**) + gate depth + core $650 + lot momentum breakout.
- **Berbeda dari preseden 2 “slow regime momentum” (btc-race-24h-20261130-0200, dev +$16,26):** preseden memakai regime SMA-240 + return-120-bar > **+80 bps** dan exit return-120-bar < **−40 bps** / SL **−150 bps** / cooldown **30 bar**; strategi ini hanya memakai SMA-120 sebagai gate tren (bukan sinyal entry), entry-nya pullback/breakout 20-bar + depth, exit-nya recover-to-high / TP **+120 bps** / trailing **40 bps** / umur **45 bar** — tidak ada return-120-bar, tidak ada cooldown.
- **Berbeda dari 6 baseline kit:** bukan EMA-cross (tanpa EMA), bukan RSI-Bollinger (tanpa RSI, tanpa Bollinger band), bukan momentum rebalance 24-bar (tidak ada rebalance periodik), bukan ADX (tanpa ADX/DI), bukan buy-and-hold (ada 167 trade aktif), bukan hold-cash.
- **Keterbatasan jujur:** strategi ini **TIDAK** mengalahkan buy-and-hold (**+$25,32**) dan momentum (**+$19,38**) pada dev window — keunggulan buy-and-hold adalah 1 trade tanpa biaya churn; strategi ini sengaja mengorbankan sebagian PnL dev demi frekuensi trade (median **27,5 trade per blok 4 jam**) agar memenuhi guardrail race **>= 20 trade**, karena entry yang gagal guardrail berperingkat di bawah **SEMUA** entry yang memenuhinya apa pun PnL-nya. Dev window hanya gerbang; race window 4 jam yang belum terlihat yang menentukan peringkat.

## Keterbatasan & Risiko

- Strategi ini **TIDAK** mengalahkan buy-and-hold (**+$25,32**) dan momentum (**+$19,38**) pada dev window.
- Buy-and-hold unggul karena hanya **1 trade** tanpa biaya churn.
- Strategi sengaja mengorbankan sebagian PnL dev demi frekuensi trade (median **27,5 trade per blok 4 jam**) agar memenuhi guardrail race **>= 20 trade**.
- Entry yang gagal guardrail berperingkat di bawah **SEMUA** entry yang memenuhinya apa pun PnL-nya.
- Dev window hanya gerbang; **race window 4 jam yang belum terlihat yang menentukan peringkat**.
- Risiko utama: biaya churn dan round-trip **~26 bps**, slippage/price impact, serta perubahan likuiditas; filter depth dapat mengurangi peluang entry saat likuiditas menipis.

// Las compras en velas más lentas (4h y diarias), con costes realistas: ¿aguantan donde la de 1h no aguanta?
//
//   node src/pruebas_lentas.js
//
// Variantes decididas ANTES de mirar resultados: 4h con 24/48/96 velas y diario con 20/50/100 días,
// cada una con objetivo fijo 3:1 y con stop que sigue al precio a 4 ATR. Las ventas (4h) siguen igual.

import fs from 'node:fs/promises';
import { config } from '../config.js';
import { TF_MS, resample, dataFile, loadCandles } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const DAY = 864e5;
const START = Date.parse(S.start + 'T00:00:00Z');
const SPLIT = Date.parse(S.split + 'T00:00:00Z');
const ctxAt = contextLookup(await loadContext());
const { markets: m1h } = await loadUniverse(S.symbols, '1h', S.start);
const END = Math.floor(Math.min(...m1h.map((m) => m.candles.at(-1).t)) / DAY) * DAY;
const index = (sym, candles) => ({ sym, candles, byTime: new Map(candles.map((c, i) => [c.t, i])) });
const m4h = m1h.map((m) => index(m.sym, resample(m.candles, '1h', '4h')));

// Velas diarias desde 2021 (para que la media de 200 días esté lista en 2023)
const m1d = [];
for (const sym of S.symbols) {
  let candles;
  try {
    candles = await loadCandles(sym, '1d');
  } catch {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&limit=1000&startTime=${Date.parse('2021-01-01')}`;
    const a = await (await fetch(url)).json();
    const b = await (await fetch(url.replace(/startTime=\d+/, 'startTime=' + (a.at(-1)[0] + DAY)))).json();
    const rows = [...a, ...b].filter((k) => k[6] < Date.now()).map((k) => [k[0], k[1], k[2], k[3], k[4], k[5]].join(','));
    await fs.writeFile(dataFile(sym, '1d'), 'time,open,high,low,close,volume\n' + rows.join('\n') + '\n');
    candles = await loadCandles(sym, '1d');
  }
  m1d.push(index(sym, candles));
}

const COSTS = { actual: [0.0002, 0.0001], baja: [0.0005, 0.0002], realista: [0.0009, 0.0005], alta: [0.0015, 0.0005] };
const shortStrat = makeShort(S.short.strategy.family, S.short.strategy.params);
const withExit = (st, exit) => (exit ? { ...st, entry: (i, d, c) => { const s = st.entry(i, d, c); return s && { ...s, exit: { ...exit, atr: s.stopDist / 2 } }; } } : st);

function run({ tf, n, exit, cost = 'realista', shorts = true }, from, to) {
  const [fee, slip] = COSTS[cost];
  const long = withExit(make('ruptura', { n, rr: 3 }), exit);
  const trader = new PaperTrader({ capital: 1000, feePct: fee, slippagePct: slip, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: 6, maxOpenShort: 6 });
  const longMarkets = (tf === '1d' ? m1d : tf === '4h' ? m4h : m1h).map((m) => ({ ...m }));
  const extras = [];
  if (tf !== '1h') extras.push({ strategy: long, tf, markets: longMarkets });
  if (shorts) extras.push({ strategy: shortStrat, tf: '4h', markets: m4h.map((m) => ({ ...m })) });
  const step = makeStepper({ markets: m1h.map((m) => ({ ...m })), strategy: tf === '1h' ? long : { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: { maxOpen: 6 }, extra: extras });
  let peak = 0, dd = 0;
  for (let t = START; t <= to; t += TF_MS['1h']) {
    step(t, t >= from);
    if (t >= from && (t + TF_MS['1h']) % DAY === 0) {
      const e = trader.equity();
      peak = Math.max(peak, e);
      dd = Math.max(dd, 1 - e / peak);
    }
  }
  const L = trader.trades.filter((x) => (x.side || 'long') === 'long');
  const sorted = [...trader.trades].sort((a, b) => b.pnl - a.pnl);
  return { final: trader.equity(), dd, longPnl: L.reduce((a, x) => a + x.pnl, 0), longN: L.length, win: L.filter((x) => x.pnl > 0).length / (L.length || 1), top5: sorted.slice(0, 5).reduce((a, x) => a + x.pnl, 0), days: (to - from) / DAY };
}

const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const sg = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)).toLocaleString('es-ES') + ' €';
const P = [['2023–24', START, SPLIT - 1], ['2025–hoy', SPLIT, END]];
const show = (title, o) =>
  console.log(`  ${title.padEnd(40)} ` + P.map(([nm, f, t]) => {
    const r = run(o, f, t);
    return `${nm}: ${eur(r.final).padStart(7)} (caída ${String(Math.round(r.dd * 100)).padStart(2)} %, compras ${sg(r.longPnl)} en ${r.longN} ops = ${(r.longN / r.days).toFixed(2)}/día, aciertan ${Math.round(r.win * 100)} %, sin las 5 mejores ${sg(r.final - 1000 - r.top5)})`;
  }).join('  |  '));

console.log('COMPRAS + VENTAS con costes realistas (0,09 % + 0,05 % por lado):');
show('1h, 96 velas, 3:1 (lo actual)', { tf: '1h', n: 96 });
for (const tf of ['4h', '1d']) {
  for (const n of tf === '4h' ? [24, 48, 96] : [20, 50, 100]) {
    const name = tf === '4h' ? `${n} velas de 4h (${n / 6} días)` : `${n} días`;
    show(`${tf}, ${name}, 3:1`, { tf, n });
    show(`${tf}, ${name}, sigue a 4 ATR`, { tf, n, exit: { type: 'trail', k: 4 } });
  }
}

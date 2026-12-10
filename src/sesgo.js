// ¿Cuánto del resultado es por haber elegido las 12 criptos sabiendo lo que pasó?
// Reglas decididas ANTES de mirar resultados:
//  1. Lista "a ciegas": las 12 con más dinero negociado en Binance durante 2022 (lo que se sabía el 1 de enero de 2023).
//  2. 100 carteras al azar de 12 criptos (Bitcoin siempre dentro, hace falta para las ventas) de las 46 que tenemos:
//     ¿en qué puesto queda la lista de ahora?
//   node src/sesgo.js
import { config } from '../config.js';
import { TF_MS, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const DAY = 864e5, H = TF_MS['1h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const ctxAt = contextLookup(await loadContext());
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const { markets: ALL } = await loadUniverse([...new Set([...S.symbols, ...S.research])], '1h', S.start);
const bySym = Object.fromEntries(ALL.map((m) => [m.sym, m]));
const m4cache = Object.fromEntries(ALL.map((m) => [m.sym, resample(m.candles, '1h', '4h')]));

function run(symbols, [, from, to]) {
  const markets = symbols.map((s) => ({ ...bySym[s] }));
  const m4 = () => symbols.map((s) => idx(s, m4cache[s]));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });
  const end = Math.min(to, ...markets.map((m) => m.candles.at(-1).t));
  for (let t = D(S.start); t <= end; t += H) step(t, t >= from);
  return trader.equity();
}
const both = (l) => PERIODS.map((p) => run(l, p));

// 1. Las 12 más negociadas en 2022
const vol = {};
for (const s of Object.keys(bySym)) {
  const rows = await (await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${s}&interval=1d&limit=365&startTime=${D('2022-01-01')}&endTime=${D('2023-01-01') - 1}`)).json();
  vol[s] = rows.reduce((a, k) => a + +k[7], 0);
}
const blind = Object.keys(vol).sort((a, b) => vol[b] - vol[a]).slice(0, 12);
if (!blind.includes('BTCUSDT')) blind[11] = 'BTCUSDT';
const now = both(S.symbols), b = both(blind);
console.log('Las 12 de ahora:                 ' + now.map((v, k) => `${PERIODS[k][0]}: ${Math.round(v)} €`).join('   '));
console.log('Las 12 más negociadas en 2022:   ' + b.map((v, k) => `${PERIODS[k][0]}: ${Math.round(v)} €`).join('   '));
console.log('  (' + blind.map((s) => s.replace('USDT', '')).join(', ') + ')');

// 2. Carteras al azar
let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pool = Object.keys(bySym).filter((s) => s !== 'BTCUSDT');
const res = [];
for (let k = 0; k < 100; k++) {
  const l = [...pool].sort(() => rnd() - 0.5).slice(0, 11).concat('BTCUSDT');
  res.push(both(l));
}
for (const [k, [name]] of PERIODS.entries()) {
  const v = res.map((r) => r[k]).sort((a, b) => a - b);
  const pctl = (x) => Math.round((v.filter((y) => y < x).length / v.length) * 100);
  console.log(`\n${name}, 100 carteras al azar: peor ${Math.round(v[0])} € · mediana ${Math.round(v[50])} € · mejor ${Math.round(v[99])} € · ganan dinero ${v.filter((x) => x > 1000).length} de 100`);
  console.log(`  Las 12 de ahora ganan a ${pctl(now[k])} de cada 100 al azar; las 12 más negociadas en 2022, a ${pctl(b[k])}.`);
}

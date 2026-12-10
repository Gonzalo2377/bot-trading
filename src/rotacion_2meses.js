// La regla que propone el usuario: cada 2 meses se revisa la lista y se mantiene lo que va bien.
// Reglas decididas ANTES de mirar resultados:
//  - Se empieza con las 12 más negociadas de 2022 (sin trampas).
//  - Cada 2 meses: se quitan las monedas cuyas operaciones del bot PERDIERON dinero en los últimos N meses
//    y se sustituyen por las que más ganaron en esos meses entre las que no estaban. Bitcoin se queda siempre.
//  - N = 2, 4 y 6 meses. Se compara con no tocar nunca la lista inicial.
// Medido como la prueba de rotación: cada moneda con 1.000 € propios, sumando las 12 que haya cada mes.
//   node src/rotacion_2meses.js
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
const FROM = D('2023-01-01');
const ctxAt = contextLookup(await loadContext());
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const mkey = (t) => new Date(t).toISOString().slice(0, 7);
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const { markets: ALL } = await loadUniverse([...new Set([...S.symbols, ...S.research])], '1h', S.start);
const bySym = Object.fromEntries(ALL.map((m) => [m.sym, m]));
const END = Math.min(...ALL.map((m) => m.candles.at(-1).t));

const monthly = {};
for (const s of Object.keys(bySym)) {
  const markets = (s === 'BTCUSDT' ? [s] : [s, 'BTCUSDT']).map((x) => ({ ...bySym[x] }));
  const m4 = () => markets.map((m) => idx(m.sym, resample(m.candles, '1h', '4h')));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });
  for (let t = FROM; t <= END; t += H) step(t, true);
  monthly[s] = {};
  for (const x of trader.trades) if (x.sym === s) monthly[s][mkey(x.exitTime)] = (monthly[s][mkey(x.exitTime)] || 0) + x.pnl;
}
const months = []; for (let t = FROM; t < END; ) { months.push(mkey(t)); const d = new Date(t); t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); }
const coins = Object.keys(monthly);
const past = (s, k, n) => months.slice(Math.max(0, k - n), k).reduce((a, m) => a + (monthly[s][m] || 0), 0);
const START12 = ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'NEAR', 'DOT', 'TRX', 'ATOM'].map((x) => x + 'USDT'); // las 12 más negociadas de 2022
const eur = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)).toLocaleString('es-ES') + ' €';
const half = (m) => (m < '2025-01' ? '2023–24' : '2025–hoy');

console.log('Revisar la lista cada 2 meses (empieza con las 12 más negociadas de 2022; desde julio de 2023):');
for (const n of [0, 2, 4, 6]) {
  let list = [...START12];
  const tot = { '2023–24': 0, '2025–hoy': 0 };
  let changes = 0;
  months.forEach((m, k) => {
    if (k < 6) return;
    if (n && k % 2 === 0) {
      const losers = list.filter((s) => s !== 'BTCUSDT' && past(s, k, n) < 0);
      const keep = list.filter((s) => !losers.includes(s));
      const cand = coins.filter((s) => !keep.includes(s)).sort((a, b) => past(b, k, n) - past(a, k, n));
      list = keep.concat(cand.slice(0, 12 - keep.length));
      changes += losers.filter((s) => !list.includes(s)).length;
    }
    tot[half(m)] += list.reduce((a, s) => a + (monthly[s][m] || 0), 0);
  });
  const name = n ? `Quitar las que perdieron en ${n} meses` : 'No tocar nunca la lista';
  console.log(`  ${name.padEnd(40)} jul 2023–24: ${eur(tot['2023–24']).padStart(6)}   2025–hoy: ${eur(tot['2025–hoy']).padStart(6)}   (${changes} cambios)`);
}

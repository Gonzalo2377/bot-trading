// Afinar los ajustes de COMPRA y los GENERALES (huecos, riesgo, tamaño de vela), y comprobar si afinar sirve de algo.
// Reglas decididas ANTES de mirar resultados:
//  1. Cada ajuste por separado (los demás, como ahora).
//  2. Todos los de compra a la vez (108 combinaciones). La mejor se elige SOLO con 2022 + 2023–24 (media de las dos listas)
//     y se examina a ciegas en 2025–hoy. También se mide si ir bien antes predice ir bien después (1 = siempre, 0 = nada).
//  - Se cambia solo si a ciegas gana a los ajustes de ahora con las dos listas.
//   node src/regla_btc.js      (antes, para descargar las velas)
//   node src/afinar_compras.js
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { TF_MS, resample, loadCandles, dataFile } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const DAY = 864e5, H = TF_MS['1h'], H4 = TF_MS['4h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2022', D('2022-01-01'), D('2023-01-01')], ['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const LISTS = [['Las 12 de ahora', S.symbols], ['Las 12 más negociadas de 2022', ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'NEAR', 'DOT', 'TRX', 'ATOM'].map((x) => x + 'USDT')]];
const START = D('2021-09-01');

// Velas de 1 h desde septiembre de 2021 hasta ahora (se guardan en data/<moneda>_1hlargo.csv y se van completando)
async function longCandles(sym) {
  let have = [];
  try { have = await loadCandles(sym, '1hlargo'); } catch {}
  let from = have.length ? have.at(-1).t + H : START;
  while (from < Date.now() - H) {
    const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1h&limit=1000&startTime=${from}`);
    if (!res.ok) throw new Error(`${sym}: Binance responde ${res.status}`);
    const rows = await res.json();
    for (const k of rows) if (k[6] < Date.now()) have.push({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
    if (rows.length < 1000) break;
    from = rows.at(-1)[0] + H;
  }
  await fs.writeFile(dataFile(sym, '1hlargo'), 'time,open,high,low,close,volume\n' + have.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v].join(',')).join('\n') + '\n');
  return have;
}
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const C1 = {}, C4 = {};
for (const s of new Set(LISTS.flatMap(([, l]) => l))) { C1[s] = await longCandles(s); C4[s] = resample(C1[s], '1h', '4h'); }
const gaps = Object.entries(C1).filter(([, c]) => c[0].t > START + 7 * DAY || c.at(-1).t < Date.now() - DAY);
if (gaps.length) console.log('AVISO, datos incompletos: ' + gaps.map(([s]) => s).join(', '));

const ctxAt = contextLookup(await loadContext());

Object.assign(TF_MS, { '2h': 2 * H, '6h': 6 * H, '8h': 8 * H, '12h': 12 * H });
const NOW = { n: 96, rr: 3, stopAtr: 2, media: 200, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort, riskPct: S.riskPct, diario: config.dailyLossLimitPct, tf: '4h' };
const CT = { '4h': C4 };
const candlesTf = (tf, s) => ((CT[tf] ||= {})[s] ||= resample(C1[s], '1h', tf));
function run(symbols, o, [, from, to]) {
  const k = H4 / TF_MS[o.tf]; // con otras velas se mantienen los mismos días
  const long = make('ruptura', { n: Math.round(o.n * k), rr: o.rr, stopAtr: o.stopAtr, media: o.media });
  const short = makeShort('debil_vs_btc', { ...S.short.strategy.params, win: Math.round(168 * k), low: Math.round(24 * k) });
  const markets = symbols.map((s) => idx(s, C1[s]));
  const m = () => symbols.map((s) => idx(s, candlesTf(o.tf, s)));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: o.riskPct, dailyLossLimitPct: o.diario, killSwitchPct: 1, strategy: long, maxOpen: o.maxOpen, maxOpenShort: o.maxOpenShort });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: { ...S.rules, maxOpen: o.maxOpen, maxOpenShort: o.maxOpenShort }, extra: [{ strategy: long, tf: o.tf, markets: m() }, { strategy: short, tf: o.tf, markets: m() }] });
  const end = Math.min(to - H, ...markets.map((x) => x.candles.at(-1).t));
  let pk = 1000, dd = 0;
  for (let t = START; t <= end; t += H) { step(t, t >= from); if (t >= from) { const e = trader.equity(); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); } }
  return { eq: trader.equity(), dd, n: trader.trades.length };
}
const cache = new Map();
function test(p) {
  const key = JSON.stringify(p);
  if (!cache.has(key)) cache.set(key, LISTS.map(([, l]) => PERIODS.map((per) => run(l, p, per))));
  return cache.get(key);
}
const chain = (rs) => rs.reduce((a, r) => a * r.eq / 1000, 1000);
const train = (t) => Math.sqrt(chain(t[0].slice(0, 2)) * chain(t[1].slice(0, 2))), blind = (t) => Math.sqrt(t[0][2].eq * t[1][2].eq), full = (t) => Math.sqrt(chain(t[0]) * chain(t[1]));
const show = (t) => LISTS.map((_, k) => t[k].map((r) => String(Math.round(r.eq)).padStart(4)).join(' ') + ` caída ${Math.round(Math.max(...t[k].map((r) => r.dd)) * 100)} % ${t[k].reduce((a, r) => a + r.n, 0)} ops`).join('  |  ') + `  |  2022–24: ${Math.round(train(t))}  2025–hoy: ${Math.round(blind(t))}  todo: ${Math.round(full(t))}`;
const d = (v) => +(v / 6).toFixed(1) + ' d';
console.log('1. UN AJUSTE CADA VEZ (12 de ahora: 2022, 2023–24, 2025–hoy | 12 a ciegas: igual | media de las dos listas)');
for (const [k, name, vals, fmt] of [
  ['n', 'Compra: días del máximo que rompe', [30, 48, 60, 72, 84, 90, 96, 102, 108, 120, 144, 168, 210], d],
  ['rr', 'Compra: objetivo', [1.5, 2, 2.5, 2.75, 3, 3.25, 3.5, 4, 5, 6], (v) => v + ':1'],
  ['stopAtr', 'Compra: stop', [1, 1.5, 1.75, 2, 2.25, 2.5, 3, 4], (v) => v + ' ATR'],
  ['media', 'Compra: media de la tendencia', [0, 50, 100, 150, 175, 200, 225, 250, 300], (v) => (v || 'sin')],
  ['maxOpen', 'Máximo de compras abiertas', [2, 3, 4, 5, 6, 7, 8, 10, 12], String],
  ['maxOpenShort', 'Máximo de cortos abiertos', [1, 2, 3, 4, 5, 6, 7, 8, 12], String],
  ['riskPct', 'Riesgo por operación', [0.0025, 0.004, 0.005, 0.006, 0.0075, 0.01], (v) => +(v * 100).toFixed(2) + ' %'],
  ['diario', 'Límite de pérdida diaria', [...new Set([0.01, 0.015, 0.02, 0.03, 0.05, 1, NOW.diario])].sort((a, b) => a - b), (v) => (v === 1 ? 'sin' : +(v * 100).toFixed(1) + ' %')],
  ['tf', 'Tamaño de las velas', ['1h', '2h', '4h', '6h', '8h', '12h'], String],
]) {
  console.log('  ' + name);
  for (const v of vals) console.log(`    ${String(fmt(v)).padStart(8)}${v === NOW[k] ? '*' : ' '} ${show(test({ ...NOW, [k]: v }))}`);
}
console.log('\n2. TODOS LOS DE COMPRA A LA VEZ');
const combos = [];
for (const n of [72, 96, 120]) for (const rr of [2.5, 3, 3.5, 4]) for (const stopAtr of [1.5, 2, 2.5]) for (const media of [150, 200, 250]) { const p = { ...NOW, n, rr, stopAtr, media }; combos.push({ p, t: test(p) }); }
const byTrain = [...combos].sort((a, b) => train(b.t) - train(a.t)), byBlind = [...combos].sort((a, b) => blind(b.t) - blind(a.t));
const desc = (p) => `máximo ${d(p.n)}, ${p.rr}:1, stop ${p.stopAtr}, media ${p.media}`;
const isNow = (c) => JSON.stringify(c.p) === JSON.stringify(NOW);
console.log('  Ahora: ' + desc(NOW) + ' -> ' + show(test(NOW)) + `  · puesto antes ${byTrain.findIndex(isNow) + 1}, después ${byBlind.findIndex(isNow) + 1} de ${combos.length}`);
for (const c of byTrain.slice(0, 10)) console.log('  ' + desc(c.p) + ' -> ' + show(c.t) + `  · después, puesto ${byBlind.indexOf(c) + 1}`);
const top = byTrain.slice(0, 10), N = combos.length;
console.log(`  Media de las 10 mejores de antes, en 2025–hoy: ${Math.round(top.reduce((a, c) => a + blind(c.t), 0) / 10)} · media de todas: ${Math.round(combos.reduce((a, c) => a + blind(c.t), 0) / N)} · las de ahora: ${Math.round(blind(test(NOW)))}`);
console.log('  ¿Ir bien antes predice ir bien después? (1 = siempre, 0 = nada): ' + (1 - 6 * combos.reduce((a, c) => a + (byTrain.indexOf(c) - byBlind.indexOf(c)) ** 2, 0) / (N * (N * N - 1))).toFixed(2));
console.log('  Las 5 mejores en 2025–hoy (esto ya es mirar el futuro): ' + byBlind.slice(0, 5).map((c) => desc(c.p) + ' = ' + Math.round(blind(c.t))).join(' · '));

// Afinar TODOS los ajustes de las ventas en corto y comprobar si afinar sirve de algo.
// Reglas decididas ANTES de mirar resultados:
//  1. Cada ajuste por separado (los demás, como ahora): % peor que Bitcoin, días de comparación, días del mínimo, objetivo y stop.
//  2. Todos a la vez (135 combinaciones). Se elige la mejor SOLO con 2022 + 2023–24 (media de las dos listas de criptos)
//     y se examina a ciegas en 2025–hoy.
//  - Se cambia solo si a ciegas gana a los ajustes de ahora con las dos listas.
//   node src/regla_btc.js      (antes, para descargar las velas)
//   node src/afinar_cortos.js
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
const long = make(S.strategy.family, S.strategy.params);
const base = S.short.strategy.params;

function run(symbols, short, [, from, to], maxShort = S.rules.maxOpenShort) {
  const markets = symbols.map((s) => idx(s, C1[s]));
  const m4 = () => symbols.map((s) => idx(s, C4[s]));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: maxShort });
  const extra = [{ strategy: long, tf: '4h', markets: m4() }];
  if (short) extra.push({ strategy: short, tf: '4h', markets: m4() });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: { ...S.rules, maxOpenShort: maxShort }, extra });
  const end = Math.min(to - H, ...markets.map((m) => m.candles.at(-1).t));
  let pk = 1000, dd = 0;
  for (let t = START; t <= end; t += H) {
    step(t, t >= from);
    if (t >= from) { const e = trader.equity(); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); }
  }
  return { trader, dd };
}

const NOW = { gap: 10, rr: 2, win: 168, low: 24, stopAtr: 2 };
const cache = new Map();
function test(p) { // [lista][periodo] -> { eq, dd, n }
  const key = JSON.stringify(p);
  if (!cache.has(key)) cache.set(key, LISTS.map(([, l]) => PERIODS.map((per) => { const r = run(l, makeShort('debil_vs_btc', p), per); return { eq: r.trader.equity(), dd: r.dd, n: r.trader.trades.filter((x) => x.side === 'short').length }; })));
  return cache.get(key);
}
const chain = (rs) => rs.reduce((a, r) => a * r.eq / 1000, 1000);
const train = (t) => Math.sqrt(chain(t[0].slice(0, 2)) * chain(t[1].slice(0, 2))), blind = (t) => Math.sqrt(t[0][2].eq * t[1][2].eq), full = (t) => Math.sqrt(chain(t[0]) * chain(t[1]));
const days = (n) => +(n / 6).toFixed(1);
const show = (t) => LISTS.map((_, k) => t[k].map((r) => String(Math.round(r.eq)).padStart(4)).join(' ') + ` caída ${Math.round(Math.max(...t[k].map((r) => r.dd)) * 100)} %`).join('  |  ') + `  |  2022–24: ${Math.round(train(t))}  2025–hoy: ${Math.round(blind(t))}  todo: ${Math.round(full(t))}`;
console.log('1. UN AJUSTE CADA VEZ (12 de ahora: 2022, 2023–24, 2025–hoy | 12 a ciegas: igual | media de las dos listas)');
for (const [k, name, vals, fmt] of [
  ['gap', '% peor que Bitcoin', [8, 8.5, 9, 9.25, 9.5, 9.75, 10, 10.25, 10.5, 11, 11.5, 12], (v) => v + ' %'],
  ['win', 'Días de comparación', [42, 84, 126, 147, 168, 189, 210, 252], (v) => days(v) + ' d'],
  ['low', 'Días del mínimo', [6, 12, 18, 21, 24, 30, 36, 48, 72], (v) => days(v) + ' d'],
  ['rr', 'Objetivo', [1, 1.5, 1.75, 2, 2.25, 2.5, 3, 4], (v) => v + ':1'],
  ['stopAtr', 'Stop (ATR)', [1, 1.5, 1.75, 2, 2.25, 2.5, 3], (v) => v + ' ATR'],
]) {
  console.log('  ' + name);
  for (const v of vals) console.log(`    ${fmt(v).padStart(8)}${v === NOW[k] ? '*' : ' '} ${show(test({ ...NOW, [k]: v }))}`);
}
console.log('\n2. TODOS A LA VEZ');
const combos = [];
for (const gap of [8, 9, 10, 11, 12]) for (const win of [126, 168, 210]) for (const low of [18, 24, 36]) for (const rr of [1.5, 2, 3]) { const p = { ...NOW, gap, rr, win, low }; combos.push({ p, t: test(p) }); }
const byTrain = [...combos].sort((a, b) => train(b.t) - train(a.t)), byBlind = [...combos].sort((a, b) => blind(b.t) - blind(a.t));
const desc = (p) => `${p.gap} %, ${days(p.win)} d, mínimo ${days(p.low)} d, ${p.rr}:1`;
const isNow = (c) => JSON.stringify(c.p) === JSON.stringify(NOW);
console.log('  Ahora: ' + desc(NOW) + ' -> ' + show(test(NOW)) + `  · puesto antes ${byTrain.findIndex(isNow) + 1}, después ${byBlind.findIndex(isNow) + 1} de ${combos.length}`);
for (const c of byTrain.slice(0, 10)) console.log('  ' + desc(c.p) + ' -> ' + show(c.t) + `  · después, puesto ${byBlind.indexOf(c) + 1}`);
const top = byTrain.slice(0, 10); console.log(`  Media de las 10 mejores de antes, en 2025–hoy: ${Math.round(top.reduce((a, c) => a + blind(c.t), 0) / 10)} · media de todas: ${Math.round(combos.reduce((a, c) => a + blind(c.t), 0) / combos.length)} · las de ahora: ${Math.round(blind(test(NOW)))}`);
console.log('  Las 5 mejores en 2025–hoy (esto ya es mirar el futuro): ' + byBlind.slice(0, 5).map((c) => desc(c.p) + ' = ' + Math.round(blind(c.t))).join(' · '));

// Investigación: ¿mejora la estrategia con más mercados, filtros de seguridad y el cerebro?
//
//   node src/mejorar.js
//
// Cada variante se prueba dos veces con 1.000 € y un solo capital compartido:
//  - 2023–2024 (entrenamiento: aquí se eligen las reglas)
//  - 2025–hoy (a ciegas: el examen). El cerebro llega con lo aprendido en 2023–2024 y sigue aprendiendo.

import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { ROOT, TF_MS } from './candles.js';
import { make } from './intradia.js';
import { PaperTrader } from './papertrader.js';
import { Cerebro } from './cerebro.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const X = config.intraday;
const TF = S.timeframe;
const START = Date.parse(S.start + 'T00:00:00Z');
const SPLIT = Date.parse(S.split + 'T00:00:00Z');

const { markets: all, dropped } = await loadUniverse(S.research, TF, S.start);
const END = Math.max(...all.map((m) => m.candles.at(-1).t));
const ctxAt = contextLookup(await loadContext());
console.log(`${all.length} mercados con datos completos desde ${S.start}.`);
if (dropped.length) console.log('Descartados: ' + dropped.map((d) => `${d.sym} (${d.why})`).join(', '));

const original = new Set(X.symbols);
const strategy = make(S.strategy.family, S.strategy.params);

// Universos: los 12 de siempre, los 20 con más volumen al empezar (enero de 2023, sin mirar el futuro) y todos
const volJan = (m) => m.candles.slice(0, 24 * 31).reduce((a, c) => a + c.v * c.c, 0);
const top20 = new Set([...all].sort((a, b) => volJan(b) - volJan(a)).slice(0, 20).map((m) => m.sym));
const U = { 12: (m) => original.has(m.sym), 20: (m) => top20.has(m.sym), [all.length]: () => true };
const combos = [
  ['sin reglas extra', {}],
  ['máx. 6 a la vez', { maxOpen: 6 }],
  ['máx. 6 + volumen', { maxOpen: 6, volFilter: true }],
  ['máx. 6 + miedo/VIX', { maxOpen: 6, ctxFilter: true }],
  ['máx. 6 + cerebro', { maxOpen: 6, useBrain: true }],
  ['máx. 6 + volumen + miedo/VIX', { maxOpen: 6, volFilter: true, ctxFilter: true }],
  ['máx. 6 + volumen + cerebro', { maxOpen: 6, volFilter: true, useBrain: true }],
  ['máx. 6 + volumen + miedo/VIX + cerebro', { maxOpen: 6, volFilter: true, ctxFilter: true, useBrain: true }],
];
const variants = Object.keys(U).flatMap((n) => combos.map(([label, rules], k) => ({ id: n + '_' + k, label: n + ' mercados · ' + label, universe: U[n], rules })));
console.log('Top 20 por volumen en enero de 2023: ' + [...top20].map((s) => s.replace('USDT', '')).join(', '));

function run(v, tradeFrom, to) {
  const markets = all.filter(v.universe).map((m) => ({ ...m }));
  const trader = new PaperTrader({
    capital: config.initialCapital,
    feePct: X.feePct,
    slippagePct: X.slippagePct,
    riskPct: S.riskPct,
    dailyLossLimitPct: config.dailyLossLimitPct,
    killSwitchPct: 1, // aquí se mide la peor caída real, sin apagar
    strategy,
    maxOpen: v.rules.maxOpen ?? Infinity,
  });
  const brain = new Cerebro({ feePct: X.feePct, slippagePct: X.slippagePct }); // siempre aprende y opina; solo manda si useBrain
  const step = makeStepper({ markets, strategy, trader, brain, rules: v.rules, ctxAt, tf: TF });
  for (let t = START; t <= to; t += TF_MS[TF]) step(t, t >= tradeFrom);
  const trades = trader.trades;
  const days = (Math.min(to, END) - tradeFrom) / 864e5;
  return {
    final: trader.equity(),
    maxDD: trader.maxDD || 0,
    trades: trades.length,
    perDay: trades.length / days,
    winRate: trades.length ? trades.filter((x) => x.pnl > 0).length / trades.length : 0,
    brain: brain?.summary(),
  };
}

const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const pct = (x) => Math.round(x * 100) + ' %';
const results = [];
for (const v of variants) {
  const train = run(v, START, SPLIT - 1);
  const test = run(v, SPLIT, END);
  results.push({ ...v, train, test });
  console.log(`\n${v.label}`);
  for (const [name, r] of [['2023–2024', train], ['2025–hoy ', test]]) {
    console.log(`  ${name}: 1.000 € -> ${eur(r.final).padStart(7)} · peor caída ${pct(r.maxDD).padStart(4)} · ${r.perDay.toFixed(1)} ops/día · acierta ${pct(r.winRate)}`);
  }
}

const best = results.find((r) => r.id === '12_1');
const ex = best.test.brain.exam;
const rr = (x) => (x.avg == null ? '–' : (x.avg >= 0 ? '+' : '') + x.avg.toFixed(2) + ' R');
console.log(`
Examen del cerebro a ciegas (12 mercados, 2025–hoy): señales que aprobaba ${rr(ex.take)} de media (${ex.take.n}); las que habría descartado ${rr(ex.skip)} (${ex.skip.n}).`);
if (best.test.brain) {
  const b = best.test.brain;
  console.log(`\nLo que aprendió el cerebro (${b.learned} señales seguidas; media ${b.avg.toFixed(2)} R por señal):`);
  for (const r of b.best) console.log(`  MEJOR  ${r.name}: ${r.v} -> ${r.avg.toFixed(2)} R (${r.n} casos)`);
  for (const r of b.worst) console.log(`  PEOR   ${r.name}: ${r.v} -> ${r.avg.toFixed(2)} R (${r.n} casos)`);
}

await fs.writeFile(path.join(ROOT, 'resultados', 'mejorar.json'), JSON.stringify({ markets: all.map((m) => m.sym), dropped, results }, null, 2));
console.log('\nGuardado en resultados/mejorar.json');

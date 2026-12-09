// Ideas de los bots de MetaTrader que aguantan en real, probadas en NUESTRO bot con costes realistas.
//
//   node src/pruebas_metatrader.js
//
// Variantes decididas ANTES de mirar resultados (de los EAs "Turtle", "Trinity" y de los análisis de MQL5):
//  A. lo actual: ruptura de 96 velas de 4h, stop 2 ATR, objetivo 3:1
//  B. Turtle: stop 3 ATR que sigue al precio a 3 ATR, sin objetivo (y vecinos 2,5 y 4 para ver si es estable)
//  C. stop a la entrada al ir +1 R a favor (lo que llevan casi todos los EAs)
//  D. ruptura confirmada: el cierre debe superar el máximo en 0,25 ATR (no vale rozarlo)
//  E. la media de 200 tiene que estar subiendo (no solo el precio encima)
//  F. arriesgar menos en rachas malas: −20 % de riesgo por cada 10 % de caída (máx. 3 escalones)
// Regla para adoptar algo: mejorar el dinero final en los DOS periodos sin subir la caída máxima.

import { config } from '../config.js';
import { TF_MS, resample } from './candles.js';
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
const shortStrat = makeShort(S.short.strategy.family, S.short.strategy.params);
const C = S.costs;

function longStrategy({ stopAtr = 2, trail = null, beAt = null, buffer = 0, slope = false }) {
  const base = make('ruptura', { n: 96, rr: 3, stopAtr });
  return {
    ...base,
    entry(i, d) {
      if (!(d.atr[i] > 0)) return null;
      const lvl = d.hh[i] + buffer * d.atr[i];
      const crossed = d.c[i] > lvl && d.c[i - 1] <= d.hh[i - 1] + buffer * d.atr[i - 1];
      if (!crossed || !(d.c[i] > d.ema200[i])) return null;
      if (slope && !(d.ema200[i] > d.ema200[i - 12])) return null; // subiendo en los últimos 2 días
      const s = { side: 'long', stopDist: stopAtr * d.atr[i], tpDist: 3 * stopAtr * d.atr[i] };
      if (trail) s.exit = { type: 'trail', k: trail, atr: d.atr[i] };
      if (beAt) s.exit = { ...(s.exit || {}), beAt };
      return s;
    },
  };
}

function run(o, from, to) {
  const long = longStrategy(o);
  const trader = new PaperTrader({ capital: 1000, feePct: C.feePct, slippagePct: C.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort, ddScale: o.dd ? { step: 0.1, cut: 0.2, max: 3 } : null });
  const step = makeStepper({
    markets: m1h.map((m) => ({ ...m })), strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules,
    extra: [{ strategy: long, tf: '4h', markets: m4h.map((m) => ({ ...m })) }, { strategy: shortStrat, tf: '4h', markets: m4h.map((m) => ({ ...m })) }],
  });
  let peak = 0, dd = 0;
  for (let t = START; t <= to; t += TF_MS['1h']) {
    step(t, t >= from);
    if (t >= from && (t + TF_MS['1h']) % DAY === 0) { const e = trader.equity(); peak = Math.max(peak, e); dd = Math.max(dd, 1 - e / peak); }
  }
  const L = trader.trades.filter((x) => x.side !== 'short');
  const sorted = [...trader.trades].sort((a, b) => b.pnl - a.pnl);
  return { final: trader.equity(), dd, longPnl: L.reduce((a, x) => a + x.pnl, 0), longN: L.length, win: L.filter((x) => x.pnl > 0).length / (L.length || 1), top5: sorted.slice(0, 5).reduce((a, x) => a + x.pnl, 0) };
}

const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const sg = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)).toLocaleString('es-ES') + ' €';
const P = [['2023–24', START, SPLIT - 1], ['2025–hoy', SPLIT, END]];
const out = [];
const show = (title, o) => {
  const rs = P.map(([, f, t]) => run(o, f, t));
  out.push({ title, rs });
  console.log(`  ${title.padEnd(38)} ` + rs.map((r, k) => `${P[k][0]}: ${eur(r.final).padStart(7)} (caída ${String(Math.round(r.dd * 100)).padStart(2)} %, compras ${sg(r.longPnl)} en ${r.longN}, aciertan ${Math.round(r.win * 100)} %, sin las 5 mejores ${sg(r.final - 1000 - r.top5)})`).join('  |  '));
};

const ONLY_SHORT = process.argv[2] === 'cortos';
if (!ONLY_SHORT) {
console.log('Ideas de MetaTrader en nuestro bot (compras 4h + ventas 4h, costes realistas):');
show('A. lo actual (stop 2 ATR, 3:1)', {});
show('B. Turtle: stop y seguimiento 3 ATR', { stopAtr: 3, trail: 3 });
show('B. vecino: stop y seguimiento 2,5 ATR', { stopAtr: 2.5, trail: 2.5 });
show('B. vecino: stop y seguimiento 4 ATR', { stopAtr: 4, trail: 4 });
show('C. stop a la entrada al ir +1 R', { beAt: 1 });
show('D. ruptura confirmada (+0,25 ATR)', { buffer: 0.25 });
show('E. media de 200 subiendo', { slope: true });
show('F. menos riesgo en rachas malas', { dd: true });
}

// Las mismas ideas en las VENTAS en corto (las compras se quedan como ahora)
const withShortExit = (exit) => ({ ...shortStrat, entry: (...a) => { const s = shortStrat.entry(...a); return s && { ...s, exit: { ...exit, atr: s.stopDist } }; } });
function runShort(exit, from, to) {
  const long = longStrategy({});
  const sh = exit ? withShortExit(exit) : shortStrat;
  const trader = new PaperTrader({ capital: 1000, feePct: C.feePct, slippagePct: C.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets: m1h.map((m) => ({ ...m })), strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules,
    extra: [{ strategy: long, tf: '4h', markets: m4h.map((m) => ({ ...m })) }, { strategy: sh, tf: '4h', markets: m4h.map((m) => ({ ...m })) }] });
  let peak = 0, dd = 0;
  for (let t = START; t <= to; t += TF_MS['1h']) { step(t, t >= from); if (t >= from && (t + TF_MS['1h']) % DAY === 0) { const e = trader.equity(); peak = Math.max(peak, e); dd = Math.max(dd, 1 - e / peak); } }
  const W = trader.trades.filter((x) => x.pnl > 0);
  return { final: trader.equity(), dd, avgWin: W.reduce((a, x) => a + x.pnl, 0) / (W.length || 1), worst: Math.min(...trader.trades.map((x) => x.pnl)), n: trader.trades.length, pf: W.reduce((a, x) => a + x.pnl, 0) / -trader.trades.filter((x) => x.pnl <= 0).reduce((a, x) => a + x.pnl, 0) };
}
console.log('\nLas mismas ideas en las ventas en corto:');
for (const [title, exit] of [['actual (objetivo fijo)', null], ['sigue al precio a 1× el stop', { type: 'trail', k: 1 }], ['sigue al precio a 1,5× el stop', { type: 'trail', k: 1.5 }], ['stop a la entrada al ir +1 R', { beAt: 1 }]]) {
  const rs = P.map(([, f, t]) => runShort(exit, f, t));
  console.log(`  ${title.padEnd(34)} ` + rs.map((r, k) => `${P[k][0]}: ${eur(r.final).padStart(7)} (caída ${Math.round(r.dd * 100)} %, ${r.n} ops, factor de beneficio ${r.pf.toFixed(2)}, peor operación = ${(-r.worst / r.avgWin).toFixed(1)}× la ganancia media)`).join('  |  '));
}

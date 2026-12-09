// Las pruebas que recomienda el informe de investigación (reports/Bots de trading rentables.md):
//   1. Comisiones más altas  2. Compras y ventas por separado  3. Filtro diario de Bitcoin
//   4. Salidas que dejan correr la ganancia  5. Límite de riesgo total
//
//   node src/pruebas_informe.js
//
// Regla: las decisiones se toman mirando 2023–2024; 2025–hoy se mira una sola vez como examen.

import { config } from '../config.js';
import { TF_MS, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';
import { sma } from './indicators.js';

const S = config.simulator;
const DAY = 864e5;
const START = Date.parse(S.start + 'T00:00:00Z');
const SPLIT = Date.parse(S.split + 'T00:00:00Z');
const ctxAt = contextLookup(await loadContext());
const { markets: m1h } = await loadUniverse(S.symbols, '1h', S.start);
const END = Math.floor(Math.min(...m1h.map((m) => m.candles.at(-1).t)) / DAY) * DAY;
const m4h = m1h.map((m) => {
  const candles = resample(m.candles, '1h', '4h');
  return { sym: m.sym, candles, byTime: new Map(candles.map((c, i) => [c.t, i])) };
});

// Bitcoin por encima de su media de N días (con el último día ya cerrado)
const btcDays = resample(m1h.find((m) => m.sym === 'BTCUSDT').candles, '1h', '1d');
function btcGate(n) {
  const avg = sma(btcDays.map((x) => x.c), n);
  const ok = new Map(btcDays.map((x, i) => [x.t + DAY, x.c > avg[i]])); // válido desde el día siguiente
  return (t) => ok.get(Math.floor(t / DAY) * DAY) ?? false;
}

const longBase = make(S.strategy.family, S.strategy.params);
const shortBase = makeShort(S.short.strategy.family, S.short.strategy.params);
const withExit = (st, exit, riskMult) =>
  exit || riskMult
    ? { ...st, entry: (i, d, c) => { const s = st.entry(i, d, c); return s && { ...s, ...(exit && { exit: { ...exit, atr: s.stopDist / 2 } }), ...(riskMult && { riskMult }) }; } }
    : st;

const COSTS = { actual: [0.0002, 0.0001], baja: [0.0005, 0.0002], realista: [0.0009, 0.0005], alta: [0.001, 0.0005], muy_alta: [0.0015, 0.0005] };

function run(o, from, to) {
  const [fee, slip] = COSTS[o.cost || 'realista'];
  const long = withExit(longBase, o.exit);
  const short = withExit(shortBase, null, o.shortRisk);
  const trader = new PaperTrader({ capital: 1000, feePct: fee, slippagePct: slip, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: o.maxLong ?? 6, maxOpenShort: o.maxShort ?? 6 });
  const step = makeStepper({
    markets: m1h.map((m) => ({ ...m })),
    strategy: o.longs === false ? { ...long, entry: () => null } : long,
    trader, brain: null, ctxAt, tf: '1h',
    rules: { maxOpen: o.maxLong ?? 6, longGate: o.btcDays ? btcGate(o.btcDays) : null },
    extra: o.shorts === false ? undefined : { strategy: short, tf: '4h', markets: m4h.map((m) => ({ ...m })) },
  });
  let peak = 0, dd = 0;
  for (let t = START; t <= to; t += TF_MS['1h']) {
    step(t, t >= from);
    if (t >= from && (t + TF_MS['1h']) % DAY === 0) {
      const e = trader.equity();
      peak = Math.max(peak, e);
      dd = Math.max(dd, 1 - e / peak);
    }
  }
  const side = (s) => {
    const tr = trader.trades.filter((x) => (x.side || 'long') === s);
    return { n: tr.length, win: tr.filter((x) => x.pnl > 0).length / (tr.length || 1), avgR: tr.reduce((a, x) => a + x.r, 0) / (tr.length || 1), pnl: tr.reduce((a, x) => a + x.pnl, 0) };
  };
  const sorted = [...trader.trades].sort((a, b) => b.pnl - a.pnl);
  return { final: trader.equity(), dd, long: side('long'), short: side('short'), top5: sorted.slice(0, 5).reduce((a, x) => a + x.pnl, 0) };
}

const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const sg = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)).toLocaleString('es-ES') + ' €';
const P = [['2023–24', START, SPLIT - 1], ['2025–hoy', SPLIT, END]];
function show(title, o, extra = '') {
  const cells = P.map(([n, f, t]) => {
    const r = run(o, f, t);
    return `${n}: ${eur(r.final).padStart(7)} (caída ${String(Math.round(r.dd * 100)).padStart(2)} %, compras ${sg(r.long.pnl)}, ventas ${sg(r.short.pnl)}, sin las 5 mejores ${sg(r.final - 1000 - r.top5)})`;
  });
  console.log(`  ${title.padEnd(46)} ${cells.join('  |  ')}${extra}`);
}

console.log('1. COMISIONES (compras + ventas, como ahora). Comisión + deslizamiento por lado:');
for (const [k, label] of [['actual', '0,02 % + 0,01 % (lo supuesto hasta ahora)'], ['baja', '0,05 % + 0,02 %'], ['realista', '0,09 % + 0,05 % (Revolut X al momento)'], ['alta', '0,10 % + 0,05 %'], ['muy_alta', '0,15 % + 0,05 %']]) show(label, { cost: k });

console.log('\n2. COMPRAS Y VENTAS POR SEPARADO (costes realistas):');
for (const cost of ['actual', 'realista']) {
  for (const [label, s] of [['compras', 'long'], ['ventas', 'short']]) {
    const lines = P.map(([n, f, t]) => {
      const r = run({ cost, longs: s === 'long', shorts: s === 'short' }, f, t)[s];
      return `${n}: ${r.n} ops, acierta ${Math.round(r.win * 100)} %, media ${r.avgR >= 0 ? '+' : ''}${r.avgR.toFixed(2)} R, ${sg(r.pnl)}`;
    });
    console.log(`  ${(label + ' con costes ' + cost).padEnd(32)} ${lines.join('  |  ')}`);
  }
}

console.log('\n3. FILTRO DIARIO DE BITCOIN para las compras (costes realistas):');
show('sin filtro', {});
for (const n of [50, 100, 150, 200]) show(`Bitcoin por encima de su media de ${n} días`, { btcDays: n });

console.log('\n4. SALIDAS DE LAS COMPRAS (costes realistas):');
show('objetivo fijo 3:1 (lo actual)', {});
for (const k of [3, 4, 5]) show(`stop que sigue al precio a ${k} ATR`, { exit: { type: 'trail', k } });
show('mixta: mitad en 2R, resto sigue a 3 ATR', { exit: { type: 'mixta', partialR: 2, frac: 0.5, k: 3 } });
show('mixta: mitad en 3R, resto sigue a 4 ATR', { exit: { type: 'mixta', partialR: 3, frac: 0.5, k: 4 } });

console.log('\n5. LÍMITE DE RIESGO TOTAL (costes realistas):');
show('6 compras + 6 ventas (lo actual)', {});
show('4 compras + 3 ventas', { maxLong: 4, maxShort: 3 });
show('4 compras + 3 ventas, ventas al 0,3 %', { maxLong: 4, maxShort: 3, shortRisk: 0.6 });
show('6 compras + 3 ventas, ventas al 0,3 %', { maxShort: 3, shortRisk: 0.6 });

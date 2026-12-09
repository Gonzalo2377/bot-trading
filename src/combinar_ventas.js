// ¿Qué pasa con el dinero si añadimos una estrategia de venta a las compras?
//
//   node src/combinar_ventas.js
//
// Dos cuentas de dinero ficticio que funcionan a la vez:
//  - Compras: la estrategia actual (ruptura de 96 velas de 1h, 12 mercados, máx. 6 a la vez)
//  - Ventas: cada candidata de la búsqueda (velas de 4h, máx. 6 a la vez)
// Se reparte el dinero a medias entre las dos y se mira el total día a día (para ver la peor caída real).

import { config } from '../config.js';
import { TF_MS, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const X = config.intraday;
const DAY = 864e5;
const START = Date.parse(S.start + 'T00:00:00Z');
const SPLIT = Date.parse(S.split + 'T00:00:00Z');
const twelve = new Set(S.symbols);
const ctxAt = contextLookup(await loadContext());
const { markets: m1h } = await loadUniverse(S.research, '1h', S.start);
const END = Math.floor(Math.min(...m1h.filter((m) => twelve.has(m.sym)).map((m) => m.candles.at(-1).t)) / DAY) * DAY;
const m4h = m1h.map((m) => {
  const candles = resample(m.candles, '1h', '4h');
  return { sym: m.sym, candles, byTime: new Map(candles.map((c, i) => [c.t, i])) };
});

// Devuelve el capital al final de cada día entre from y to
function account(strategy, markets, tf, from, to) {
  const trader = new PaperTrader({
    capital: config.initialCapital,
    feePct: X.feePct,
    slippagePct: X.slippagePct,
    riskPct: S.riskPct,
    dailyLossLimitPct: config.dailyLossLimitPct,
    killSwitchPct: 1,
    strategy,
    maxOpen: 6,
  });
  const step = makeStepper({ markets: markets.map((m) => ({ ...m })), strategy, trader, brain: null, rules: { maxOpen: 6 }, ctxAt, tf });
  const curve = [];
  for (let t = START; t <= to; t += TF_MS[tf]) {
    step(t, t >= from);
    if (t >= from && (t + TF_MS[tf]) % DAY === 0) curve.push(trader.equity());
  }
  return { curve, trades: trader.trades.length };
}

const summary = (curve) => {
  let peak = -Infinity;
  let dd = 0;
  for (const v of curve) {
    peak = Math.max(peak, v);
    dd = Math.max(dd, 1 - v / peak);
  }
  return { final: curve.at(-1), dd };
};

const longStrat = make(S.strategy.family, S.strategy.params);
const longs = {
  train: account(longStrat, m1h.filter((m) => twelve.has(m.sym)), '1h', START, SPLIT - 1),
  test: account(longStrat, m1h.filter((m) => twelve.has(m.sym)), '1h', SPLIT, END),
};

const candidates = [
  ['euforia_rota', { fng: 75, rr: 2 }, 'todos'],
  ['euforia_rota', { fng: 75, rr: 2 }, '12'],
  ['debil_vs_btc', { gap: 10, rr: 2 }, '12'],
  ['vela_roja_volumen', { body: 1.5, rr: 3 }, '12'],
  ['vela_roja_volumen', { body: 1.5, rr: 2 }, '12'],
];

const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const line = (name, r) => `  ${name}: 1.000 € -> ${eur(r.final).padStart(7)} · peor caída ${Math.round(r.dd * 100)} %`;
console.log('Solo compras (lo actual):');
console.log(line('2023–2024', summary(longs.train.curve)));
console.log(line('2025–hoy ', summary(longs.test.curve)));

// Como lo hará el simulador: compras (1h) y ventas (4h) en la MISMA cuenta, 6 huecos para cada tipo
{
  const sc = S.short;
  const short = makeShort(sc.strategy.family, sc.strategy.params);
  console.log(`
Compras + ${short.label}, en la misma cuenta (como el simulador):`);
  for (const [name, from, to] of [['2023–2024', START, SPLIT - 1], ['2025–hoy ', SPLIT, END]]) {
    const trader = new PaperTrader({ capital: config.initialCapital, feePct: X.feePct, slippagePct: X.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: longStrat, maxOpen: 6, maxOpenShort: 6 });
    const step = makeStepper({
      markets: m1h.filter((m) => twelve.has(m.sym)).map((m) => ({ ...m })),
      strategy: longStrat, trader, brain: null, rules: { maxOpen: 6 }, ctxAt, tf: '1h',
      extra: { strategy: short, tf: sc.timeframe, markets: m4h.filter((m) => twelve.has(m.sym)).map((m) => ({ ...m })) },
    });
    const curve = [];
    for (let t = START; t <= to; t += TF_MS['1h']) {
      step(t, t >= from);
      if (t >= from && (t + TF_MS['1h']) % DAY === 0) curve.push(trader.equity());
    }
    const r = summary(curve);
    const shorts = trader.trades.filter((x) => x.side === 'short');
    console.log(`${line(name, r)} · ${(trader.trades.length / ((to - from) / DAY)).toFixed(1)} ops/día (${shorts.length} ventas, ${shorts.reduce((a, x) => a + x.pnl, 0) >= 0 ? '+' : ''}${eur(shorts.reduce((a, x) => a + x.pnl, 0))})`);
  }
}
if (process.argv.includes('--solo-simulador')) process.exit(0);

for (const [fam, params, uni] of candidates) {
  const s = makeShort(fam, params);
  const mk = m4h.filter((m) => uni === 'todos' || twelve.has(m.sym));
  console.log(`\n${s.label} · ${uni === 'todos' ? mk.length : 12} mercados`);
  for (const [name, from, to, L] of [['2023–2024', START, SPLIT - 1, longs.train], ['2025–hoy ', SPLIT, END, longs.test]]) {
    const sh = account(s, mk, '4h', from, to);
    const n = Math.min(sh.curve.length, L.curve.length);
    const both = Array.from({ length: n }, (_, i) => (sh.curve[i] + L.curve[i]) / 2); // 500 € en cada cuenta
    const full = Array.from({ length: n }, (_, i) => sh.curve[i] + L.curve[i] - 1000); // mismos 1.000 €, las dos arriesgando 5 € por operación
    const a = summary(sh.curve);
    const b = summary(both);
    const c = summary(full);
    console.log(`  ${name}: solo ventas 1.000 € -> ${eur(a.final)} (peor caída ${Math.round(a.dd * 100)} %, ${sh.trades} ops) · a medias -> ${eur(b.final)} (peor caída ${Math.round(b.dd * 100)} %) · las dos con 5 € por operación -> ${eur(c.final)} (peor caída ${Math.round(c.dd * 100)} %)`);
  }
}

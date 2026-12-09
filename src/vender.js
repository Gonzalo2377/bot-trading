// Investigación: ¿ayuda vender en corto (ganar cuando el precio cae)?
//
//   node src/vender.js
//
// Compara solo compras, solo ventas en corto y las dos cosas, con la misma ruptura de 96 velas de 1h,
// máximo 6 operaciones a la vez y un solo capital. Las ventas en corto pagan además un 0,01 % cada 8 h
// (coste típico de mantener un corto en futuros perpetuos; a veces se cobra en vez de pagarse).

import { config } from '../config.js';
import { TF_MS } from './candles.js';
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
const { markets: all } = await loadUniverse(S.research, TF, S.start);
const END = Math.max(...all.map((m) => m.candles.at(-1).t));
const ctxAt = contextLookup(await loadContext());
const twelve = new Set(S.symbols);

function run(universe, lados, tradeFrom, to) {
  const markets = all.filter(universe).map((m) => ({ ...m }));
  const strategy = make('ruptura', { ...S.strategy.params, lados });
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
  const brain = new Cerebro({ feePct: X.feePct, slippagePct: X.slippagePct });
  const step = makeStepper({ markets, strategy, trader, brain, rules: { maxOpen: 6, useBrain: 'auto' }, ctxAt, tf: TF });
  for (let t = START; t <= to; t += TF_MS[TF]) step(t, t >= tradeFrom);
  const tr = trader.trades;
  const side = (s) => tr.filter((x) => (x.side || 'long') === s).reduce((a, x) => a + x.pnl, 0);
  return { final: trader.equity(), maxDD: trader.maxDD || 0, perDay: tr.length / ((Math.min(to, END) - tradeFrom) / 864e5), win: tr.filter((x) => x.pnl > 0).length / (tr.length || 1), longPnl: side('long'), shortPnl: side('short') };
}

const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const sgn = (x) => (x >= 0 ? '+' : '') + eur(x);
for (const [uName, u] of [['12 mercados', (m) => twelve.has(m.sym)], [`${all.length} mercados`, () => true]]) {
  for (const [label, lados] of [['solo compras', 'compras'], ['solo ventas en corto', 'ventas'], ['compras + ventas en corto', 'ambos']]) {
    console.log(`\n${uName} · ${label}`);
    for (const [name, from, to] of [['2023–2024', START, SPLIT - 1], ['2025–hoy ', SPLIT, END]]) {
      const r = run(u, lados, from, to);
      const parts = lados === 'ambos' ? ` (compras ${sgn(r.longPnl)}, cortos ${sgn(r.shortPnl)})` : '';
      console.log(`  ${name}: 1.000 € -> ${eur(r.final).padStart(7)} · peor caída ${Math.round(r.maxDD * 100)} % · ${r.perDay.toFixed(1)} ops/día · acierta ${Math.round(r.win * 100)} %${parts}`);
    }
  }
}

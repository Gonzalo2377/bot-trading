// ¿Qué criptos elegir? Cada una por separado con el bot de ahora, y la elección se pone a prueba a ciegas.
// Reglas decididas ANTES de mirar resultados:
//  - Cada moneda se prueba sola (con Bitcoin de referencia para las ventas en corto, sin contar sus operaciones).
//  - Se eligen las 20 que más ganaron en 2023–24 (solo si ganaron), y esa cartera se prueba en 2025–hoy sin tocarla.
//  - Para comparar: las 12 de ahora, y las 20 con más dinero negociado en 2023–24 (elección sin mirar resultados).
//   node src/criptos_una_a_una.js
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
const P1 = [D('2023-01-01'), D('2025-01-01')], P2 = [D('2025-01-01'), Date.now()];
const ctxAt = contextLookup(await loadContext());
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const { markets: ALL } = await loadUniverse([...new Set([...S.symbols, ...S.research])], '1h', S.start);
const bySym = Object.fromEntries(ALL.map((m) => [m.sym, m]));

function run(symbols, [from, to]) {
  const markets = symbols.map((s) => ({ ...bySym[s] }));
  const m4 = () => markets.map((m) => idx(m.sym, resample(m.candles, '1h', '4h')));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });
  const end = Math.min(to, ...markets.map((m) => m.candles.at(-1).t));
  let pk = 0, dd = 0;
  for (let t = D(S.start); t <= end; t += H) {
    step(t, t >= from);
    if (t >= from && (t + H) % DAY === 0) { const e = trader.equity(); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); }
  }
  return { trader, dd };
}
const eur = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)) + ' €';

// 1. Cada moneda sola
const rows = [];
for (const s of Object.keys(bySym)) {
  const syms = s === 'BTCUSDT' ? [s] : [s, 'BTCUSDT'];
  const pnl = (r) => r.trader.trades.filter((x) => x.sym === s).reduce((a, x) => a + x.pnl, 0) + [...r.trader.positions.values()].filter((p) => p.sym === s).length * 0;
  const a = run(syms, P1), b = run(syms, P2);
  const vol = bySym[s].candles.filter((c) => c.t >= P1[0] && c.t < P1[1]).reduce((x, c) => x + c.v * c.c, 0);
  rows.push({ s, p1: pnl(a), p2: pnl(b), n1: a.trader.trades.filter((x) => x.sym === s).length, vol });
}
rows.sort((x, y) => y.p1 - x.p1);
console.log('Cada moneda sola (1.000 €; ganancia de sus operaciones):');
console.log('  moneda      2023–24   2025–hoy   (★ = entre las 12 de ahora)');
for (const r of rows) console.log(`  ${(r.s.replace('USDT', '') + (S.symbols.includes(r.s) ? ' ★' : '')).padEnd(10)} ${eur(r.p1).padStart(8)}  ${eur(r.p2).padStart(8)}`);
const both = rows.filter((r) => r.p1 > 0 && r.p2 > 0).length;
console.log(`  Ganaron en los dos periodos: ${both} de ${rows.length}. Ganaron en 2023–24: ${rows.filter((r) => r.p1 > 0).length}; de esas, también en 2025: ${rows.filter((r) => r.p1 > 0 && r.p2 > 0).length}.`);

// 2. Carteras
const top20 = rows.filter((r) => r.p1 > 0).slice(0, 20).map((r) => r.s);
const liq20 = [...rows].sort((a, b) => b.vol - a.vol).slice(0, 20).map((r) => r.s);
const ensure = (l) => (l.includes('BTCUSDT') ? l : [...l, 'BTCUSDT']); // Bitcoin hace falta como referencia de las ventas
console.log('\nCarteras (todas juntas, 1.000 €, máx. 6 compras + 6 ventas abiertas):');
for (const [name, l] of [['Las 12 de ahora', S.symbols], [`Las ${top20.length} mejores de 2023–24`, ensure(top20)], ['Las 20 con más dinero negociado', ensure(liq20)]]) {
  const a = run(l, P1), b = run(l, P2);
  console.log(`  ${name.padEnd(34)} 2023–24: ${Math.round(a.trader.equity())} € (caída ${Math.round(a.dd * 100)} %)   2025–hoy, a ciegas: ${Math.round(b.trader.equity())} € (caída ${Math.round(b.dd * 100)} %)`);
}
console.log('\nMejores de 2023–24: ' + top20.map((s) => s.replace('USDT', '')).join(', '));
console.log('Más negociadas: ' + liq20.map((s) => s.replace('USDT', '')).join(', '));

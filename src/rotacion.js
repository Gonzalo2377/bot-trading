// ¿Funciona ir rotando hacia lo que está funcionando? Reglas decididas ANTES de mirar resultados:
//  1. Criptos: cada mes se eligen las 12 (de 46) cuyas operaciones del bot ganaron más en los 3 o 6 meses anteriores,
//     y se opera solo con ellas ese mes. Se compara con las 12 fijas de siempre, medido igual (cada moneda sola, sumando).
//  2. Grupos: cada mes todo el dinero va al grupo (bot cripto, metales, bolsas, etc.) que más ganó en los 3 o 6 meses
//     anteriores. Se compara con quedarse siempre en el bot cripto.
// Todo con comisiones realistas. Nada mira el futuro: la elección de cada mes usa solo meses ya terminados.
//   node src/rotacion.js
import { config } from '../config.js';
import { TF_MS, resample, loadCandles } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';
import { GRUPOS } from './activos.js';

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

function cryptoRun(symbols) {
  const markets = symbols.map((s) => ({ ...bySym[s] }));
  const m4 = () => markets.map((m) => idx(m.sym, resample(m.candles, '1h', '4h')));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });
  const curve = new Map();
  for (let t = FROM; t <= END; t += H) { step(t, true); if ((t + H) % DAY === 0) curve.set(t + H, trader.equity()); }
  return { trader, curve };
}
const months = []; for (let t = FROM; t < END; ) { months.push(mkey(t)); const d = new Date(t); t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); }
const half = (m) => (m < '2025-01' ? '2023–24' : '2025–hoy');
const eur = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)).toLocaleString('es-ES') + ' €';

// ---------- 1. Rotar criptos ----------
const monthly = {}; // moneda -> mes -> € (cada moneda sola, con Bitcoin de referencia)
for (const s of Object.keys(bySym)) {
  const r = cryptoRun(s === 'BTCUSDT' ? [s] : [s, 'BTCUSDT']);
  monthly[s] = {};
  for (const x of r.trader.trades) if (x.sym === s) monthly[s][mkey(x.exitTime)] = (monthly[s][mkey(x.exitTime)] || 0) + x.pnl;
}
const coins = Object.keys(monthly);
const past = (s, k, look) => months.slice(Math.max(0, k - look), k).reduce((a, m) => a + (monthly[s][m] || 0), 0);
console.log('1. ROTAR CRIPTOS (cada moneda con 1.000 € propios; suma de las 12 elegidas cada mes)');
const res = {};
for (const [name, pick] of [
  ['Las 12 fijas de siempre', () => S.symbols],
  ['Rotando: mejores de los 3 meses anteriores', (k) => [...coins].sort((a, b) => past(b, k, 3) - past(a, k, 3)).slice(0, 12)],
  ['Rotando: mejores de los 6 meses anteriores', (k) => [...coins].sort((a, b) => past(b, k, 6) - past(a, k, 6)).slice(0, 12)],
  ['Las 46 a la vez (escalado a 12)', () => coins],
]) {
  const tot = { '2023–24': 0, '2025–hoy': 0 };
  months.forEach((m, k) => {
    if (k < 6) return; // los 6 primeros meses solo sirven para tener historia con la que elegir
    const l = pick(k);
    tot[half(m)] += (l.reduce((a, s) => a + (monthly[s][m] || 0), 0) * 12) / l.length;
  });
  res[name] = tot;
  console.log(`  ${name.padEnd(46)} jul 2023–24: ${eur(tot['2023–24']).padStart(7)}   2025–hoy: ${eur(tot['2025–hoy']).padStart(7)}`);
}

// ---------- 2. Rotar entre grupos ----------
const daily = {};
for (const ids of Object.values(GRUPOS)) for (const id of Object.keys(ids)) daily[id] = idx(id, await loadCandles(id, '1d'));
function groupCurve(ids) {
  const st = make('ruptura', { n: 20, rr: 3, stopAtr: 2, lados: 'compras' });
  const trader = new PaperTrader({ capital: 1000, feePct: 0.0005, slippagePct: 0.0003, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: st, maxOpen: 6, maxOpenShort: 6 });
  const markets = ids.map((id) => ({ ...daily[id] }));
  const step = makeStepper({ markets, strategy: st, trader, brain: null, ctxAt, tf: '1d', rules: { maxOpen: 6 } });
  const curve = new Map();
  for (let t = Math.min(...markets.map((m) => m.candles[0].t)); t <= END; t += DAY) { step(t, t >= FROM); if (t >= FROM) curve.set(t + DAY, trader.equity()); }
  return curve;
}
const curves = { 'Bot cripto': cryptoRun(S.symbols).curve };
for (const [g, ids] of Object.entries(GRUPOS)) curves[g] = groupCurve(Object.keys(ids));
const mret = {}; // grupo -> mes -> rentabilidad del mes
for (const [g, c] of Object.entries(curves)) {
  mret[g] = {}; let prev = 1000, cur = null, last = 1000;
  for (const [t, v] of [...c.entries()].sort((a, b) => a[0] - b[0])) { const m = mkey(t - 1); if (m !== cur) { if (cur) mret[g][cur] = last / prev - 1; prev = last; cur = m; } last = v; }
  if (cur) mret[g][cur] = last / prev - 1;
}
const G = Object.keys(curves);
console.log('\n2. ROTAR ENTRE GRUPOS (todo el dinero, cada mes, al grupo que más ganó antes; 1.000 € desde julio de 2023)');
for (const [name, pick] of [
  ['Siempre el bot cripto', () => 'Bot cripto'],
  ['Rotando: el mejor de los 3 meses anteriores', (k) => [...G].sort((a, b) => sc(b, k, 3) - sc(a, k, 3))[0]],
  ['Rotando: el mejor de los 6 meses anteriores', (k) => [...G].sort((a, b) => sc(b, k, 6) - sc(a, k, 6))[0]],
]) {
  const out = { '2023–24': 1, '2025–hoy': 1 }; const chosen = {};
  months.forEach((m, k) => { if (k < 6) return; const g = pick(k); chosen[g] = (chosen[g] || 0) + 1; out[half(m)] *= 1 + (mret[g][m] || 0); });
  console.log(`  ${name.padEnd(46)} jul 2023–24: ${eur((out['2023–24'] - 1) * 1000).padStart(7)}   2025–hoy: ${eur((out['2025–hoy'] - 1) * 1000).padStart(7)}   (meses en cada uno: ${Object.entries(chosen).map(([g, n]) => g + ' ' + n).join(', ')})`);
}
function sc(g, k, look) { return months.slice(Math.max(0, k - look), k).reduce((a, m) => a * (1 + (mret[g][m] || 0)), 1); }

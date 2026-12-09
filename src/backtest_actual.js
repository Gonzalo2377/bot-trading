// El backtest del bot tal y como está configurado ahora (el mismo que corre en la nube),
// con comisiones realistas, desde 2023 hasta hoy, sin parar: 1.000 € ficticios.
//   node src/backtest_actual.js
import { config } from '../config.js';
import { TF_MS, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const DAY = 864e5, H = TF_MS['1h'];
const START = Date.parse(S.start + 'T00:00:00Z');
const ctxAt = contextLookup(await loadContext());
const { markets } = await loadUniverse(S.symbols, '1h', S.start);
const END = Math.min(...markets.map((m) => m.candles.at(-1).t));
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const m4 = () => markets.map((m) => idx(m.sym, resample(m.candles, '1h', '4h')));
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: S.killSwitchPct, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });

const daily = []; // capital al final de cada día
for (let t = START; t <= END; t += H) {
  step(t, true);
  if ((t + H) % DAY === 0) daily.push({ t: t + H, v: trader.equity() });
}
const eur = (x, s) => (s ? (x >= 0 ? '+' : '−') : '') + Math.abs(x).toLocaleString('es-ES', { maximumFractionDigits: 0 }) + ' €';
const pct = (x) => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' %';
const T = [...trader.trades].reverse();
const sum = (a) => a.reduce((s, x) => s + x.pnl, 0);
const W = T.filter((x) => x.pnl > 0), L = T.filter((x) => x.pnl <= 0);
let peak = 0, dd = 0, ddAt = 0, flat = 0, flatMax = 0, lastPeakT = START;
for (const d of daily) {
  if (d.v > peak) { peak = d.v; lastPeakT = d.t; }
  const x = 1 - d.v / peak;
  if (x > dd) { dd = x; ddAt = d.t; }
  flatMax = Math.max(flatMax, (d.t - lastPeakT) / DAY);
}
let streak = 0, worstStreak = 0;
for (const x of T) { streak = x.pnl <= 0 ? streak + 1 : 0; worstStreak = Math.max(worstStreak, streak); }
const fmtD = (t) => new Date(t).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });

console.log(`BACKTEST DEL BOT ACTUAL · ${fmtD(START)} → ${fmtD(END)} · 1.000 € ficticios · comisiones realistas`);
console.log(`Resultado: 1.000 € → ${eur(trader.equity())} (${pct(trader.equity() / 1000 - 1)})`);
console.log(`Peor caída: ${pct(-dd)} (${fmtD(ddAt)}) · Tiempo más largo sin nuevo máximo: ${Math.round(flatMax)} días`);
console.log(`Operaciones: ${T.length} (${(T.length / ((END - START) / DAY)).toFixed(2)} al día) · aciertan ${Math.round((W.length / T.length) * 100)} % · peor racha: ${worstStreak} fallos seguidos`);
console.log(`Gana por cada 1 € perdido: ${(sum(W) / -sum(L)).toFixed(2).replace('.', ',')} € · ganancia media ${eur(sum(W) / W.length, true)} · pérdida media ${eur(sum(L) / L.length, true)}`);
for (const [n, f] of [['Compras', (x) => x.side !== 'short'], ['Ventas en corto', (x) => x.side === 'short']]) {
  const X = T.filter(f);
  console.log(`  ${n}: ${X.length} operaciones, ${eur(sum(X), true)}, aciertan ${Math.round((X.filter((x) => x.pnl > 0).length / X.length) * 100)} %`);
}
console.log('\nPor años:');
const years = [...new Set(daily.map((d) => new Date(d.t - 1).getUTCFullYear()))];
let prev = 1000;
for (const y of years) {
  const ds = daily.filter((d) => new Date(d.t - 1).getUTCFullYear() === y);
  const end = ds.at(-1).v;
  const ty = T.filter((x) => new Date(x.exitTime).getUTCFullYear() === y);
  console.log(`  ${y}: ${eur(prev)} → ${eur(end)} (${pct(end / prev - 1)}) · ${ty.length} operaciones`);
  prev = end;
}
console.log('\nPor meses (ganancia del mes):');
const months = {};
let pv = 1000;
for (const d of daily) {
  const k = new Date(d.t - 1).toISOString().slice(0, 7);
  months[k] ??= { start: pv };
  months[k].end = d.v;
  pv = d.v;
}
const rows = Object.entries(months).map(([k, m]) => `${k} ${eur(m.end - m.start, true).padStart(7)}`);
for (let i = 0; i < rows.length; i += 6) console.log('  ' + rows.slice(i, i + 6).join('  |  '));
const pos = Object.values(months).filter((m) => m.end > m.start).length;
console.log(`\nMeses en positivo: ${pos} de ${Object.keys(months).length}`);

// Examen final de los ajustes que parecían mejorar al afinar (src/afinar_cortos.js y src/afinar_compras.js),
// con criptos que NO se han usado para afinar nada.
// Reglas decididas ANTES de mirar resultados:
//  - 30 carteras al azar de 11 de esas criptos (más Bitcoin, que hace falta como referencia), en 2023–24 y 2025–hoy.
//  - Un cambio aprueba si gana a los ajustes de ahora en al menos el 60 % de las carteras, en LOS DOS periodos, sin caer más de media.
//   node src/afinar_examen.js
import { config } from '../config.js';
import { TF_MS, resample, loadCandles } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator, H = TF_MS['1h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const START = D('2023-01-01');
const PERIODS = [['2023–24', D('2023-03-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]]; // desde marzo: antes no hay velas para las medias
const ctxAt = contextLookup(await loadContext());
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const used = new Set([...S.symbols, 'NEARUSDT', 'TRXUSDT', 'ATOMUSDT']);
const pool = S.research.filter((s) => !used.has(s));
const C1 = {}, C4 = {};
for (const s of ['BTCUSDT', ...pool]) { C1[s] = (await loadCandles(s, '1h')).filter((c) => c.t >= START); C4[s] = resample(C1[s], '1h', '4h'); }
const END = Math.min(...Object.values(C1).map((c) => c.at(-1).t));
console.log(`${pool.length} criptos sin usar: ${pool.map((s) => s.replace('USDT', '')).join(', ')} · datos hasta ${new Date(END).toISOString().slice(0, 10)}`);

function run(symbols, { l = {}, s = {}, maxOpen = 6 /* lo que había al hacer el examen */ }, [, from, to]) {
  const long = make('ruptura', { ...S.strategy.params, ...l }), short = makeShort('debil_vs_btc', { ...S.short.strategy.params, ...s });
  const markets = symbols.map((x) => idx(x, C1[x])), m4 = () => symbols.map((x) => idx(x, C4[x]));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: { ...S.rules, maxOpen }, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });
  let pk = 1000, dd = 0;
  for (let t = START; t <= Math.min(to - H, END); t += H) { step(t, t >= from); if (t >= from) { const e = trader.equity(); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); } }
  return { eq: trader.equity(), dd };
}
let seed = 2026; const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const baskets = Array.from({ length: 30 }, () => { const p = [...pool]; for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; } return ['BTCUSDT', ...p.slice(0, 11)]; });
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const base = baskets.map((b) => PERIODS.map((p) => run(b, {}, p)));
console.log('Ajustes de ahora: ' + PERIODS.map(([n], k) => `${n}: media ${Math.round(avg(base.map((r) => r[k].eq)))} €, caída media ${(avg(base.map((r) => r[k].dd)) * 100).toFixed(1)} %`).join(' · '));
for (const [name, o] of [['Cortos: mínimo de 5 días', { s: { low: 30 } }], ['Máximo 4 compras abiertas', { maxOpen: 4 }], ['Los dos a la vez', { s: { low: 30 }, maxOpen: 4 }], ['Cortos: 9,5 % peor que BTC', { s: { gap: 9.5 } }], ['Cortos: objetivo 1,75:1', { s: { rr: 1.75 } }], ['Compras: objetivo 3,5:1', { l: { rr: 3.5 } }], ['Compras: máximo de 18 días', { l: { n: 108 } }]]) {
  const rs = baskets.map((b) => PERIODS.map((p) => run(b, o, p)));
  const st = PERIODS.map(([n], k) => ({ n, win: rs.filter((r, i) => r[k].eq > base[i][k].eq).length / rs.length, eq: avg(rs.map((r) => r[k].eq)), d: avg(rs.map((r, i) => r[k].eq - base[i][k].eq)), dd: avg(rs.map((r) => r[k].dd)), ddB: avg(base.map((r) => r[k].dd)) }));
  const ok = st.every((x) => x.win >= 0.6 && x.dd <= x.ddB + 1e-9);
  console.log(`  ${name.padEnd(28)} ` + st.map((x) => `${x.n}: gana en ${Math.round(x.win * 100)} % de carteras, media ${Math.round(x.eq)} € (${x.d >= 0 ? '+' : ''}${Math.round(x.d)} €), caída ${(x.dd * 100).toFixed(1)} %`).join('  |  ') + `  -> ${ok ? 'APRUEBA' : 'suspende'}`);
}

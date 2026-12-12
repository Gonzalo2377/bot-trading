// ¿Y si el bot saliera de otra forma? Mismas entradas que ahora (velas de 4 h), cambiando solo la salida:
//   - subir el stop a la entrada cuando ya va ganando 1, 1,5 o 2 veces lo que arriesga ("break even")
//   - stop que sigue al precio sin objetivo, o mitad en el objetivo y el resto con stop que sigue
//   - cerrar por tiempo si a los X días no ha tocado ni stop ni objetivo
// Cambiar compensa solo si gana más y no cae más en los 3 periodos con las 2 listas.
//   node src/salidas.js
import { config } from '../config.js';
import { TF_MS, resample, loadCandles } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const H = TF_MS['1h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2022', D('2022-01-01'), D('2023-01-01')], ['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const LISTS = [['Las 12 de ahora', S.symbols], ['Las 12 más negociadas de 2022', ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'NEAR', 'DOT', 'TRX', 'ATOM'].map((x) => x + 'USDT')]];

// Velas de 1 h guardadas por src/cada_hora.js (ejecútalo antes si faltan o están viejas)
const C1 = {};
for (const s of new Set(LISTS.flatMap(([, l]) => l))) C1[s] = await loadCandles(s, '1hlargo');
const old = Object.entries(C1).filter(([, c]) => c.at(-1).t < Date.now() - 3 * 864e5);
if (old.length) console.log('AVISO, velas de hace más de 3 días (ejecuta antes node src/cada_hora.js): ' + old.map(([s]) => s).join(', '));
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const ctxAt = contextLookup(await loadContext());
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);

// La estrategia de 4 h mirada cada hora, que solo da señal al cerrar cada vela de 4 h (como el bot de verdad), con otra salida
const cuatro = (st, salida) => ({
  ...st,
  prepare(candles, extra) {
    const cs = resample(candles, '1h', '4h');
    return { ...st.prepare(candles, extra), cs, ind: st.prepare(cs, { ...extra, btc: extra?.btc && resample(extra.btc, '1h', '4h') }), m: new Map(cs.map((x, i) => [x.t, i])) };
  },
  entry(i, d, c) {
    const j = d.m.get(c[i].t + H - 4 * H);
    const s = j >= 201 ? st.entry(j, d.ind, d.cs) : null;
    if (!s || !salida) return s;
    const { dias, ...exit } = salida;
    return { ...s, ...(dias && { maxBars: dias * 24 }), ...(Object.keys(exit).length && { exit: { ...exit, atr: s.stopDist / 2 } }) };
  },
});

function jugar(list, from, to, sL, sV) {
  const mk = () => list.map((s) => idx(s, C1[s].filter((x) => x.t < to)));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: S.killSwitchPct, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const markets = mk();
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: cuatro(long, sL), tf: '1h', markets: mk() }, { strategy: cuatro(short, sV), tf: '1h', markets: mk() }] });
  const end = Math.min(to, Math.max(...markets.map((m) => m.candles.at(-1).t)) + H);
  for (let t = from; t < end; t += H) step(t, true);
  return trader;
}

const VARIANTES = [
  ['Lo de ahora', null, null],
  ['Stop a la entrada al ir +1R', { beAt: 1 }, { beAt: 1 }],
  ['Stop a la entrada al ir +1,5R', { beAt: 1.5 }, { beAt: 1.5 }],
  ['Stop a la entrada al ir +2R', { beAt: 2 }, { beAt: 2 }],
  ['Stop que sigue a 3 ATR', { type: 'trail', k: 3 }, { type: 'trail', k: 3 }],
  ['Stop que sigue a 4 ATR', { type: 'trail', k: 4 }, { type: 'trail', k: 4 }],
  ['Mitad en 2R, resto sigue', { type: 'mixta', partialR: 2, frac: 0.5, k: 3 }, { type: 'mixta', partialR: 2, frac: 0.5, k: 3 }],
  ...[3, 5, 7, 10, 14, 21].map((d) => [`Máximo ${d} días`, { dias: d }, { dias: d }]),
  ['Solo compras: stop a entrada +1,5R', { beAt: 1.5 }, null],
  ['Solo cortos: stop a entrada +1,5R', null, { beAt: 1.5 }],
];

// Cuánto duran hoy las operaciones
const dur = [];
for (const [, list] of LISTS) for (const [, from, to] of PERIODS) for (const x of jugar(list, from, to).trades) dur.push({ d: (x.exitTime - x.entryTime) / 864e5, pnl: x.pnl, side: x.side });
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; };
for (const [n, f] of [['Ganadoras', (x) => x.pnl > 0], ['Perdedoras', (x) => x.pnl <= 0]]) {
  const a = dur.filter(f).map((x) => x.d);
  console.log(`${n}: ${a.length} · la mitad dura menos de ${q(a, 0.5).toFixed(1)} días · 9 de cada 10, menos de ${q(a, 0.9).toFixed(1)} · la más larga ${Math.max(...a).toFixed(1)}`);
}

for (const [nombre, list] of LISTS) {
  console.log('\n' + nombre + ': 1.000 € acaban en... (peor caída) · operaciones');
  for (const [v, sL, sV] of VARIANTES) {
    const out = PERIODS.map(([p, from, to]) => { const tr = jugar(list, from, to, sL, sV); return `${p}: ${tr.equity().toFixed(0)} € (${((tr.maxDD || 0) * 100).toFixed(0)} %) ${tr.trades.length} op`; });
    console.log('  ' + v.padEnd(36) + out.join(' · '));
  }
}

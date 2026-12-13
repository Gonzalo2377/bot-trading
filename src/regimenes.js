// El prompt «One-Person AI Hedge Fund»: clasificar el mercado en 4 regímenes y usar una estrategia por régimen, con freno de emergencia.
// Reglas fijadas ANTES de mirar (en velas de 4 h de cada moneda, solo con datos anteriores):
//   - Caída libre: precio bajo su media de 200 y cae más de un 15 % en 7 días  → no abre nada nuevo
//   - Nervioso:    volatilidad (ATR) más de 1,5 veces su media del último mes  → mitad de riesgo y stop más ancho
//   - Calma:       se mueve en una dirección (eficiencia de 30 velas > 0,3)     → sigue la tendencia con stop que sigue al precio
//   - De lado:     lo demás                                                     → opera los bordes de la banda (Bollinger) hacia el centro
//   Un cambio de régimen solo cuenta tras 3 velas seguidas (como pide el prompt).
// Freno del prompt: se para del todo si cae un 15 % desde su máximo (el bot de ahora: 30 %) y no abre más si pierde un 3 % en el día (ahora: 2 %).
// Se compara con el bot de ahora, con el bot de ahora usando solo los regímenes como filtro, y con comprar y guardar.
//   node src/regimenes.js   (usa las velas de src/cada_hora.js)
//   node src/regimenes.js --vecinos   (el filtro con otros umbrales y por partes)
import { config } from '../config.js';
import { TF_MS, resample, loadCandles } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';
import { sma, ema, atr } from './indicators.js';

const S = config.simulator, H = TF_MS['1h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2022', D('2022-01-01'), D('2023-01-01')], ['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const LISTS = [['Las 12 de ahora', S.symbols], ['Las 12 más negociadas de 2022', ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'NEAR', 'DOT', 'TRX', 'ATOM'].map((x) => x + 'USDT')]];
const C1 = {};
for (const s of new Set(LISTS.flatMap(([, l]) => l))) C1[s] = await loadCandles(s, '1hlargo');
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const ctxAt = contextLookup(await loadContext());
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const ambos = make('ruptura', { ...S.strategy.params, lados: 'ambos' });

// Régimen de cada vela de 4 h
function regimenes(c, u = {}) {
  const U = { caida: -0.15, nerv: 1.5, conf: 3, ...u };
  const cl = c.map((x) => x.c), e200 = ema(cl, 200), a = atr(c, 14), ap = a.map((x, i) => x / cl[i]), apm = sma(ap.map((x) => (Number.isFinite(x) ? x : 0)), 180);
  const m20 = sma(cl, 20), sd = cl.map((_, i) => { if (i < 19) return NaN; let s = 0; for (let k = i - 19; k <= i; k++) s += (cl[k] - m20[i]) ** 2; return Math.sqrt(s / 20); });
  const crudo = cl.map((x, i) => {
    if (i < 200) return null;
    if (x < e200[i] && x / cl[i - 42] - 1 < U.caida) return 'caida';
    if (ap[i] > U.nerv * apm[i]) return 'nervioso';
    let mov = 0; for (let k = i - 29; k <= i; k++) mov += Math.abs(cl[k] - cl[k - 1]);
    return Math.abs(x - cl[i - 30]) / mov > 0.3 ? 'calma' : 'lado';
  });
  const reg = []; let cur = null;
  for (let i = 0; i < cl.length; i++) { if (crudo[i] && crudo[i] !== cur && i >= U.conf - 1 && crudo.slice(i - U.conf + 1, i + 1).every((x) => x === crudo[i])) cur = crudo[i]; reg.push(cur ?? crudo[i]); }
  return { reg, a, m20, sd, cl, e200 };
}
// Estrategia de 4 h mirada en velas de 1 h (solo da señal al cerrar cada vela de 4 h, como el bot de verdad)
const cuatro = (st, envolver, u) => ({
  ...st,
  prepare(candles, extra) {
    const cs = resample(candles, '1h', '4h');
    return { ...st.prepare(candles, extra), cs, ind: st.prepare(cs, { ...extra, btc: extra?.btc && resample(extra.btc, '1h', '4h') }), R: regimenes(cs, u), m: new Map(cs.map((x, i) => [x.t, i])) };
  },
  entry(i, d, c) {
    const j = d.m.get(c[i].t + H - 4 * H);
    if (!(j >= 201)) return null;
    return envolver(j, d, st.entry(j, d.ind, d.cs));
  },
});
const reg = (d, j) => d.R.reg[j];
// Las piezas del bot de régimen
const tendencia = (j, d, s) => { // calma: ruptura (compras y cortos) con stop que sigue; nervioso: igual, mitad de riesgo y stop más ancho
  if (!s) return null; const r = reg(d, j), a = d.R.a[j];
  if (r === 'calma') return { ...s, exit: { type: 'trail', k: 3, atr: a } };
  if (r === 'nervioso') return { ...s, stopDist: 3 * a, riskMult: 0.5, exit: { type: 'trail', k: 4, atr: a } };
  return null;
};
const bandas = (j, d) => { // de lado: toca el borde de la banda y apuesta a volver al centro
  if (reg(d, j) !== 'lado') return null;
  const { cl, m20, sd, a } = d.R, up = m20[j] + 2 * sd[j], lo = m20[j] - 2 * sd[j];
  if (cl[j] < lo) return { side: 'long', stopDist: 1.5 * a[j], tpDist: Math.max(m20[j] - cl[j], 0.5 * a[j]), maxBars: 48 };
  if (cl[j] > up) return { side: 'short', stopDist: 1.5 * a[j], tpDist: Math.max(cl[j] - m20[j], 0.5 * a[j]), maxBars: 48 };
  return null;
};
const filtro = (j, d, s) => (!s || reg(d, j) === 'caida' ? null : reg(d, j) === 'nervioso' ? { ...s, riskMult: (s.riskMult ?? 1) * 0.5 } : s);
const soloCaida = (j, d, s) => (!s || reg(d, j) === 'caida' ? null : s);
const soloNervioso = (j, d, s) => (s && reg(d, j) === 'nervioso' ? { ...s, riskMult: (s.riskMult ?? 1) * 0.5 } : s);
const igual = (j, d, s) => s;

function jugar(list, from, to, piezas, freno, u) {
  const mk = () => list.map((s) => idx(s, C1[s].filter((x) => x.t < to)));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: freno ? 0.03 : config.dailyLossLimitPct, killSwitchPct: freno ? 0.15 : S.killSwitchPct, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const markets = mk(), cuenta = { calma: 0, lado: 0, nervioso: 0, caida: 0 };
  const extra = piezas.map(([st, env]) => ({ strategy: cuatro(st, env, u), tf: '1h', markets: mk() }));
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra });
  const end = Math.min(to, Math.max(...markets.map((m) => m.candles.at(-1).t)) + H);
  let pk = 1000, dd = 0;
  for (let t = from; t < end; t += H) { step(t, true); const e = trader.equity(); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); }
  return { eq: trader.equity(), dd, ops: trader.trades.length, parado: trader.killed };
}
function guardar(list, from, to) { // reparte 1.000 € entre las 12 el primer día
  let pk = 0, dd = 0, v = 0;
  const cs = list.map((s) => C1[s].filter((x) => x.t >= from && x.t < to)), n = Math.min(...cs.map((c) => c.length));
  for (let k = 0; k < n; k += 24) { v = cs.reduce((a, c) => a + (1000 / list.length) * (c[k].c / c[0].o), 0) * (1 - 0.0014); pk = Math.max(pk, v); dd = Math.max(dd, 1 - v / pk); }
  return { eq: v, dd, ops: list.length };
}
const BOTS = [
  ['Comprar las 12 y no tocar', null],
  ['Tu bot (lo de ahora)', [[long, igual], [short, igual]]],
  ['Tu bot + freno del prompt (15 % / 3 %)', [[long, igual], [short, igual]], true],
  ['Tu bot con los regímenes como filtro', [[long, filtro], [short, filtro]]],
  ['Bot de regímenes del prompt', [[ambos, tendencia], [ambos, bandas]]],
  ['Bot de regímenes del prompt + su freno', [[ambos, tendencia], [ambos, bandas]], true],
];
// Cuánto tiempo pasa el mercado en cada régimen (BTC, 4 h)
{ const R = regimenes(resample(C1.BTCUSDT, '1h', '4h')).reg.filter(Boolean), n = R.length;
  console.log('Bitcoin pasa el ' + ['calma', 'lado', 'nervioso', 'caida'].map((r) => `${Math.round((R.filter((x) => x === r).length / n) * 100)} % ${r === 'caida' ? 'en caída libre' : r === 'lado' ? 'de lado' : r === 'calma' ? 'en calma' : 'nervioso'}`).join(', ')); }
// --vecinos: el filtro con otros umbrales y por partes, para ver si la mejora es una meseta o casualidad
const VECINOS = [
  ['Tu bot (lo de ahora)', [[long, igual], [short, igual]]],
  ['Filtro (caída −15 %, nervioso 1,5×, 3 velas)', [[long, filtro], [short, filtro]]],
  ['Solo no abrir en caída libre', [[long, soloCaida], [short, soloCaida]]],
  ['Solo mitad de riesgo si está nervioso', [[long, soloNervioso], [short, soloNervioso]]],
  ['Filtro con caída −10 %', [[long, filtro], [short, filtro]], false, { caida: -0.1 }],
  ['Filtro con caída −20 %', [[long, filtro], [short, filtro]], false, { caida: -0.2 }],
  ['Filtro con nervioso 1,3×', [[long, filtro], [short, filtro]], false, { nerv: 1.3 }],
  ['Filtro con nervioso 2×', [[long, filtro], [short, filtro]], false, { nerv: 2 }],
  ['Filtro sin esperar 3 velas', [[long, filtro], [short, filtro]], false, { conf: 1 }],
];
for (const [nombre, list] of LISTS) {
  console.log(`\n${nombre}: 1.000 € acaban en... (peor caída) · operaciones`);
  for (const [n, piezas, freno, u] of process.argv.includes('--vecinos') ? VECINOS : BOTS) {
    const out = PERIODS.map(([p, f, t]) => { const r = piezas ? jugar(list, f, t, piezas, freno, u) : guardar(list, f, t); return `${p}: ${String(Math.round(r.eq)).padStart(5)} € (${String(Math.round(r.dd * 100)).padStart(2)} %) ${String(r.ops).padStart(3)} op${r.parado ? ' PARADO' : ''}`; });
    console.log('  ' + n.padEnd(42) + out.join(' · '));
  }
}
